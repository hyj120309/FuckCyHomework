'use strict';

// ─── Module Requires ─────────────────────────────────────────────────────────
const fs   = require('fs');
const path = require('path');

const auth     = require('./auth');
const api      = require('./api');
const homework = require('./homework');
const speech   = require('./speech');
const ui       = require('./ui');

// ─── Application State ────────────────────────────────────────────────────────
let state = {
  token:              '',
  userId:             '',
  mhwToken:           '',
  userInfo:           {},
  clazzInfo:          {},
  cookies:            {},
  currentSubjectId:   null,
  currentSubjectName: '全部',
  homeworks:          [],
  currentHomework:    null,
  currentPage:        1,
  totalPages:         1,
  totalElements:      0,
  currentStatus:      0,   // 0=待完成, 1=已提交, -1=全部
};

// ─── UI Initialisation ───────────────────────────────────────────────────────
ui.init();

// ─── applyAuthState ───────────────────────────────────────────────────────────
function applyAuthState(result) {
  state.token      = result.token      || '';
  state.userId     = result.userId     || '';
  state.mhwToken   = result.mhwToken   || '';
  state.userInfo   = result.userInfo   || {};
  state.clazzInfo  = result.clazzInfo  || {};
  state.cookies    = result.cookies    || {};
}

// ─── Startup Flow ─────────────────────────────────────────────────────────────
function startup() {
  // Initialise pagination/filter state
  state.currentPage    = 1;
  state.totalPages     = 1;
  state.totalElements  = 0;
  state.currentStatus  = 0;

  const accounts = auth.getAccounts();
  if (accounts.length > 0) {
    showAccountSelectScreen(true);
  } else {
    showLoginUI();
  }
}

// 作为脚本运行时自动启动；被 require 时只导出函数（便于测试）
if (require.main === module) {
  startup();
}

module.exports = {
  startup,
  showBatchSpeechScreen,
  runBatchSubmit,
  // 供测试脚本直接驱动流程使用
  showMainMenuScreen,
  showHomeworkDetailScreen,
};

// ─── showBatchSpeechScreen ────────────────────────────────────────────────────
// 批量提交（仅新语音 hwType=110）：
//   1. 自动翻页拉取全部作业
//   2. 筛出 110 → 勾选确认
//   3. 一次输入分数/正确率
//   4. 逐份提交 + 实时进度
async function showBatchSpeechScreen() {
  // 进度页：显示已获取/剩余页数
  const progress = ui.showFetchProgress();
  let all = [];
  let fetchError = null;

  try {
    const res = await homework.getAllHomeworks(state.token, state.cookies, {
      // 只要待完成的（status=0）。已提交的作业重提没有意义，
      // 而且 status=-1 时每页要发两次请求（0 和 1），白白翻倍。
      status:   0,
      pageSize: 20,
      onProgress: function (st) {
        // 每页之间让出事件循环，保证进度条能画出来
        progress.update(st);
      },
    });
    all = (res && res.list) || [];
  } catch (e) {
    fetchError = e;
  }
  progress.done();

  if (fetchError) {
    ui.showNotification('获取作业失败: ' + (fetchError.message || '未知错误'), 'error');
    showMainMenuScreen();
    return;
  }

  // 仅新语音 + 仅待完成
  // 服务端理论上已经按 status=0 过滤过，这里再兜一层：
  // 有些接口会忽略 status 参数，或者把已提交的混进来。
  const speechList = all.filter(function (hw) {
    return Number(hw.type) === 110 && Number(hw.status) === 0;
  });

  if (speechList.length === 0) {
    ui.showNotification('没有待完成的新语音作业', 'info');
    showMainMenuScreen();
    return;
  }

  ui.showBatchSpeechSelect(
    speechList,
    async function onConfirm(picked) {
      // 一次输入分数 + 正确率（题目数未知，用 batchCount 模式）
      function askParams() {
        ui.showSpokenBulkInput(
          {
            title:      picked.length + ' 份新语音作业',
            batchCount: picked.length,
          },
          async function onParams(vals) {
            // 填了录音就先解析一次（自动模式会先上传），N 份共用同一个地址
            let audioPath = null;
            if (vals.useSampleAudio) {
              audioPath = null;            // 每题用各自的示例音频
            } else if (vals.audioPath) {
              audioPath = await resolveAudioInput(
                vals.audioPath,
                (picked[0] && picked[0].hwId) || 'batch'
              );
              if (!audioPath) { askParams(); return; }
            }
            const v = Object.assign({}, vals, { audioPath: audioPath });

            // 提交前再确认一次，避免按错直接跑 N 份
            ui.showBatchConfirm(
              picked.length,
              v,
              async function () {
                await runBatchSubmit(picked, v);
              },
              askParams,
              showMainMenuScreen
            );
          },
          function onCancel() {
            showMainMenuScreen();
          }
        );
      }
      askParams();
    },
    function onCancel() {
      showMainMenuScreen();
    }
  );
}

