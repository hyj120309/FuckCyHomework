'use strict';

const api = require('./api');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// 科目代码 → 科目名映射（来自 SubjectCodeConstants.java）
const SUBJECT_NAME_MAP = {
  '01': '语文', '02': '数学', '03': '英语', '04': '物理',
  '05': '化学', '06': '生物', '07': '历史', '08': '地理',
  '09': '政治', '10': '体育', '11': '音乐', '12': '历史',
  '13': '信息', '14': '通用', '27': '道法',
};

const URLS = {
  subjects:       'https://mhw.zhixue.com/hw/answer/homework/subjects',
  list:           'https://mhw.zhixue.com/hw/answer/homework/list',
  detail:         'https://mhw.zhixue.com/hw/answer/homework/detail',
  submit:         'https://mhw.zhixue.com/hw/answer/homework/submit',
  preSubmit:      'https://mhw.zhixue.com/hw/answer/homework/pre/submit',
  // 旧平台提交：GET + query，App 里 NetConfigs.SUBMIT_HOMEWORK
  oldSubmit:      'https://mhw.zhixue.com/homework_middle_service/stuapp/submitHomework',
  authority:      'https://mhw.zhixue.com/hw/auth/getHomeworkAuthority',
  uploadType:     'https://mhw.zhixue.com/homework_middle_service/stuapp/getUploadType',
  // 语音作业专用接口（逆向自 dex strings）
  spokenGetHw:    'https://mhw.zhixue.com/hw/spoken/get/homework',
  spokenWordQ:    'https://mhw.zhixue.com/hw/spoken/list/word/question',
  spokenEssayQ:   'https://mhw.zhixue.com/hw/spoken/list/essay/question',
  spokenSubmit:   'https://mhw.zhixue.com/hw/spoken/submit/answer',
  // 官方 App 提交前会先调这个钩子（反编译确认，返回值忽略）
  spokenPreSubmit: 'https://mhw.zhixue.com/hw/spoken/pre/submit/answer',
  // 107 新打卡（H5 逆向自 learningTask/topic.js 的接口表）
  clockDetail: 'https://mhw.zhixue.com/hw/clock/answer/getClockHomeworkDetail',
  clockSubmit: 'https://mhw.zhixue.com/hw/clock/answer/submit',
};