// ─── runBatchSubmit ───────────────────────────────────────────────────────────
async function runBatchSubmit(list, vals) {
  const total = list.length;
  const progress = ui.showBatchProgress(total, true);

  const results = [];
  let ok = 0;
  let fail = 0;

  for (let i = 0; i < list.length; i++) {
    if (progress.isAborted()) break;
    const hw = list[i];

    progress.update({
      done: i,
      ok: ok,
      fail: fail,
      current: hw.title || ('作业 ' + (i + 1)),
      note: '第 ' + (i + 1) + ' / ' + total + ' 份',
    });

    // 让 blessed 有机会把这一帧刷出去
    await new Promise(function (r) { setImmediate(r); });

    let message = '';
    let success = false;

    try {
      // 1. 拉题目
      const detail = await homework.getSpeechHomeworkDetail(state.token, state.cookies, hw);
      if (!detail) {
        message = '获取题目失败';
      } else {
        // 2. 生成答案
        const built = homework.buildBulkSpokenAnswers(detail, {
          score:          vals.score,
          accuracyRate:   vals.accuracyRate,
          audioPath:      vals.audioPath || null,
          useSampleAudio: !!vals.useSampleAudio,
        });

        if (!built.answers || built.answers.length === 0) {
          message = '没有可提交的题目';
        } else {
          // 3. 提交
          const r = await homework.submitSpokenHomework(
            state.token, state.cookies, hw, built.answers,
            submitOpts(pickDuration(vals.durationText))
          );
          success = !!(r && r.success);
          message = success ? ('共 ' + built.answers.length + ' 题') : ((r && r.message) || '提交失败');
        }
      }
    } catch (e) {
      message = (e && e.message) || '异常';
    }

    results.push({
      title:   hw.title || ('作业 ' + (i + 1)),
      ok:      success,
      message: message,
    });
    if (success) ok++; else fail++;

    progress.update({
      done: i + 1,
      ok: ok,
      fail: fail,
      current: hw.title || ('作业 ' + (i + 1)),
      note: success ? ('[OK] ' + message) : ('[X] ' + message),
    });
    await new Promise(function (r) { setImmediate(r); });
  }

  if (progress.isAborted() && results.length < total) {
    results.push({
      title:   '（已中断）',
      ok:      false,
      message: '剩余 ' + (total - results.length) + ' 份未提交',
    });
  }

  ui.showBatchResult(results, function () {
    showMainMenuScreen();
  });
}

// ─── showMainMenuScreen ───────────────────────────────────────────────────────
function showMainMenuScreen() {
  const account = auth.getCurrentAccount() || {};
  const username = (account.userInfo && account.userInfo.name) || account.username || '学生';

  ui.showMainMenu(username, async function onMenuSelect(index /*, label */) {
    switch (index) {
      case 0:
        await showHomeworkListScreen(null, '全部', 1, state.currentStatus);
        break;
      case 1:
        await showSubjectFilterScreen();
        break;
      case 2:
        await showBatchSpeechScreen();
        break;
      case 3:
        await showPersonalInfoScreen();
        break;
      case 4:
        showSettingsScreen();
        break;
      case 5:
        showFileUploadTestScreen();
        break;
      case 6:
        showAccountSelectScreen(false);
        break;
      case 7:
        process.exit(0);
        break;
      default:
        showMainMenuScreen();
    }
  });
}