const SUBJECT_COLORS = {
  '语文':   'red',
  '数学':   'blue',
  '英语':   'green',
  '物理':   'cyan',
  '化学':   'magenta',
  '生物':   'yellow',
  '历史':   'white',
  '地理':   'gray',
  '政治':   'white',
  '体育':   'green',
  'default':'white',
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build the params object for mhwRequest.
 * Token is placed in headers by mhwRequest — do NOT include it here.
 * @param {object} extra  params to pass in the body.params block
 */
function buildMhwParams(extra) {
  return Object.assign({}, extra);
}

/**
 * Safely extract the data payload from an API response.
 *
 * api.mhwRequest / api.apiGet return a wrapper:
 *   { success, data: <server JSON>, statusCode, method }
 *
 * The server JSON itself may be shaped as:
 *   { code, data: <payload>, message }   ← mhw
 *   { result: { data: <payload> } }      ← some endpoints
 *   <payload> directly
 */
function extractData(response) {
  if (!response) return null;

  // Step 1: unwrap the api.js transport wrapper { success, data, statusCode }
  const serverJson = (response.data !== undefined && response.success !== undefined)
    ? response.data
    : response;

  if (!serverJson) return null;

  // Step 2: unwrap server-level envelope
  // mhw: { code, data: <payload>, message }
  if (serverJson.data !== undefined && serverJson.code !== undefined) {
    return serverJson.data;
  }
  // legacy: { result: { data: <payload> } }
  if (serverJson.result && serverJson.result.data !== undefined) {
    return serverJson.result.data;
  }
  // legacy: { result: <payload> }
  if (serverJson.result !== undefined) {
    return serverJson.result;
  }
  // no envelope — payload is the server JSON itself
  return serverJson;
}

/**
 * Return true when the top-level response indicates success.
 */
function isSuccess(response) {
  if (!response) return false;
  // mhw-style errorCode
  if (response.errorCode !== undefined) return response.errorCode === 0;
  if (response.result && response.result.errorCode !== undefined)
    return response.result.errorCode === 0;
  // mhw string codes
  if (response.code !== undefined) {
    if (response.code === '0000' || response.code === '000000') return true;
    return response.code === 200 || response.code === 0 ||
           response.code === '200' || response.code === 'success';
  }
  if (response.success !== undefined) return !!response.success;
  return true; // assume success if no error indicator
}

/**
 * Normalize a single raw homework object into the canonical shape.
 */
function normalizeHomework(hw) {
  return {
    id:          hw.stuHwId      || hw.homeworkId  || hw.id    || '',
    hwId:        hw.hwId         || '',
    studentId:   hw.studentId    || '',
    title:       hw.homeworkTitle || hw.title      || hw.name  || '',
    subject:     hw.subjectName || SUBJECT_NAME_MAP[hw.subjectCode] || SUBJECT_NAME_MAP[hw.subjectId] || hw.subject || '',
    subjectId:   hw.subjectCode  || hw.subjectId   || '',
    type:        hw.hwType !== undefined ? hw.hwType : (hw.homeworkType || hw.type || 0),
    // 提交状态：服务端真实字段是 completeStatus（0=未完成, 1=已提交）。
    // 注意 item.status 是「作业状态码 hwStateCode」（1=进行中, 4=已过期,
    // 5/6/7=已提交后的各种状态），跟是否提交完全不是一回事 ——
    // 之前误把 item.status 当提交状态，导致待完成作业全显示「已提交」，
    // 批量提交也筛不出任何作业。
    status:      hw.completeStatus !== undefined ? Number(hw.completeStatus)
                 : (hw.submitStatus !== undefined ? hw.submitStatus
                 : (hw.stuHwStatus !== undefined ? hw.stuHwStatus : 0)),
    // 原始作业状态码，拼 H5 地址时要用
    stateCode:   hw.status,
    // 是否允许补做（H5 地址的 enterStatus/type 参数要用）
    isAllowMakeup: !!hw.isAllowMakeup,
    canOperation:  !!hw.canOperation,
    // 每日打卡作业：completeStatus=1 但今天还能打卡（App 的「未完成」含这类）
    todayPunch:    Number(hw.hwType) === 107 && !!hw.canOperation,
    // 批改完成：人工批改题目全部批完（没有人工题则视为不适用）
    corrected:   Number(hw.manualCorrectQuesCnt || 0) > 0 &&
                 Number(hw.manualCorrectedQuesCnt || 0) >= Number(hw.manualCorrectQuesCnt || 0),
    deadline:    hw.endTime      || hw.endDateTime || hw.finishTime  || hw.deadline || '',
    teacherName: hw.teacherName  || hw.teacher     || '',
    description: hw.homeworkContent || hw.content  || hw.description || '',
    classId:     hw.classId      || '',
    attachments: hw.attachList   || hw.attachments || [],
  };
}

/**
 * Normalize a single raw homework into the detail shape (superset of list shape).
 */
function normalizeHomeworkDetail(item) {
  const base = normalizeHomework(item);
  return Object.assign(base, {
    sampleAudioUrl: item.sampleAudioUrl || item.audioUrl  || item.sampleAudio || '',
    requireAudio:   item.requireAudio   || item.needAudio || false,
    webviewUrl:     item.webviewUrl     || item.h5Url     || item.url         || '',
    topics:         item.topicList      || item.topics    || [],
    myAnswer:       item.myAnswer       || item.answerContent || '',
    myAudioUrl:     item.myAudioUrl     || '',
    // 答题卡：题目树（questionDetail + childQuestions）
    questions:      item.questions      || [],
    submitType:     item.submitType     || '',
    hwQueryType:    item.hwQueryType,
    expectAnswerDuration: item.expectAnswerDuration || 0,
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Fetch available subjects for the student.
 * @param {string} token
 * @param {object} cookies
 * @returns {Promise<Array<{id: string, name: string}>>}
 */
async function getSubjects(token, cookies) {
  try {
    const params = buildMhwParams({});
    const response = await api.mhwRequest(URLS.subjects, token, params, cookies);

    if (isSuccess(response)) {
      // Confirmed structure: { code: "000000", result: [{code, name, sort}, ...] }
      // extractData returns serverJson.result when present
      const data = extractData(response);
      let list = null;

      if (Array.isArray(data)) {
        list = data;
      } else if (data && Array.isArray(data.list)) {
        list = data.list;
      } else if (data && Array.isArray(data.subjects)) {
        list = data.subjects;
      }

      if (list && list.length > 0) {
        return list.map((s) => ({
          id:   s.code       || s.subjectId || s.id   || '',
          name: s.name       || s.subjectName          || '',
        }));
      }
    }
  } catch (err) {
    console.error('[homework] getSubjects failed:', err && err.message);
  }

  return [];
}

/**
 * Fetch the homework list.
 * @param {string} token
 * @param {object} cookies
 * @param {{ subjectId?: string, status?: number, pageIndex?: number, pageSize?: number }} options
 * @returns {Promise<{ list: Array, page: number, totalPages: number, totalElements: number }>}
 */
async function getHomeworkList(token, cookies, options) {
  options = options || {};
  // API 接受的分页参数名是 "page"（不是 pageIndex）
  const page     = options.pageIndex !== undefined ? options.pageIndex :
                   options.page      !== undefined ? options.page      : 1;
  const pageSize = options.pageSize  !== undefined ? options.pageSize  : 20;

  // status === -1  → fetch both 0 and 1, merge results
  // status === undefined/null → default to 0 (pending)
  // otherwise use the specified status value
  const statusValues = (options.status === -1)
    ? [0, 1]
    : [options.status !== undefined && options.status !== null ? options.status : 0];

  // 待完成视图：打卡类作业是"每天打一次"，completeStatus=1 但今天没打卡
  // 仍可作答（canOperation=true 且未过期）。官方 App 的「未完成」包含这类，
  // 服务端却把它们分到 status=1。这里追加探测已提交列表前两页并合并。
  const mergeTodayPunch = statusValues.length === 1 && statusValues[0] === 0;

  // Extract paged result from raw mhw response
  function extractPaged(response) {
    if (!isSuccess(response)) return null;
    const serverJson = response && response.data;
    if (!serverJson) return null;
    const result = serverJson.result;
    if (!result) return null;
    const content =
      (result.content      && Array.isArray(result.content))      ? result.content :
      (result.homeworkList && Array.isArray(result.homeworkList))  ? result.homeworkList :
      (result.list         && Array.isArray(result.list))          ? result.list :
      Array.isArray(result)                                        ? result : [];
    return {
      content,
      page:          result.page       || page,
      totalPages:    result.totalPages || 1,
      totalElements: result.totalElements || content.length,
    };
  }

  const merged = new Map();
  let retPage = page;
  let retTotalPages = 1;
  let retTotalElements = 0;

  for (const statusVal of statusValues) {
    try {
      // 使用 "page" 作为分页参数名（经实测确认）
      const extra = { page, pageSize, status: statusVal };
      if (options.subjectId !== undefined && options.subjectId !== null && options.subjectId !== '') {
        extra.subjectCode = options.subjectId;
      }
      const params = buildMhwParams(extra);
      const response = await api.mhwRequest(URLS.list, token, params, cookies);
      const paged = extractPaged(response);
      if (paged && paged.content.length > 0) {
        paged.content.forEach((hw) => {
          const norm = normalizeHomework(hw);
          const key  = norm.id || JSON.stringify(norm);
          merged.set(key, norm);
        });
        retPage          = paged.page;
        retTotalPages    = Math.max(retTotalPages,    paged.totalPages);
        retTotalElements = Math.max(retTotalElements, paged.totalElements);
      }
    } catch (_) {
      // continue to next status
    }
  }

  // 合并「今日待打卡」：已提交列表里 107 且 canOperation 且未过期的作业
  if (mergeTodayPunch) {
    const now = Date.now();
    for (let pg = 1; pg <= 2; pg++) {
      try {
        const params = buildMhwParams({ page: pg, pageSize: 50, status: 1 });
        const response = await api.mhwRequest(URLS.list, token, params, cookies);
        const paged = extractPaged(response);
        if (!paged) break;
        paged.content.forEach(function (hw) {
          if (Number(hw.hwType) !== 107 || !hw.canOperation) return;
          if (!(hw.endTime > now)) return;
          const norm = normalizeHomework(hw);
          // 官方 App 把这类显示为「未完成」：今天还没打卡
          norm.status = 0;
          norm.todayPunch = true;
          merged.set(norm.id || JSON.stringify(hw), norm);
          retTotalElements += 1;
        });
        if (pg * 50 >= (paged.totalElements || 0)) break;
      } catch (_) {
        break;
      }
    }
  }

  return {
    list:          Array.from(merged.values()),
    page:          retPage,
    totalPages:    retTotalPages,
    totalElements: retTotalElements,
  };
}

/**
 * Fetch detailed information about a single homework.
 *
 * The MHW detail endpoint requires { hwId, studentId } — NOT the stuHwId.
 * Accept either a homework object (from getHomeworks) that carries both
 * hwId and studentId, or fall back to treating the argument as a bare hwId
 * string when studentId is provided separately.
 *
 * @param {string} token
 * @param {object} cookies
 * @param {object|string} hwOrId  - normalized homework object (preferred) or bare hwId string
 * @param {string}        [studentId] - required when hwOrId is a plain string
 * @returns {Promise<object|null>}
 */
async function getHomeworkDetail(token, cookies, hwOrId, studentId) {
  try {
    let hwId, sid;

    if (hwOrId && typeof hwOrId === 'object') {
      // Preferred: pass the normalized homework object from getHomeworks()
      hwId = hwOrId.hwId || hwOrId.id || '';
      sid  = hwOrId.studentId || '';
    } else {
      // Legacy: bare string ID — caller must supply studentId
      hwId = hwOrId || '';
      sid  = studentId || '';
    }

    if (!hwId || !sid) {
      console.error('[homework] getHomeworkDetail: hwId and studentId are required');
      return null;
    }

    const params = buildMhwParams({ hwId, studentId: sid });
    const response = await api.mhwRequest(URLS.detail, token, params, cookies);

    if (isSuccess(response)) {
      // Confirmed structure: { code: "000000", result: { id, hwId, title, ... } }
      // extractData returns serverJson.result (the homework detail object directly)
      const data = extractData(response);
      let item = null;

      if (data && !Array.isArray(data) && typeof data === 'object') {
        item = data;
      } else if (Array.isArray(data) && data.length > 0) {
        item = data[0];
      }

      if (item) {
        const detail = normalizeHomeworkDetail(item);

        // 详情接口没有 completeStatus，只有 stuHwStatus（hwStateCode 语义：
        // 1=进行中、5/6/7=已提交后各状态）。normalizeHomework 的兜底链会把
        // stuHwStatus=1 误当成「已提交」。调用方传入的是列表项（含权威的
        // completeStatus/stateCode/isAllowMakeup），用它覆盖。
        if (hwOrId && typeof hwOrId === 'object') {
          if (hwOrId.status !== undefined)          detail.status = hwOrId.status;
          if (hwOrId.stateCode !== undefined)       detail.stateCode = hwOrId.stateCode;
          if (hwOrId.isAllowMakeup !== undefined)   detail.isAllowMakeup = hwOrId.isAllowMakeup;
          if (hwOrId.corrected !== undefined)      detail.corrected = hwOrId.corrected;
          if (hwOrId.todayPunch)                   detail.todayPunch = true;
          // 详情接口不返回 studentId（拼 H5 URL、重拉详情都要用），
          // 从传入的列表项继承；hwId/classId 同理兜底
          if (!detail.studentId && hwOrId.studentId) detail.studentId = hwOrId.studentId;
          if (!detail.hwId && hwOrId.hwId)           detail.hwId = hwOrId.hwId;
          if (!detail.classId && hwOrId.classId)     detail.classId = hwOrId.classId;
          if (detail.type === undefined || detail.type === 0) detail.type = hwOrId.type;
        } else if (detail.stateCode === undefined) {
          // 裸 hwId 调用：从 stuHwStatus 推导（1/2/3=未提交，其余=已提交）
          const sc = Number(item.stuHwStatus);
          detail.status = (sc >= 1 && sc <= 4) ? 0 : 1;
        }

        return detail;
      }
    }
  } catch (err) {
    console.error('[homework] getHomeworkDetail failed:', err && err.message);
  }

  return null;
}

/**
 * 新平台作业类型（App: UploadHelper.isNewPlatform）
 * 100/101/102 答题卡、104/105/106 答题、111 试卷、120
 */
const NEW_PLATFORM_TYPES = [100, 101, 102, 104, 105, 106, 111, 120];

function isNewPlatform(hwType) {
  return NEW_PLATFORM_TYPES.indexOf(Number(hwType)) !== -1;
}

/** 新平台默认 stuSubmitModel（AModel 的子集） */
function defaultSubmitModel(hw) {
  return {
    hwId:                    hw.hwId,
    stuHwId:                 hw.id,
    isCommit:                true,
    completedQuestionCount:  0,
    costTime:                0,
    practiceTimes:           1,
    reviseStatus:            0,
  };
}

/**
 * 通道 A：新平台（答题卡/试卷类）
 *   POST /hw/answer/homework/pre/submit   提交前登记
 *   POST /hw/answer/homework/submit       JSON，questions[]
 *
 * @param {object} opts - { questions: [{questionId, childQuestionId, answer,
 *                          score, correctResult, duration, attachments}],
 *                          submitType, duration, paperExpandQuesSubmit }
 */
async function submitNewPlatform(token, cookies, hw, opts) {
  const o = opts || {};
  const questions = Array.isArray(o.questions) ? o.questions : [];
  // submitType 必须是数字字符串（实测 '1'/'2'/'0' 均可，空串会报 900001 无效的参数）
  const submitType = String(o.submitType === undefined || o.submitType === null || o.submitType === ''
    ? '1' : o.submitType);
  const duration = o.duration || 0;
  const hwId = hw.hwId || '';

  // 提交前登记（失败不阻断，与 App 一致）
  try {
    await api.mhwRequest(URLS.preSubmit, token, {
      hwId,
      stuHwId: hw.id,
      submitType,
      duration,
      questions: questions.map(function (q) {
        return { questionId: q.questionId || '', childQuestionId: q.childQuestionId || '' };
      }),
      childQuestionIds: questions.map(function (q) { return q.childQuestionId || ''; }),
    }, cookies);
  } catch (_) {}

  const body = {
    hwId,
    stuHwId: hw.id,
    submitType,
    duration,
    questions: questions.map(function (q) {
      return {
        questionId:      q.questionId || '',
        childQuestionId: q.childQuestionId || '',
        answer:          q.answer || '',
        score:           typeof q.score === 'number' ? q.score : 0,
        correctResult:   q.correctResult || 0,
        duration:        q.duration || 0,
        feedback:        0,
        attachments:     q.attachments || [],
      };
    }),
    paperExpandQuesSubmit: o.paperExpandQuesSubmit || { questions: [] },
  };

  try {
    const res = await api.mhwRequest(URLS.submit, token, body, cookies);
    if (isSuccess(res)) return { success: true, message: '提交成功' };
    const info = (res && res.data && (res.data.info || res.data.detail)) || '提交失败';
    return { success: false, message: info };
  } catch (err) {
    return { success: false, message: err && err.message ? err.message : '提交失败' };
  }
}

/**
 * 107 新打卡：打卡详情
 * POST /hw/clock/answer/getClockHomeworkDetail {hwId, stuHwId}
 * 返回 title/description/hwTopicAttachments(老师资料)/hwClockDetailResponse(打卡设置)
 */
async function getClockHomeworkDetail(token, cookies, hw) {
  try {
    const res = await api.mhwRequest(URLS.clockDetail, token,
      { hwId: hw.hwId, stuHwId: hw.id }, cookies);
    const d = res && res.data;
    if (d && d.code === '000000' && d.result) return d.result;
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * 扩展名 → 打卡 fileType（逆向自 topic.js 的 attachmentDTO）：
 *   1=照片 2=音频 3=视频 4=其他文件 5=纯文本
 */
function clockFileTypeOf(name) {
  const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = m ? m[1] : '';
  if (['jpg','jpeg','png','gif','webp','bmp','heic'].indexOf(ext) !== -1) return 1;
  if (['mp3','wav','m4a','aac','amr','wma'].indexOf(ext) !== -1) return 2;
  if (['mp4','mov','avi','mkv','3gp','flv'].indexOf(ext) !== -1) return 3;
  return 4;
}

/**
 * 107 新打卡：提交打卡
 * POST /hw/clock/answer/submit
 * params = { attachmentDTOs, type, hwId, stuHwId [, recordId, doDate] }
 * attachmentDTO = { fileType, sourceType:1, path, sort, description,
 *                   videoDuration:0, videoCoverUrl:'', name, size,
 *                   convertedId:'', extensionName }
 * type: 1=作答 2=重做 3=补做
 */
async function submitClockHomework(token, cookies, hw, opts) {
  const o = opts || {};
  const body = {
    attachmentDTOs: o.attachments || [],
    type:          o.type || 1,
    hwId:          hw.hwId,
    stuHwId:       hw.id,
  };
  if (o.recordId) body.recordId = o.recordId;
  if (o.doDate)    body.doDate    = o.doDate;

  try {
    const res = await api.mhwRequest(URLS.clockSubmit, token, body, cookies);
    const d = res && res.data;
    if (d && d.code === '000000') return { success: true, message: '提交成功' };
    // 失败时把完整报文与响应落到日志，便于定位服务端校验点
    try {
      require('fs').appendFileSync('/tmp/zhixue_tui.log',
        '[' + new Date().toISOString() + '] CLOCK_SUBMIT_FAIL\n' +
        '  request = ' + JSON.stringify(body) + '\n' +
        '  response = ' + JSON.stringify(d) + '\n');
    } catch (_) {}
    return {
      success: false,
      message: (d && (d.info || d.detail)) || '提交失败',
      code:    d && d.code,
      raw:     d,
    };
  } catch (err) {
    return { success: false, message: (err && err.message) || '提交失败' };
  }
}

/**
 * 通道 B：旧平台（打卡 13/107、听说 6/17、作文 114/115 等）
 *   GET /homework_middle_service/stuapp/submitHomework
 *       ?hwType=&stuSubmitModel=&stuMainQuesList=&stuHwResList=
 * 三个 *List 都是 JSON 字符串。
 */
async function submitOldPlatform(token, cookies, hw, opts) {
  const o = opts || {};
  const params = {
    // 旧服务的 token 必须放在表单字段里
    token:           token,
    hwType:          hw.type,
    stuSubmitModel:  JSON.stringify(o.submitModel || defaultSubmitModel(hw)),
    stuMainQuesList: JSON.stringify(o.mainQuesList || []),
    stuHwResList:    JSON.stringify(o.resList || []),
  };

  try {
    const res = await api.mhwPostForm(URLS.oldSubmit, token, params, cookies);
    if (isSuccess(res)) return { success: true, message: '提交成功' };
    const info = (res && res.data && (res.data.info || res.data.detail)) || '提交失败';
    return { success: false, message: info };
  } catch (err) {
    return { success: false, message: err && err.message ? err.message : '提交失败' };
  }
}

/**
 * 提交作业总入口：按 hwType 选通道（对齐 App 的 StuUploadService）。
 *
 * @param {object} submitData
 *   新平台：{ questions, submitType, duration }
 *   旧平台：{ resList, mainQuesList, submitModel }
 */
async function submitHomework(token, cookies, hw, submitData) {
  submitData = submitData || {};

  if (isNewPlatform(hw.type)) {
    return submitNewPlatform(token, cookies, hw, {
      questions:       submitData.questions || [],
      submitType:      submitData.submitType,
      duration:        submitData.duration,
      paperExpandQuesSubmit: submitData.paperExpandQuesSubmit,
    });
  }

  return submitOldPlatform(token, cookies, hw, {
    resList:      submitData.resList || [],
    mainQuesList: submitData.mainQuesList || [],
    submitModel:  submitData.submitModel,
  });
}

/**
 * 把详情里的题目树展开成扁平列表：
 *   questions[].questionDetail + questions[].childQuestions[].childQuestionDetail
 */
function flattenAnswerCardQuestions(detail) {
  const out = [];
  const qs = (detail && detail.questions) || [];
  for (const q of qs) {
    const qd = q.questionDetail || {};
    const children = (Array.isArray(q.childQuestions) && q.childQuestions.length)
      ? q.childQuestions
      : [{ childQuestionDetail: qd }];
    for (const c of children) {
      const cd = c.childQuestionDetail || {};
      out.push({
        questionId:      cd.questionId || qd.questionId || '',
        childQuestionId: cd.childQuestionId || '',
        title:           cd.title || qd.title || '',
        score:           cd.score || qd.score || 0,
        objective:       cd.objective !== undefined ? cd.objective : qd.objective,
        optionCount:     cd.optionCount || 0,
        sectionName:     cd.sectionName || qd.sectionName || '',
      });
    }
  }
  return out;
}

/**
 * 提交答题卡（新平台）。
 * @param {object} answers - { childQuestionId: 'A', 0: 'A' } 形式，索引或 id 都行
 */
async function submitAnswerCard(token, cookies, hw, answers) {
  const list = flattenAnswerCardQuestions(hw);
  const map = answers || {};
  const questions = list.map(function (q, i) {
    let a = '';
    if (map[q.childQuestionId] !== undefined) a = map[q.childQuestionId];
    else if (map[i] !== undefined) a = map[i];
    return {
      questionId:      q.questionId,
      childQuestionId: q.childQuestionId,
      answer:          String(a == null ? '' : a),
      score:           0,
      correctResult:   0,
    };
  });

  return submitNewPlatform(token, cookies, hw, {
    questions,
    submitType: hw.submitType || '',
  });
}

/** 兼容旧调用：把一段文本当成第一题答案提交 */
async function submitH5Answer(token, cookies, hw, answerText) {
  const list = flattenAnswerCardQuestions(hw);
  const text = (answerText || '').trim();
  const map = {};
  if (list.length && text) map[list[0].childQuestionId] = text;
  return submitAnswerCard(token, cookies, hw, map);
}

/**
 * Fetch homework authority/permission info.
 * @param {string} token
 * @param {object} cookies
 * @returns {Promise<object>}
 */
async function getHomeworkAuthority(token, cookies) {
  try {
    const params = buildMhwParams({});
    const response = await api.mhwRequest(URLS.authority, token, params, cookies);

    if (isSuccess(response)) {
      const data = extractData(response);
      if (data && typeof data === 'object') {
        return data;
      }
    }
  } catch (err) {
    // ignore
  }

  return {};
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

// 纯 ASCII 标记：emoji 在不同终端里宽度不一致，会撑破定宽布局
const TYPE_ICONS = {
  0: '',      // 普通
  1: '[S]',   // 语音朗读
  2: '[P]',   // 拍照上传
  3: '[W]',   // WebView
};

// 与 completeStatus 对应（0=未完成, 1=已提交）
const STATUS_LABELS = {
  0: '待完成',
  1: '已提交',
};

/**
 * 把服务端五花八门的日期字段统一转成 Date。
 * 可能是：数字时间戳、数字字符串、"2026-12-10 23:59:00"、ISO、{time:...}、null
 */
function toDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;

  if (typeof v === 'number') {
    if (!isFinite(v) || v <= 0) return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }

  if (typeof v === 'object') {
    // {time: ...} / {timestamp: ...} / {value: ...}
    const inner = v.time !== undefined ? v.time
                : v.timestamp !== undefined ? v.timestamp
                : v.value !== undefined ? v.value : null;
    return inner === null ? null : toDate(inner);
  }

  const s = String(v).trim();
  if (!s || s === '0') return null;
  if (/^\d{10,}$/.test(s)) {
    const n = parseInt(s, 10);
    // 10 位按秒，13 位按毫秒
    const d = new Date(s.length <= 10 ? n * 1000 : n);
    return isNaN(d.getTime()) ? null : d;
  }
  // "2026-12-10 23:59:00" 在部分环境解析不稳，补成 ISO
  const norm = s.replace(' ', 'T');
  let d = new Date(norm);
  if (isNaN(d.getTime())) d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Format a date/timestamp into a short YYYY-MM-DD display.
 * Accepts ISO strings, epoch ms (number or string), or pre-formatted dates.
 */
function formatDeadline(deadline) {
  const d = toDate(deadline);
  if (!d) {
    return deadline ? String(deadline).slice(0, 10) : '';
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** YYYY-MM-DD HH:MM（列表用，比日期多精确到分钟） */
function formatDeadlineTime(deadline) {
  const d = toDate(deadline);
  if (!d) return '';
  const date = formatDeadline(d);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${date} ${hh}:${mm}`;
}

/**
 * Format an array of normalized homework objects into display strings for TUI list.
 * Format: "[科目] 标题 [状态] 截止:日期 (类型图标)"
 * @param {Array} homeworks
 * @returns {string[]}
 */
function formatHomeworkList(homeworks) {
  if (!Array.isArray(homeworks)) return [];

  return homeworks.map((hw) => {
    // Subject tag
    const subject = hw.subject ? `[${hw.subject}]` : '';

    // Title — truncate to 30 chars
    let title = hw.title || '(无标题)';
    if (title.length > 30) {
      title = title.slice(0, 29) + '…';
    }

    // Status label
    const statusLabel = STATUS_LABELS[hw.status] !== undefined
      ? STATUS_LABELS[hw.status]
      : String(hw.status);

    // Deadline
    const deadlineStr = hw.deadline ? `截止:${formatDeadline(hw.deadline)}` : '';

    // Type icon
    const typeIcon = TYPE_ICONS[hw.type] !== undefined ? TYPE_ICONS[hw.type] : '';

    // Assemble — omit empty fragments
    const parts = [subject, title, `[${statusLabel}]`];
    if (deadlineStr) parts.push(deadlineStr);
    if (typeIcon)    parts.push(`(${typeIcon})`);

    return parts.join(' ').trim();
  });
}

// ---------------------------------------------------------------------------
// hwType classification & H5 URL helpers
// ---------------------------------------------------------------------------

/**
 * Classify a hwType integer into a handling category.
 * @param {number} hwType
 * @returns {'h5'|'speech'|'punchcard'|'standard'}
 */
function classifyHwType(hwType) {
  // H5 答题类（需要 WebView，CLI 只能打开浏览器）
  const H5_TYPES       = [100, 101, 102, 103, 104, 105, 106, 114, 115, 116, 120, 200, 201, 10086];
  // 语音/听说类（CLI 支持录音上传，或打开 H5）
  const SPEECH_TYPES   = [6, 17, 110];
  // 打卡类（CLI 支持上传媒体文件）
  const PUNCHCARD_TYPES = [13, 107];
  // 普通答题（老接口）
  const STANDARD_TYPES = [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12];

  if (H5_TYPES.includes(hwType))       return 'h5';
  if (SPEECH_TYPES.includes(hwType))   return 'speech';
  if (PUNCHCARD_TYPES.includes(hwType)) return 'punchcard';
  if (STANDARD_TYPES.includes(hwType)) return 'standard';
  return 'h5'; // 未知类型默认 H5
}

/**
 * Build the H5 WebView URL for a given homework.
 * @param {object} hw     - normalized homework object
 * @param {string} token
 * @returns {string}
 */
/**
 * 生成作业的 H5 地址。路由表逐条对齐 App（router/a.java + router/b.java，
 * release 基址 https://mhw.zhixue.com/zhixuestudent）。
 *
 * enterStatus / answerStatus / type 参数：1=作答 2=重做 3=补做 4=过期
 */
function buildH5Url(hw, token) {
  const BASE   = 'https://mhw.zhixue.com/zhixuestudent';
  const hwType = Number(hw.type);
  const hwId   = hw.hwId || '';
  const stuHwId = hw.id || '';
  const studentId = hw.studentId || '';

  const stateCode = hw.stateCode !== undefined ? Number(hw.stateCode) : 1;
  let st = 1;
  if (stateCode === 4) st = 4;
  else if (hw.isAllowMakeup) st = 3;

  let path;
  switch (hwType) {
    case 107:
      // 新打卡：learningTask/topic.html#/reply
      path = '/views/learningTask/topic.html#/reply?hwId=' + hwId +
             '&stuHwId=' + stuHwId + '&studentId=' + studentId +
             '&enterStatus=' + st + '&showFile=1';
      break;
    case 105: {
      // 答题卡：answerSheet/reply.html#/briefInfo（type 空串=正常作答）
      // App 模板自带 &token=%s，这里跟着拼
      path = '/views/answerSheet/reply.html#/briefInfo?hwId=' + hwId +
             '&stuHwId=' + stuHwId + '&studentId=' + studentId +
             '&type=' + (st === 2 ? 'redo' : st === 3 ? 'makeup' : st === 4 ? 'expire' : '') +
             '&token=' + encodeURIComponent(token || '');
      break;
    }
    case 104:
      path = '/views/classIndividLearn/class-individ-topic.html#/?homeWorkId=' + hwId +
             '&stuHwId=' + stuHwId + '&answerStatus=' + st + '&studentId=' + studentId;
      break;
    case 106:
      path = '/views/examIndividLearn/exam-individ-topic.html#/?homeWorkId=' + hwId +
             '&stuHwId=' + stuHwId + '&answerStatus=' + st + '&studentId=' + studentId;
      break;
    case 100:
    case 101:
      path = '/views/stage-review/class-mistakes-topic.html?homeWorkId=' + hwId +
             '&stuHwId=' + stuHwId + '&studentId=' + studentId;
      break;
    case 114:
    case 115:
      // 智作文
      path = '/views/index.html#/wisdom-essay-answer?hwId=' + hwId + '&classId=' + (hw.classId || '') +
             '&hwType=' + hwType + '&hwStateCode=' + stateCode + '&stuHwId=' + stuHwId;
      break;
    default:
      // 通用（110 语音 / 103 等）：exercises-work-home.html
      path = '/views/exercises-work/exercises-work-home.html#/?hwId=' + hwId +
             '&stuHwId=' + stuHwId + '&hwType=' + hwType +
             '&studentId=' + studentId + '&classId=' + (hw.classId || '');
      break;
  }

  let url = BASE + path;
  if (token && hwType !== 105) url += '&token=' + encodeURIComponent(token);
  return url;
}

/**
 * Fetch every homework across all pages (auto-paginate).
 *
 * @param {string} token
 * @param {object} cookies
 * @param {object} [options]
 * @param {number} [options.status=0]  -1 = 待完成+已提交
 * @param {number} [options.pageSize=20]
 * @param {string} [options.subjectId]
 * @param {number} [options.maxPages=60] 安全上限，防止死循环
 * @returns {Promise<{list:Array, pages:number, totalElements:number}>}
 */
async function getAllHomeworks(token, cookies, options) {
  options = options || {};
  const pageSize = options.pageSize || 20;
  const status   = options.status !== undefined ? options.status : 0;
  const maxPages = options.maxPages || 60;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const merged = new Map();
  let page = 1;
  let totalPages = 1;
  let totalElements = 0;
  let pagesFetched = 0;
  let totalPagesKnown = false;

  function report(extra) {
    if (!onProgress) return;
    onProgress(Object.assign({
      page:        page,
      pagesFetched: pagesFetched,
      totalPages:  totalPagesKnown ? totalPages : null,
      remaining:   totalPagesKnown ? Math.max(0, totalPages - pagesFetched) : null,
      items:       merged.size,
    }, extra || {}));
  }

  report({ phase: 'start' });

  while (page <= totalPages && page <= maxPages) {
    let res = null;
    try {
      res = await getHomeworkList(token, cookies, {
        pageIndex: page,
        pageSize,
        status,
        subjectId: options.subjectId,
      });
    } catch (err) {
      res = null;
      if (page === 1) {
        // 第一页就失败，说明是网络/登录问题，直接抛出更有意义
        throw err;
      }
    }
    if (!res) break;

    pagesFetched++;
    const list = res.list || [];
    for (const hw of list) {
      const key = hw.id || hw.hwId || JSON.stringify(hw);
      if (!merged.has(key)) merged.set(key, hw);
    }

    if (res.totalPages && res.totalPages > 0) {
      totalPages = res.totalPages;
      totalPagesKnown = true;
    }
    totalElements = res.totalElements || merged.size;

    report({ phase: 'page', lastPageItems: list.length });

    if (list.length === 0) break;
    page++;
  }

  page = pagesFetched;
  report({ phase: 'done' });

  return {
    list: Array.from(merged.values()),
    pages: pagesFetched,
    totalPages: totalPagesKnown ? totalPages : pagesFetched,
    totalElements,
  };
}

// ---------------------------------------------------------------------------
// Speech homework
// ---------------------------------------------------------------------------

// AnswerType 枚举（来自 AnswerType.java 逆向）
// 朗读/跟读类：客户端可直接提交（无需实际录音评测）
// manualJudge 类：客户端打印题目，由用户手动判断对/错后提交
const SPOKEN_ANSWER_TYPE = {
  1:  { name: '单词跟读',     supported: true,  manualJudge: false },
  2:  { name: '英译中',       supported: false, manualJudge: true  },
  3:  { name: '中译英',       supported: false, manualJudge: true  },
  4:  { name: '听音选词',     supported: false, manualJudge: true  },
  5:  { name: '单词拼写',     supported: false, manualJudge: true  },
  6:  { name: '例句跟读',     supported: true,  manualJudge: false },
  7:  { name: '句子填空',     supported: false, manualJudge: true  },
  8:  { name: '情景对话',     supported: true,  manualJudge: false },
  10: { name: '英文全篇朗读', supported: true,  manualJudge: false },
  11: { name: '英文逐段朗读', supported: true,  manualJudge: false },
  12: { name: '英文全篇背诵', supported: true,  manualJudge: false },
  13: { name: '英文逐段背诵', supported: true,  manualJudge: false },
  15: { name: '生词跟读',     supported: true,  manualJudge: false },
  16: { name: '全篇朗读',     supported: true,  manualJudge: false },
  17: { name: '逐段朗读',     supported: true,  manualJudge: false },
  18: { name: '全篇背诵',     supported: true,  manualJudge: false },
  19: { name: '逐段背诵',     supported: true,  manualJudge: false },
};

function isAnswerTypeSupported(answerType) {
  const t = SPOKEN_ANSWER_TYPE[answerType];
  return t ? t.supported : false;
}

function isAnswerTypeManualJudge(answerType) {
  const t = SPOKEN_ANSWER_TYPE[answerType];
  return t ? (t.manualJudge === true) : false;
}

function answerTypeName(answerType) {
  const t = SPOKEN_ANSWER_TYPE[answerType];
  return t ? t.name : String(answerType);
}

/**

 * Fetch the full speech homework detail including all questions.
 *
 * Endpoints (reversed from dex strings):
 *   hw/spoken/get/homework        → SpeechMainModel (hwSpokenCategoryList)
 *   hw/spoken/list/word/question  → word questions for categoryType=1
 *   hw/spoken/list/essay/question → essay questions for categoryType=2,3,...
 *
 * Params for all three: { hwId, stuHwId, categoryType? }
 *
 * @param {string} token
 * @param {object} cookies
 * @param {object} hw  - normalized homework object (hwId, id=stuHwId, studentId)
 * @returns {Promise<{
 *   hwId, stuHwId, title, isEnglish, isExpired, isAllowMakeup,
 *   hwSpokenCategoryList: Array<{
 *     categoryType, categoryTypeName, questionCount, textCount,
 *     questions: Array   ← flat list of question objects
 *   }>
 * }|null>}
 */
async function getSpeechHomeworkDetail(token, cookies, hw) {
  const hwId   = hw.hwId || hw.id || '';
  const stuHwId = hw.id  || '';

  if (!hwId || !stuHwId) {
    console.error('[homework] getSpeechHomeworkDetail: hwId/stuHwId required');
    return null;
  }

  try {
    // Step 1: get main model (category list, metadata)
    const mainRes = await api.mhwRequest(URLS.spokenGetHw, token, { hwId, stuHwId }, cookies);
    if (!isSuccess(mainRes)) return null;
    const main = mainRes.data && mainRes.data.result;
    if (!main) return null;

    const categories = Array.isArray(main.hwSpokenCategoryList) ? main.hwSpokenCategoryList : [];

    // Step 2: for each category fetch its questions
    const enrichedCats = await Promise.all(categories.map(async (cat) => {
      const ct = cat.categoryType;
      // categoryType 1 = word, 2/3/... = essay
      const url = ct === 1 ? URLS.spokenWordQ : URLS.spokenEssayQ;

      try {
        const qRes = await api.mhwRequest(url, token, { hwId, stuHwId, categoryType: ct }, cookies);
        if (!isSuccess(qRes)) return Object.assign({}, cat, { questions: [] });

        const qResult = qRes.data && qRes.data.result;
        let questions = [];

        if (ct === 1 && qResult && Array.isArray(qResult.wordQuestionTypeList)) {
          // Flatten: each answerType group → its wordQuestionList
          for (const typeGroup of qResult.wordQuestionTypeList) {
            const words = Array.isArray(typeGroup.wordQuestionList) ? typeGroup.wordQuestionList : [];
          const atName = answerTypeName(typeGroup.answerType);
          const supported = isAnswerTypeSupported(typeGroup.answerType);
          const manualJudge = isAnswerTypeManualJudge(typeGroup.answerType);
            for (const w of words) {
              questions.push({
                kind:                 'word',
                answerType:           typeGroup.answerType,
                answerTypeName:       atName,
                supported,
                manualJudge,
                spokenQuestionId:     w.spokenQuestionId     || '',
                spokenChildQuestionId:w.spokenChildQuestionId || '',
                wordName:             w.wordName             || '',
                pronunciation:        w.pronunciation        || '',
                audioUrl:             w.audioUrl             || '',
                wordInterpretList:    w.wordInterpretList     || [],
                options:              w.options              || [],
                answer:               w.answer               || '',
                submitLimitType:      w.submitLimitType       || 0,
              });
            }
          }
        } else if (ct !== 1 && qResult && Array.isArray(qResult.essayQuestionTypeList)) {
          for (const typeGroup of qResult.essayQuestionTypeList) {
            const essays = Array.isArray(typeGroup.essayQuestionList) ? typeGroup.essayQuestionList : [];
            const atName = answerTypeName(typeGroup.answerType);
            const supported = isAnswerTypeSupported(typeGroup.answerType);
            for (const e of essays) {
              questions.push({
                kind:                 'essay',
                answerType:           typeGroup.answerType,
                answerTypeName:       atName,
                supported,
                spokenQuestionId:     e.spokenQuestionId     || '',
                spokenChildQuestionId:e.spokenChildQuestionId || '',
                title:                e.title                || '',
                audioUrl:             e.audioUrl             || '',
                essaySections:        e.essaySections         || [],
                submitLimitType:      e.submitLimitType       || 0,
              });
            }
          }
        }

        return Object.assign({}, cat, { questions });
      } catch (_) {
        return Object.assign({}, cat, { questions: [] });
      }
    }));

    return {
      hwId,
      stuHwId,
      title:          main.title          || hw.title || '',
      isEnglish:      main.isEnglish       || false,
      isExpired:      main.isExpired        || false,
      isAllowMakeup:  main.isAllowMakeup    || false,
      isAllowRecall:  main.isAllowRecall    || false,
      hwSpokenCategoryList: enrichedCats,
    };
  } catch (err) {
    console.error('[homework] getSpeechHomeworkDetail failed:', err && err.message);
    return null;
  }
}

/**
 * Submit spoken homework answers via hw/spoken/submit/answer.
 *
 * Key finding (reversed from API testing):
 *   - spokenAnswerList MUST be a JSON array object in params (NOT JSON-stringified)
 *   - Only supported answerTypes (朗读/跟读 types) should be included
 *   - Uses mhwRequestRaw to avoid stringify of the array
 *
 * @param {string} token
 * @param {object} cookies
 * @param {object} hw      - normalized homework object (hwId, id=stuHwId, studentId, type)
 * @param {Array}  answers - collected from showSpeechHomework:
 *   [{ spokenQuestionId, spokenChildQuestionId, answerType, categoryType, score, audioPath }]
 * @returns {Promise<{ success: boolean, message: string }>}
 */
async function submitSpokenHomework(token, cookies, hw, answers, opts) {
  const hwId    = hw.hwId || '';
  const stuHwId = hw.id   || '';

  // Build spokenAnswerList — array objects, NOT stringified
  const spokenAnswerList = (answers || [])
    .filter((a) => isAnswerTypeSupported(a.answerType) || isAnswerTypeManualJudge(a.answerType))
    .map((a, idx) => ({
      spokenQuestionId:      a.spokenQuestionId      || '',
      spokenChildQuestionId: a.spokenChildQuestionId  || '',
      answerType:            a.answerType             || 0,
      categoryType:          a.categoryType           || 1,
      score:                 typeof a.score === 'number' ? a.score : 100,
      accuracyScore:         0.0,
      fluencyScore:          0.0,
      integrityScore:        0.0,
      standardScore:         0.0,
      toneScore:             0.0,
      phoneScore:            0.0,
      traceId:               '',
      questionIndex:         idx,
      questionContent:       a.questionContent        || '',
    studentAnswer:         a.studentAnswer || '',
      wordDetailList:        [],
      attachments: a.audioPath
        ? [{ path: a.audioPath, extensionName: 'mp3', fileType: 2, sort: 0, sourceType: 1 }]
        : [],
    }));

  // 官方报文（反编译 com.iflytek.elpmobile.smartlearning 得到）：
  //   Params = { stuHwId, submittedDuration, spokenAnswerList }
  //   单词题（categoryType == 1）不发送 accuracy/fluency/standard/integrity/
  //   sound/tone 六个维度分，也不发 questionIndex / wordDetailList ——
  //   之前我们一律发 0.0，服务端当成评测结果全 0，报告里就是「待合格」。
  //   附件结构 = { id, sort, sourceType, path }，且 studentAnswer = path。
  const useNewApi = !opts || opts.submitApi !== 'old';

  if (useNewApi) {
    const list = (answers || [])
      .filter((a) => isAnswerTypeSupported(a.answerType) || isAnswerTypeManualJudge(a.answerType))
      .map((a, idx) => {
        const categoryType = a.categoryType || 1;
        const score = typeof a.score === 'number' ? Math.round(a.score) : 100;
        const item = {
          score,
          answerType:            a.answerType || 0,
          spokenQuestionId:      a.spokenQuestionId || '',
          spokenChildQuestionId: a.spokenChildQuestionId || '',
          studentAnswer:         a.studentAnswer || '',
          questionContent:       a.questionContent || '',
          traceId:               '',
        };

        // 只有非单词题才带维度分与 questionIndex
        if (categoryType !== 1) {
          item.fluencyScore   = score;
          item.standardScore  = score;
          item.accuracyScore  = score;
          item.integrityScore = score;
          item.soundScore     = score;
          item.toneScore      = score;
          if (a.answerType !== 12 && a.answerType !== 18) item.questionIndex = idx;
          item.wordDetailList = [];
        }

        if (a.audioPath) {
          item.attachments = [{
            id:         '',
            sort:       0,
            sourceType: 2,          // 2 = 音频
            path:       a.audioPath,
          }];
          item.studentAnswer = a.audioPath;
        }
        return item;
      });

    try {
      // App 进入答题页时会先调这个钩子（只带 stuHwId），失败不阻断
      try {
        await api.mhwRequest(URLS.spokenPreSubmit, token, { stuHwId }, cookies);
      } catch (_) {}

      // submittedDuration = 报告里的「我的用时」，单位秒
      const duration = (opts && typeof opts.submittedDuration === 'number' && opts.submittedDuration >= 0)
        ? Math.round(opts.submittedDuration)
        : 0;

      const res = await api.mhwRequestRaw(URLS.spokenSubmit, token, {
        stuHwId,
        submittedDuration: duration,
        spokenAnswerList: list,
      }, cookies);

      if (isSuccess(res)) return { success: true, message: '提交成功' };

      const info = (res && res.data && (res.data.info || res.data.detail)) || '提交失败';
      return { success: false, message: info };
    } catch (err) {
      return { success: false, message: err && err.message ? err.message : '提交失败' };
    }
  }

  return submitSpokenHomeworkOld(token, cookies, hw, answers);
}

/**
 * 旧接口：历史报文（多塞 hwId/hwType/studentId/stuSubmitModel 等字段，
 * 且所有题都发 0.0 维度分）。保留仅作兼容，报告会显示待合格。
 */
async function submitSpokenHomeworkOld(token, cookies, hw, answers) {
  const hwId    = hw.hwId || '';
  const stuHwId = hw.id   || '';

  const spokenAnswerList = (answers || [])
    .filter((a) => isAnswerTypeSupported(a.answerType) || isAnswerTypeManualJudge(a.answerType))
    .map((a, idx) => ({
      spokenQuestionId:      a.spokenQuestionId      || '',
      spokenChildQuestionId: a.spokenChildQuestionId || '',
      answerType:            a.answerType            || 0,
      categoryType:          a.categoryType          || 1,
      score:                 typeof a.score === 'number' ? a.score : 100,
      accuracyScore:         0.0,
      fluencyScore:          0.0,
      integrityScore:        0.0,
      standardScore:         0.0,
      toneScore:             0.0,
      phoneScore:            0.0,
      traceId:               '',
      questionIndex:         idx,
      questionContent:       a.questionContent || '',
      studentAnswer:         a.studentAnswer || '',
      wordDetailList:        [],
      attachments: a.audioPath
        ? [{ path: a.audioPath, extensionName: 'mp3', fileType: 2, sort: 0, sourceType: 1 }]
        : [],
    }));

  const params = {
    hwId,
    stuHwId,
    hwType:          hw.type || 110,
    studentId:       hw.studentId || '',
    stuSubmitModel:  JSON.stringify({ stuHwId, submittedDuration: 0 }),
    stuMainQuesList: '[]',
    stuHwResList:    '[]',
    spokenAnswerList,
  };

  try {
    const response = await api.mhwRequestRaw(URLS.spokenSubmit, token, params, cookies);
    if (isSuccess(response)) return { success: true, message: '提交成功' };

    const msg =
      (response && response.data && response.data.info)    ||
      (response && response.data && response.data.message) ||
      (response && response.message)                        ||
      '提交失败';
    return { success: false, message: msg };
  } catch (err) {
    return { success: false, message: err && err.message ? err.message : '提交失败' };
  }
}

// ---------------------------------------------------------------------------
// Bulk (one-tap) spoken answer building
// ---------------------------------------------------------------------------

/**
 * Count the questions of a speech homework by handling class.
 * @param {object} speechDetail - getSpeechHomeworkDetail() result
 * @returns {{total:number, scored:number, judged:number, skipped:number}}
 */
function summarizeSpokenQuestions(speechDetail) {
  const out = { total: 0, scored: 0, judged: 0, skipped: 0 };
  const cats = (speechDetail && speechDetail.hwSpokenCategoryList) || [];
  for (const cat of cats) {
    for (const q of (cat.questions || [])) {
      out.total++;
      if (isAnswerTypeSupported(q.answerType))      out.scored++;
      else if (isAnswerTypeManualJudge(q.answerType)) out.judged++;
      else                                            out.skipped++;
    }
  }
  return out;
}

/**
 * 分数不做 0-100 钳制 —— 用户可能想提交任意整数（服务端会自行校验）。
 * 仅解析成整数，非法值才回退默认。
 */
function normalizeScore(v, dflt) {
  const n = typeof v === 'number' ? v : parseInt(v, 10);
  if (isNaN(n)) return dflt;
  return Math.round(n);
}

/** 保留旧名，语义同 normalizeScore（不钳制范围） */
function clampScore(v, dflt) {
  return normalizeScore(v, dflt);
}

function clampRate(v, dflt) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (isNaN(n)) return dflt;
  if (n > 1) n = n / 100;            // accept 85 or 0.85
  return Math.min(1, Math.max(0, n));
}

// ─── 示例音频 ────────────────────────────────────────────────────────────────
// 服务端返回的 audioUrl 有两种形态：绝对地址（语文词条 / UGC），
// 或相对路径（英语 question/2026/08/18/10/xxx.mp3）。
// 相对路径的 base 是 https://bj.download.cycore.cn/（不是 /erm/）。
const AUDIO_CDN_BASE = 'https://bj.download.cycore.cn/';

function absoluteAudioUrl(u) {
  if (!u) return '';
  const v = String(u).trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  return AUDIO_CDN_BASE + v.replace(/^\/+/, '');
}

/**
 * 一道题自己的示例音频：
 *   单词题  → 单词读音
 *   文章题  → 全文音频（英语有）；语文没有全文音频，退回第一句的音频
 */
function sampleAudioOf(q) {
  if (!q) return '';
  const direct = absoluteAudioUrl(q.audioUrl);
  if (direct) return direct;
  const sections = Array.isArray(q.essaySections) ? q.essaySections : [];
  for (const sec of sections) {
    const list = Array.isArray(sec.audioUrlList) ? sec.audioUrlList : [];
    if (list.length) return absoluteAudioUrl(list[0]);
  }
  return '';
}

/**
 * Build a complete answer list from ONE score + ONE accuracy rate.
 *
 *  - 朗读/跟读类 (supported)      → score = 用户输入分数，无录音附件
 *  - 判对错类 (manualJudge)        → 按正确率均匀判定「对/错」，
 *                                    对 → score 100 + studentAnswer 用标准答案，
 *                                    错 → score 0、studentAnswer 留空
 *
 * 「对」的题号在判对错题目中均匀分布，而不是全部堆在前面，
 * 这样正确率既准确又看起来自然。
 *
 * @param {object} speechDetail
 * @param {object} opts - { score, accuracyRate, audioPath, useSampleAudio }
 *   audioPath: 所有朗读/跟读题共用的录音地址（已上传的 URL）
 *   useSampleAudio: 每题使用自己的示例音频（单词读音 / 文章全文），
 *                   优先级高于 audioPath；判对错题永远不带录音。
 * @returns {{ answers: Array, stats: object }}
 */
function buildBulkSpokenAnswers(speechDetail, opts) {
  const o = opts || {};
  const score = clampScore(o.score, 100);
  const rate  = clampRate(o.accuracyRate, 1);
  const sharedAudio = o.audioPath || null;
  const useSample   = !!o.useSampleAudio;

  const entries = [];
  const cats = (speechDetail && speechDetail.hwSpokenCategoryList) || [];
  for (const cat of cats) {
    for (const q of (cat.questions || [])) {
      if (isAnswerTypeSupported(q.answerType) || isAnswerTypeManualJudge(q.answerType)) {
        entries.push({ q, categoryType: cat.categoryType });
      }
    }
  }

  // 判对错题目的下标（在 entries 中的位置）
  const judgePositions = [];
  entries.forEach((e, i) => {
    if (isAnswerTypeManualJudge(e.q.answerType)) judgePositions.push(i);
  });

  const nJudge   = judgePositions.length;
  const nCorrect = Math.round(nJudge * rate);
  const nWrong   = nJudge - nCorrect;

  // 均匀撒点：把「错题」等间距铺在判对错题目里（而不是全堆在开头）
  const wrongLocal = new Set();
  if (nWrong > 0) {
    for (let m = 0; m < nWrong; m++) {
      let idx = Math.floor(((m + 0.5) * nJudge) / nWrong);
      if (idx > nJudge - 1) idx = nJudge - 1;
      while (wrongLocal.has(idx) && idx < nJudge - 1) idx++;
      wrongLocal.add(idx);
    }
    // 兜底：极端取整下不足时从后往前补
    for (let i = nJudge - 1; wrongLocal.size < nWrong && i >= 0; i--) wrongLocal.add(i);
  }
  const correctSet = new Set();
  judgePositions.forEach((pos, k) => { if (!wrongLocal.has(k)) correctSet.add(pos); });

  const answers = entries.map((e, i) => {
    const q      = e.q;
    const manual = isAnswerTypeManualJudge(q.answerType);
    const isOk   = manual ? correctSet.has(i) : true;

    return {
      spokenQuestionId:      q.spokenQuestionId      || '',
      spokenChildQuestionId: q.spokenChildQuestionId || '',
      answerType:            q.answerType,
      categoryType:          e.categoryType,
      score:                 manual ? (isOk ? 100 : 0) : score,
      audioPath:             manual ? null
                             : (useSample ? (sampleAudioOf(q) || null) : sharedAudio),
      studentAnswer:         manual && isOk ? (q.answer || '') : '',
      questionContent:       q.kind === 'word' ? (q.wordName || '') : (q.title || ''),
    };
  });

  return {
    answers,
    stats: {
      total:   entries.length,
      scored:  entries.length - nJudge,
      judged:  nJudge,
      correct: nCorrect,
      wrong:   nJudge - nCorrect,
      score,
      rate:    nJudge > 0 ? (nCorrect / nJudge) : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  getSubjects,
  getHomeworkList,
  getAllHomeworks,
  getHomeworkDetail,
  getSpeechHomeworkDetail,
  submitHomework,
  submitNewPlatform,
  submitOldPlatform,
  submitAnswerCard,
  getClockHomeworkDetail,
  submitClockHomework,
  clockFileTypeOf,
  flattenAnswerCardQuestions,
  isNewPlatform,
  submitH5Answer,
  submitSpokenHomework,
  getHomeworkAuthority,
  formatHomeworkList,
  formatDeadline,
  formatDeadlineTime,
  toDate,
  classifyHwType,
  buildH5Url,
  SUBJECT_COLORS,
  SPOKEN_ANSWER_TYPE,
  isAnswerTypeSupported,
  isAnswerTypeManualJudge,
  answerTypeName,
  summarizeSpokenQuestions,
  buildBulkSpokenAnswers,
  absoluteAudioUrl,
  sampleAudioOf,
  normalizeScore,
  clampScore,
  clampRate,
};