// ─── showAccountSelectScreen ──────────────────────────────────────────────────
async function showAccountSelectScreen(isStartup) {
  const accounts = auth.getAccounts();
  const current  = auth.getCurrentUsername();

  ui.showAccountSelect(
    accounts,
    current,
    async function onSelect(username) {
      const loader = ui.showLoading('登录中...');
      let result = null;
      let error  = null;
      try {
        result = await auth.autoLogin(username);
      } catch (e) {
        error = e;
      }
      loader.hide();

      if (result && result.token) {
        applyAuthState(result);
        await ui.showNotificationAndWait('登录成功！', 'success');
        showMainMenuScreen();
      } else {
        // 必须等提示显示完再切屏：showAccountSelectScreen 里的
        // clearScreen() 会立刻把刚弹出的通知一起清掉，
        // 用户只会看到「闪回选择账户页」而看不到失败原因。
        await ui.showNotificationAndWait(
          '登录失败: ' + (error ? error.message : '未知错误'),
          'error',
          3000
        );
        showAccountSelectScreen(isStartup);
      }
    },
    function onAddNew() {
      showLoginUI();
    },
    function onBack() {
      if (isStartup) {
        process.exit(0);
      } else {
        showMainMenuScreen();
      }
    },
    function onDelete(username) {
      auth.removeAccount(username);
      if (!auth.getAccounts().length) {
        // 账号全删光了：回到登录页
        showLoginUI();
        return;
      }
      // removeAccount 已把 currentUsername 指到第一个剩余账号，刷新列表
      showAccountSelectScreen(isStartup);
    }
  );
}

// ─── showSubjectFilterScreen ──────────────────────────────────────────────────
async function showSubjectFilterScreen() {
  const loader = ui.showLoading('获取科目...');
  let subjects = [];
  let error = null;
  try {
    subjects = await homework.getSubjects(state.token, state.cookies);
  } catch (e) {
    error = e;
    subjects = [];
  }
  loader.hide();

  if (error) {
    ui.showNotification('获取科目失败: ' + error.message, 'error');
    showMainMenuScreen();
    return;
  }

  ui.showSubjectFilter(
    subjects,
    function onSubjectSelect(subjectId, subjectName) {
      state.currentSubjectId   = subjectId;
      state.currentSubjectName = subjectName;
      showHomeworkListScreen(subjectId, subjectName, 1, state.currentStatus);
    },
    function onBack() {
      showMainMenuScreen();
    }
  );
}

// ─── showHomeworkListScreen ───────────────────────────────────────────────────
async function showHomeworkListScreen(subjectId, subjectName, page, status) {
  page   = page   !== undefined ? page   : 1;
  status = status !== undefined ? status : state.currentStatus;

  const loader = ui.showLoading('加载作业中...');
  const opts = {
    pageIndex: page,
    pageSize:  20,
    status:    status,
  };
  if (subjectId) opts.subjectId = subjectId;

  let result = null;
  let error  = null;
  try {
    result = await homework.getHomeworkList(state.token, state.cookies, opts);
  } catch (e) {
    error  = e;
    result = { list: [], page: 1, totalPages: 1, totalElements: 0 };
  }
  loader.hide();

  state.homeworks      = (result && result.list)          || [];
  state.currentPage    = (result && result.page)          || page;
  state.totalPages     = (result && result.totalPages)    || 1;
  state.totalElements  = (result && result.totalElements) || 0;
  state.currentStatus  = status;

  if (error) {
    ui.showNotification('获取作业失败: ' + error.message, 'error');
  } else if (state.homeworks.length === 0) {
    ui.showNotification('暂无作业', 'info');
  }

  const paginationInfo = {
    page:       state.currentPage,
    totalPages: state.totalPages,
    total:      state.totalElements,
  };

  ui.showHomeworkList(
    state.homeworks,
    paginationInfo,
    async function onSelect(hw) {
      await showHomeworkDetailScreen(hw);
    },
    function onNextPage() {
      if (state.currentPage < state.totalPages) {
        showHomeworkListScreen(subjectId, subjectName, state.currentPage + 1, status);
      }
    },
    function onPrevPage() {
      if (state.currentPage > 1) {
        showHomeworkListScreen(subjectId, subjectName, state.currentPage - 1, status);
      }
    },
    function onFilter() {
      showSubjectFilterScreen();
    },
    function onStatusFilter(newStatus) {
      showHomeworkListScreen(subjectId, subjectName, 1, newStatus);
    },
    function onBack() {
      showMainMenuScreen();
    }
  );
}

// ─── showHomeworkDetailScreen ─────────────────────────────────────────────────
async function showHomeworkDetailScreen(hwItem) {
  const loader = ui.showLoading('加载作业详情...');
  let hw = null;
  try {
    hw = await homework.getHomeworkDetail(state.token, state.cookies, hwItem);
  } catch (_) {
    hw = null;
  }
  loader.hide();

  if (!hw) {
    ui.showNotification('获取作业详情失败', 'error');
    showHomeworkListScreen(state.currentSubjectId, state.currentSubjectName, state.currentPage);
    return;
  }

  state.currentHomework = hw;

  // Build action list based on homework category
  const hwCategory = homework.classifyHwType(hw.type);
  let actions;
  switch (hwCategory) {
    case 'h5':
      actions = ['提交答案', '在浏览器打开', '返回'];
      break;
    case 'speech':
      actions = ['一键提交', '完成语音作业', '在浏览器打开', '返回'];
      break;
    case 'punchcard':
      // 13 旧打卡：原生页（无文本输入）；107 新打卡：本客户端直连
      actions = Number(hw.type) === 107
        ? ['完成打卡', '上传打卡文件', '在浏览器打开', '返回']
        : ['上传打卡文件', '在浏览器打开', '返回'];
      break;
    case 'paper':
      actions = ['在浏览器打开', '返回'];
      break;
    case 'standard':
    default:
      actions = ['在浏览器打开', '返回'];
      break;
  }

  ui.showHomeworkDetail(
    hw,
    actions,
    async function onAction(action) {
      await handleHomeworkAction(action, hw);
    },
    function onBack() {
      showHomeworkListScreen(state.currentSubjectId, state.currentSubjectName, state.currentPage);
    }
  );
}

// ─── submitOpts ──────────────────────────────────────────────────────────────
/** 语音作业提交参数：接口版本偏好（新/旧）+ 作答用时（秒） */
function submitOpts(seconds) {
  const o = { submitApi: auth.getPreference('submitApi', 'new') };
  if (typeof seconds === 'number' && seconds >= 0) o.submittedDuration = Math.round(seconds);
  return o;
}

/**
 * 解析「作答用时」输入：
 *   ''        → 随机 60-120 秒
 *   '90'      → 固定 90 秒
 *   '60-120'  → 区间随机
 */
function pickDuration(text) {
  const t = String(text || '').trim();
  const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  if (!t) return rand(60, 120);
  const m = t.match(/^(\d+)\s*-\s*(\d+)$/);
  if (m) {
    const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
    if (isNaN(a) || isNaN(b)) return rand(60, 120);
    return rand(Math.min(a, b), Math.max(a, b));
  }
  const n = parseInt(t, 10);
  return isNaN(n) || n < 0 ? rand(60, 120) : n;
}

// ─── resolveAudioInput ────────────────────────────────────────────────────────
/**
 * 把用户填的「录音文件/链接」解析成可直接提交的地址。
 *   手动模式：原样返回 http(s) 链接
 *   自动模式：本地文件先上传到 cystorage，返回上传后的 URL
 * 解析失败返回 null（调用方留在输入页让用户改）。
 */
async function resolveAudioInput(input, hwId) {
  const value = (input || '').trim();
  if (!value) return null;

  const mode = auth.getPreference('uploadMode', 'auto');

  // 已经是链接（含示例音频地址）：两种模式都直接提交，不需要再上传
  if (/^https?:\/\//i.test(value)) return value;

  if (mode === 'manual') {
    ui.showNotification('录音链接需以 http:// 或 https:// 开头', 'error');
    return null;
  }

  if (!fs.existsSync(value)) {
    ui.showNotification('录音文件不存在: ' + value, 'error');
    return null;
  }

  const loader = ui.showLoading('上传录音文件...');
  let url = null;
  try {
    url = await speech.uploadAudioFile(state.token, state.cookies, value, hwId || 'speech');
  } catch (_) {}
  loader.hide();

  if (!url) {
    ui.showNotification('录音上传失败', 'error');
    return null;
  }
  return url;
}

// ─── handleHomeworkAction ─────────────────────────────────────────────────────
async function handleHomeworkAction(action, hw) {
  switch (action) {

    case '返回':
      showHomeworkListScreen(state.currentSubjectId, state.currentSubjectName, state.currentPage);
      break;

    case '完成打卡': {
      const loader = ui.showLoading('获取打卡详情...');
      const clockDetail = await homework.getClockHomeworkDetail(state.token, state.cookies, hw);
      loader.hide();
      if (!clockDetail) {
        ui.showNotification('获取打卡详情失败', 'error');
        showHomeworkDetailScreen(hw);
        return;
      }

      // 今日已打卡则不允许重复提交（服务端 showDatailStatus=5 是"今日已提交"，
      // 再提交只会返回「资源未找到」）
      const recs0 = clockDetail.hwClockRecordPreviewResponses || [];
      const todayStart = new Date().setHours(0, 0, 0, 0);
      const todayRec = recs0.filter(function (r) {
        return Number(r.submittedTime) >= todayStart;
      })[0];
      if (todayRec) {
        const t = new Date(Number(todayRec.submittedTime));
        await ui.showNotificationAndWait(
          '今日已打卡（' + t.toLocaleString('zh-CN') + '），无法重复提交',
          'error', 4000
        );
        showHomeworkDetailScreen(hw);
        return;
      }

      ui.showClockHomework(clockDetail, [], async function onSubmit(items) {
        // 逐项解析：文本直接成 DTO；文件按上传方式解析 URL
        const loader2 = ui.showLoading('处理打卡内容...');
        const attachmentDTOs = [];
        try {
          let sort = 0;
          for (const item of items) {
            if (item.kind === 'text') {
              // 文本附件：App 只传这 7 个字段（不含 name/size/convertedId/
              // extensionName）——多传空 name 会被服务端当成"资源"去查，
              // 返回「资源未找到」。
              attachmentDTOs.push({
                fileType: 5, sourceType: 1, path: '', sort: sort++,
                description: item.text, videoDuration: 0, videoCoverUrl: '',
              });
            } else {
              const url = await resolveAudioInput(item.path, hw.hwId);
              if (!url) {
                loader2.hide();
                ui.showNotification('无法获取: ' + (item.name || item.path), 'error');
                showHomeworkDetailScreen(hw);
                return;
              }
              attachmentDTOs.push({
                fileType: item.fileType, sourceType: 1, path: url, sort: sort++,
                description: '', videoDuration: 0, videoCoverUrl: '',
                name: item.name || '', size: item.size || 0,
                convertedId: '', extensionName: (item.name || '').split('.').pop() || '',
              });
            }
          }
        } catch (e) {
          loader2.hide();
          ui.showNotification('处理失败: ' + e.message, 'error');
          showHomeworkDetailScreen(hw);
          return;
        }

        // type: 1=作答 2=重做 3=补做
        // 单次任务（taskShowName="单次任务"）的 H5 分支不带 recordId/doDate，
        // 只按过期与否选 type：未过期=1(作答)，已过期且允许补做=3(补做)。
        const endTime = Number(clockDetail.endTime) || 0;
        const expired = endTime > 0 && Date.now() > endTime;
        const type = expired ? 3 : 1;
        loader2.hide();

        const submitLoader = ui.showLoading('提交打卡...');
        let result = null;
        try {
          result = await homework.submitClockHomework(state.token, state.cookies, hw, {
            attachments: attachmentDTOs, type,
          });
        } catch (_) {}
        submitLoader.hide();

        if (result && result.success) {
          await ui.showNotificationAndWait('打卡提交成功！', 'success');
          showHomeworkListScreen(state.currentSubjectId, state.currentSubjectName, state.currentPage);
        } else {
          ui.showNotification('提交失败: ' + (result ? result.message : '未知错误'), 'error');
          showHomeworkDetailScreen(hw);
        }
      }, function onCancel() {
        showHomeworkDetailScreen(hw);
      });
      break;
    }

    case '在浏览器打开': {
      const url = homework.buildH5Url(hw, state.token);
      const content = [
        '作业标题: ' + hw.title,
        '',
        '作业 URL:',
        url,
        '',
        '（用鼠标选中上方链接，复制后粘贴到浏览器地址栏）',
      ].join('\n');
      ui.showRawText('在浏览器中打开', content, () => showHomeworkDetailScreen(hw));
      break;
    }

    case '提交答案': {
      // 答题卡：按详情里的题目树提交 questions[]（新平台）
      const cardQs = homework.flattenAnswerCardQuestions(hw);
      const prompt = cardQs.length
        ? '共 ' + cardQs.length + ' 题，输入答案（如 1:A 2:B 3:AC，留空=全部空）:'
        : '输入答案内容（留空则提交空答案）:';

      ui.showInputPopup(
        '提交答案',
        prompt,
        async function (answerText) {
          const answers = {};
          const text = (answerText || '').trim();
          if (text) {
            let seq = 0;
            text.split(/[\s,，、]+/).forEach(function (tok) {
              if (!tok) return;
              const m = tok.match(/^(\d+)[:：](.+)$/);
              if (m) answers[parseInt(m[1], 10) - 1] = m[2];
              else { answers[seq] = tok; seq++; }
            });
          }

          const submitLoader = ui.showLoading('提交答案...');
          let result = null;
          try {
            result = await homework.submitAnswerCard(state.token, state.cookies, hw, answers);
          } catch (_) {}
          submitLoader.hide();

          if (result && result.success) {
            await ui.showNotificationAndWait('提交成功！', 'success');
            showHomeworkListScreen(state.currentSubjectId, state.currentSubjectName, state.currentPage);
          } else {
            ui.showNotification('提交失败: ' + (result ? result.message : '未知错误'), 'error');
            showHomeworkDetailScreen(hw);
          }
        },
        () => showHomeworkDetailScreen(hw)
      );
      break;
    }

    case '一键提交': {
      // 1. 拉取题目
      const bulkLoader = ui.showLoading('获取语音作业题目...');
      let speechDetail = null;
      try {
        speechDetail = await homework.getSpeechHomeworkDetail(state.token, state.cookies, hw);
      } catch (_) {}
      bulkLoader.hide();

      if (!speechDetail) {
        ui.showNotification('获取语音作业题目失败', 'error');
        showHomeworkDetailScreen(hw);
        return;
      }

      // 2. 一次输入分数 + 正确率 → 3. 自动套用 → 4. 提交
      ui.showSpeechBulkSubmit(
        speechDetail,
        async function onSubmit(answers, vals) {
          const submitLoader = ui.showLoading('提交语音作业...');
          const seconds = pickDuration(vals && vals.durationText);
          let result = null;
          try {
            result = await homework.submitSpokenHomework(state.token, state.cookies, hw, answers, submitOpts(seconds));
          } catch (_) {}
          submitLoader.hide();

          if (result && result.success) {
            await ui.showNotificationAndWait('提交成功！共 ' + answers.length + ' 题', 'success');
            showHomeworkListScreen(state.currentSubjectId, state.currentSubjectName, state.currentPage);
          } else {
            ui.showNotification('提交失败: ' + (result ? result.message : '未知错误'), 'error');
            showHomeworkDetailScreen(hw);
          }
        },
        function onCancel() {
          showHomeworkDetailScreen(hw);
        },
        function prepareAudio(input) {
          return resolveAudioInput(input, hw.hwId);
        }
      );
      break;
    }

    case '完成语音作业': {
      // 1. 获取语音作业题目
      const speechLoader = ui.showLoading('获取语音作业题目...');
      let speechDetail = null;
      try {
        speechDetail = await homework.getSpeechHomeworkDetail(state.token, state.cookies, hw);
      } catch (_) {}
      speechLoader.hide();

      if (!speechDetail) {
        ui.showNotification('获取语音作业题目失败', 'error');
        showHomeworkDetailScreen(hw);
        return;
      }

      // 2. TUI 逐题收集分数 + 录音路径
      //    从进入答题页开始计时，提交时把真实用时（秒）报给服务端
      const answerStartedAt = Date.now();
      ui.showSpeechHomework(
        speechDetail,
        async function onSubmit(answers) {
          // 3. 提交
          const submitLoader = ui.showLoading('提交语音作业...');
          const seconds = Math.max(1, Math.round((Date.now() - answerStartedAt) / 1000));
          let result = null;
          try {
            result = await homework.submitSpokenHomework(state.token, state.cookies, hw, answers, submitOpts(seconds));
          } catch (_) {}
          submitLoader.hide();

          if (result && result.success) {
            await ui.showNotificationAndWait('提交成功！', 'success');
            showHomeworkListScreen(state.currentSubjectId, state.currentSubjectName, state.currentPage);
          } else {
            ui.showNotification('提交失败: ' + (result ? result.message : '未知错误'), 'error');
            showHomeworkDetailScreen(hw);
          }
        },
        function onCancel() {
          showHomeworkDetailScreen(hw);
        }
      );
      break;
    }

    case '上传打卡文件': {
      // 上传方式偏好：auto=本地文件先传 cyststorage，manual=直接填文件链接
      const uploadMode = auth.getPreference('uploadMode', 'auto');

      // 两种模式共用提交逻辑；resList 结构一致。
      // submitting 重入保护：弹窗监听在提交期间仍存活，
      // 上传/提交进行中再按 Enter 不能触发第二次提交。
      let submitting = false;
      async function submitCheckin(resList) {
        if (submitting) return;
        submitting = true;
        const submitLoader = ui.showLoading('提交打卡中...');
        let result = null;
        try { result = await homework.submitHomework(state.token, state.cookies, hw, { resList }); } catch (_) {}
        submitLoader.hide();
        submitting = false;

        if (result && result.success) {
          await ui.showNotificationAndWait('打卡提交成功！', 'success');
          showHomeworkListScreen(state.currentSubjectId, state.currentSubjectName, state.currentPage);
        } else {
          ui.showNotification('提交失败: ' + (result ? result.message : '未知错误'), 'error');
        }
      }

      // 从链接尾部推断资源类型；推断不出按「其他」处理
      function resMetaFromUrl(url) {
        const clean   = url.split('?')[0].split('#')[0];
        const ext     = path.extname(clean).toLowerCase().slice(1);
        const isAudio = ['mp3', 'wav', 'aac', 'm4a', 'ogg'].includes(ext);
        const isImage = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'].includes(ext);
        let name = '';
        try { name = decodeURIComponent(path.basename(clean)); } catch (_) { name = path.basename(clean); }
        return {
          ext,
          resourceType: isAudio ? 2 : (isImage ? 1 : 3),
          resourceName: name || ('file.' + (ext || 'dat')),
        };
      }

      if (uploadMode === 'manual') {
        ui.showInputPopup(
          '上传打卡文件',
          '输入文件链接（http/https URL）:',
          async function(url) {
            url = (url || '').trim();
            if (!url) { ui.showNotification('未输入链接', 'error'); return; }
            if (!/^https?:\/\//i.test(url)) {
              ui.showNotification('链接需以 http:// 或 https:// 开头', 'error');
              return;
            }

            const meta = resMetaFromUrl(url);
            await submitCheckin([{
              resourceId:       '',
              resourceName:     meta.resourceName,
              resourcePath:     url,
              resExtensionName: meta.ext,
              resourceType:     meta.resourceType,
              sortOrder:        0,
              totalTime:        0,
              questionId:       '',
            }]);
          },
          () => showHomeworkDetailScreen(hw)
        );
        break;
      }

      ui.showInputPopup(
        '上传打卡文件',
        '输入本地文件路径（mp3/jpg/png）:',
        async function(filePath) {
          filePath = (filePath || '').trim();
          if (!filePath) { ui.showNotification('未输入路径', 'error'); return; }

          if (!fs.existsSync(filePath)) {
            ui.showNotification('文件不存在: ' + filePath, 'error');
            return;
          }

          const ext         = path.extname(filePath).toLowerCase().slice(1);
          const isAudio     = ['mp3', 'wav', 'aac', 'm4a', 'ogg'].includes(ext);
          const isImage     = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'].includes(ext);
          const resourceType = isAudio ? 2 : (isImage ? 1 : 3);

          const uploadLoader = ui.showLoading('上传文件中...');
          let uploadedUrl = null;
          try {
            uploadedUrl = await speech.uploadAudioFile(state.token, state.cookies, filePath, hw.hwId);
          } catch (_) {}
          uploadLoader.hide();

          if (!uploadedUrl) {
            ui.showNotification('上传失败', 'error');
            return;
          }

          await submitCheckin([{
            resourceId:       '',
            resourceName:     path.basename(filePath),
            resourcePath:     uploadedUrl,
            resExtensionName: ext,
            resourceType,
            sortOrder:        0,
            totalTime:        0,
            questionId:       '',
          }]);
        },
        () => showHomeworkDetailScreen(hw)
      );
      break;
    }

    default:
      showHomeworkDetailScreen(hw);
      break;
  }
}

// ─── showPersonalInfoScreen ───────────────────────────────────────────────────
async function showPersonalInfoScreen() {
  const cfg = auth.getCurrentAccount() || {};
  const ui_info = cfg.userInfo || {};
  const cl_info = cfg.clazzInfo || {};
  const school = ui_info.school || {};

  // 键名必须和 ui.showPersonalInfo 里读取的字段一致
  const info = {
    username:  ui_info.loginName || cfg.username || '-',
    realName:  ui_info.name || '-',
    schoolName: school.schoolName || '-',
    className: cl_info.name || '-',
    studentNo: ui_info.studentNo || ui_info.code || '-',
    grade:     cl_info.gradeCode ? ((cl_info.phaseName || '') + cl_info.gradeCode + '年级') : '-',
    gender:    ui_info.gender === '1' ? '男' : (ui_info.gender === '2' ? '女' : '-'),
    accountId: cfg.userId || '-',
  };

  ui.showPersonalInfo(info, function onBack() {
    showMainMenuScreen();
  });
}

// ─── showSettingsScreen ───────────────────────────────────────────────────────
function showSettingsScreen() {
  const account = auth.getCurrentAccount() || {};

  ui.showSettings(
    Object.assign({}, account, {
      uploadMode: auth.getPreference('uploadMode', 'auto'),
      submitApi:  auth.getPreference('submitApi', 'new'),
    }),
    async function onSave(newConfig) {
      // 偏好先落盘：用户名校验失败也不该丢掉已改的上传方式
      const uploadMode = newConfig.uploadMode === 'manual' ? 'manual' : 'auto';
      auth.setPreference('uploadMode', uploadMode);
      auth.setPreference('submitApi', newConfig.submitApi === 'old' ? 'old' : 'new');

      const username = (newConfig.username || account.username || '').trim();
      const password = newConfig.password || account.password || '';
      if (!username) {
        ui.showNotification('用户名不能为空', 'error');
        showMainMenuScreen();
        return;
      }
      auth.addOrUpdateAccount(Object.assign({}, account, { username, password }));
      await ui.showNotificationAndWait('设置已保存', 'success');
      showMainMenuScreen();
    },
    function onBack() {
      showMainMenuScreen();
    }
  );
}

// ─── showFileUploadTestScreen ──────────────────────────────────────────
function showFileUploadTestScreen() {
  ui.showFileUploadTest(state.token, state.cookies, function onBack() {
    showMainMenuScreen();
  });
}


// ─── showLoginUI ──────────────────────────────────────────────────────────────
function showLoginUI() {
  ui.showLoginScreen(async function onLogin(username, password, showError) {
    try {
      const result = await auth.login(username, password);
      if (result && result.token) {
        applyAuthState(result);
        await ui.showNotificationAndWait('登录成功！', 'success');
        showMainMenuScreen();
      } else {
        if (showError) showError('登录失败，请检查用户名和密码');
        else ui.showNotification('登录失败，请检查用户名和密码', 'error');
      }
    } catch (e) {
      if (showError) showError('登录错误: ' + e.message);
      else ui.showNotification('登录错误: ' + e.message, 'error');
    }
  });
}
