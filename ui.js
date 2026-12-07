'use strict';

const blessed = require('blessed');

let screen = null;

// ─────────────────────────────────────────────
// init / destroy
// ─────────────────────────────────────────────

function init() {
  screen = blessed.screen({
    smartCSR: true,
    fullUnicode: true,
    title: '智学网学生端',
    dockBorders: true,
  });

  screen.key(['C-c'], function () {
    screen.destroy();
    process.exit(0);
  });

  return screen;
}

function destroy() {
  if (screen) {
    screen.destroy();
    screen = null;
  }
}

// ─────────────────────────────────────────────
// helpers
// ─────────────────────────────────────────────

function clearScreen() {
  // detach all widgets
  screen.children.slice().forEach(function (c) {
    c.detach();
  });
  // Remove all keypress handlers that leaked from previous screens.
  // Re-attach only the permanent Ctrl+C exit handler.
  screen.removeAllListeners('keypress');
  screen.key(['C-c'], function () {
    screen.destroy();
    process.exit(0);
  });
}

function typeColor(type) {
  // type is an integer hwType
  const speechTypes   = [6, 17, 110];
  const punchTypes    = [13, 107];
  const essayTypes    = [114, 115];
  if (speechTypes.includes(type))  return 'yellow';
  if (punchTypes.includes(type))   return 'magenta';
  if (essayTypes.includes(type))   return 'green';
  return 'cyan';
}

function typeLabel(hwType) {
  const map = {
    6:   '🎤英语听说',
    17:  '🎤中文听说',
    110: '🎤新语音',
    13:  '📷打卡(旧)',
    107: '📷新打卡',
    105: '📝答题卡',
    100: '📝答题',
    102: '📝答题',
    114: '✍️中文作文',
    115: '✍️英文作文',
    111: '📄试卷',
    116: '📚辅导',
  };
  return map[hwType] || '📋作业';
}

function statusLabel(status) {
  // 直接显示数字状态码
  return String(status !== undefined && status !== null ? status : '?');
}

function statusColor(status) {
  const map = {
    0: 'yellow',
    1: 'green',
    2: 'cyan',
    3: 'red',
  };
  return map[status] || 'white';
}

function padEnd(str, len) {
  str = String(str || '');
  // crude visual-width padding (CJK chars count as 2)
  let w = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    w += (c > 0x2e7f) ? 2 : 1;
  }
  const pad = len - w;
  if (pad > 0) return str + ' '.repeat(pad);
  return str;
}

// ─────────────────────────────────────────────
// showLoginScreen
// ─────────────────────────────────────────────

function showLoginScreen(onLogin) {
  clearScreen();

  const box = blessed.box({
    parent: screen,
    top: 'center',
    left: 'center',
    width: 52,
    height: 16,
    border: { type: 'line' },
    style: { border: { fg: 'cyan' } },
    label: ' 智学网学生端 Terminal Client ',
  });

  blessed.text({
    parent: box,
    top: 1,
    left: 2,
    content: '用户名:',
    style: { fg: 'white' },
  });

  const usernameInput = blessed.textbox({
    parent: box,
    top: 1,
    left: 10,
    width: 36,
    height: 1,
    inputOnFocus: true,
    style: {
      fg: 'white',
      bg: 'blue',
      focus: { bg: 'blue', bold: true },
    },
  });

  blessed.text({
    parent: box,
    top: 4,
    left: 2,
    content: '密码: ',
    style: { fg: 'white' },
  });

  const passwordInput = blessed.textbox({
    parent: box,
    top: 4,
    left: 10,
    width: 36,
    height: 1,
    inputOnFocus: true,
    censor: true,
    style: {
      fg: 'white',
      bg: 'blue',
      focus: { bg: 'blue', bold: true },
    },
  });

  const loginButton = blessed.button({
    parent: box,
    top: 7,
    left: 'center',
    width: 12,
    height: 1,
    content: '  登录  ',
    align: 'center',
    style: {
      fg: 'black',
      bg: 'cyan',
      focus: { bg: 'yellow', bold: true },
      hover: { bg: 'yellow' },
    },
  });

  const statusText = blessed.text({
    parent: box,
    top: 10,
    left: 2,
    width: box.width - 4,
    height: 2,
    content: '',
    style: { fg: 'white' },
  });

  blessed.text({
    parent: box,
    top: 13,
    left: 2,
    content: 'Tab 切换  Enter 登录',
    style: { fg: 'gray' },
  });

  function showError(message) {
    statusText.style.fg = 'red';
    statusText.setContent(message);
    screen.render();
  }

  function doLogin() {
    const username = usernameInput.getValue().trim();
    const password = passwordInput.getValue();
    if (!username || !password) {
      showError('请输入用户名和密码');
      return;
    }
    statusText.style.fg = 'yellow';
    statusText.setContent('登录中...');
    screen.render();
    onLogin(username, password, showError);
  }

  // Tab cycling
  const focusOrder = [usernameInput, passwordInput, loginButton];
  let focusIdx = 0;

  function nextFocus() {
    focusIdx = (focusIdx + 1) % focusOrder.length;
    focusOrder[focusIdx].focus();
    screen.render();
  }

  screen.key(['tab'], function () {
    nextFocus();
  });

  usernameInput.key(['enter'], function () {
    nextFocus();
  });

  passwordInput.key(['enter'], function () {
    doLogin();
  });

  loginButton.key(['enter'], function () {
    doLogin();
  });

  loginButton.on('press', function () {
    doLogin();
  });

  usernameInput.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showMainMenu
// ─────────────────────────────────────────────

function showMainMenu(username, onSelect) {
  clearScreen();

  // Header
  blessed.box({
    parent: screen,
    top: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  已登录: ' + username,
    style: { fg: 'black', bg: 'cyan', bold: true },
  });

  const menuItems = [
    '📚 查看所有作业',
    '🔍 按科目筛选作业',
    '👤 个人信息',
    '⚙️  账号设置',
    '📤 文件上传测试',
    '🔄 切换用户',
    '🚪 退出',
  ];

  const list = blessed.list({
    parent: screen,
    top: 2,
    left: 'center',
    width: 40,
    height: menuItems.length + 2,
    border: { type: 'line' },
    label: ' 主菜单 ',
    keys: true,
    vi: false,
    mouse: true,
    items: menuItems,
    style: {
      border: { fg: 'cyan' },
      selected: { fg: 'black', bg: 'cyan', bold: true },
      item: { fg: 'white' },
    },
  });

  // Bottom help bar
  blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  ↑↓ 移动  Enter 选择  Ctrl+C 退出',
    style: { fg: 'black', bg: 'blue' },
  });

  list.on('select', function (item, index) {
    onSelect(index, menuItems[index]);
  });

  list.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showHomeworkList
// ─────────────────────────────────────────────

function showHomeworkList(homeworks, paginationInfo, onSelect, onNextPage, onPrevPage, onFilter, onStatusFilter, onBack) {
  clearScreen();

  const pg    = paginationInfo || {};
  const page  = pg.page       || 1;
  const total = pg.totalPages || 1;
  const count = pg.total      || (homeworks ? homeworks.length : 0);

  const title = '作业列表  第' + page + '/' + total + '页  共' + count + '条';

  const outerBox = blessed.box({
    parent: screen,
    top: 0,
    left: 0,
    width: '100%',
    height: '100%-2',
    border: { type: 'line' },
    label: ' ' + title + ' ',
    style: { border: { fg: 'cyan' } },
  });

  if (!homeworks || homeworks.length === 0) {
    blessed.text({
      parent: outerBox,
      top: 'center',
      left: 'center',
      content: '暂无作业',
      style: { fg: 'gray' },
    });

    // ESC 仍可返回
    screen.key(['escape'], function escBack() {
      screen.unkey(['escape'], escBack);
      if (onBack) onBack();
    });
  } else {
    // Header row
    const header = '  ' +
      padEnd('序号', 4) + ' | ' +
      padEnd('科目', 8) + ' | ' +
      padEnd('标题', 22) + ' | ' +
      padEnd('类型', 8) + ' | ' +
      padEnd('状态', 6) + ' | ' +
      '截止日期';

    blessed.text({
      parent: outerBox,
      top: 0,
      left: 1,
      content: header,
      style: { fg: 'cyan', bold: true },
    });

    const listItems = homeworks.map(function (hw, i) {
      const dl = hw.deadline ? new Date(hw.deadline).toLocaleDateString('zh-CN') : '';
      return (
        padEnd(i + 1, 4) + ' | ' +
        padEnd(hw.subject || '', 8) + ' | ' +
        padEnd(hw.title || '', 22) + ' | ' +
        padEnd(typeLabel(hw.type), 8) + ' | ' +
        padEnd(statusLabel(hw.status), 6) + ' | ' +
        dl
      );
    });

    const list = blessed.list({
      parent: outerBox,
      top: 2,
      left: 0,
      width: '100%-2',
      height: '100%-3',
      keys: true,
      vi: false,
      mouse: true,
      items: listItems,
      style: {
        selected: { fg: 'black', bg: 'cyan' },
        item: { fg: 'white' },
      },
    });

    list.on('select', function (item, index) {
      if (onSelect) onSelect(homeworks[index]);
    });

    // 翻页：左右方向键 / [ ]
    list.key(['right', ']'], function () {
      if (page < total && onNextPage) onNextPage();
    });

    list.key(['left', '['], function () {
      if (page > 1 && onPrevPage) onPrevPage();
    });

    // 状态切换：0=待完成 1=已提交 -1=全部
    list.key(['tab'], function () {
      if (onStatusFilter) onStatusFilter(-1);
    });

    list.key(['0'], function () {
      if (onStatusFilter) onStatusFilter(0);
    });

    list.key(['1'], function () {
      if (onStatusFilter) onStatusFilter(1);
    });

    list.key(['f'], function () {
      if (onFilter) onFilter();
    });

    list.key(['escape', 'backspace'], function () {
      if (onBack) onBack();
    });

    list.focus();
  }

  // 底部双行帮助栏
  blessed.box({
    parent: screen,
    bottom: 1,
    left: 0,
    width: '100%',
    height: 1,
    content: '  ← 上一页   → 下一页   0 待完成   1 已提交   Tab 全部   f 筛选科目',
    style: { fg: 'black', bg: 'blue' },
  });

  blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  ↑↓ 移动   Enter 查看详情   ESC/Backspace 返回主菜单',
    style: { fg: 'black', bg: 'blue' },
  });

  screen.render();
}

// ─────────────────────────────────────────────
// showSubjectFilter
// ─────────────────────────────────────────────

function showSubjectFilter(subjects, onSelect, onBack) {
  clearScreen();

  const allItem = { id: null, name: '全部' };
  const items = [allItem].concat(subjects || []);
  const labels = items.map(function (s) { return s.name || s.subjectName || ''; });

  const list = blessed.list({
    parent: screen,
    top: 'center',
    left: 'center',
    width: 32,
    height: Math.min(labels.length + 4, 20),
    border: { type: 'line' },
    label: ' 选择科目 ',
    keys: true,
    vi: false,
    mouse: true,
    items: labels,
    style: {
      border: { fg: 'cyan' },
      selected: { fg: 'black', bg: 'cyan', bold: true },
      item: { fg: 'white' },
    },
  });

  list.on('select', function (item, index) {
    const s = items[index];
    onSelect(s.id || null, s.name || s.subjectName || '全部');
  });

  list.key(['escape'], function () {
    onBack();
  });

  list.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showAccountSelect
// ─────────────────────────────────────────────

function showAccountSelect(accounts, currentUsername, onSelect, onAddNew, onBack) {
  clearScreen();

  const accountItems = (accounts || []).map(function (a) {
    const name = (a.userInfo && a.userInfo.name) || '';
    const label = (a.username === currentUsername ? '★ ' : '  ') +
      a.username + (name ? ' (' + name + ')' : '');
    return { username: a.username, label };
  });
  const labels = accountItems.map(function (i) { return i.label; }).concat(['＋ 新增账户']);

  const listWidget = blessed.list({
    parent: screen,
    top: 'center',
    left: 'center',
    width: 48,
    height: Math.min(labels.length + 4, 20),
    border: { type: 'line' },
    label: ' 选择账户 ',
    keys: true,
    vi: false,
    mouse: true,
    items: labels,
    style: {
      border: { fg: 'cyan' },
      selected: { fg: 'black', bg: 'cyan', bold: true },
      item: { fg: 'white' },
    },
  });

  listWidget.on('select', function (item, index) {
    if (index < accountItems.length) {
      onSelect(accountItems[index].username);
    } else {
      onAddNew();
    }
  });

  listWidget.key(['escape'], function () {
    onBack();
  });

  listWidget.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showHomeworkDetail
// ─────────────────────────────────────────────

function showHomeworkDetail(homework, actions, onAction, onBack) {
  clearScreen();

  const outerBox = blessed.box({
    parent: screen,
    top: 0,
    left: 0,
    width: '100%',
    height: '100%-3',
    border: { type: 'line' },
    label: ' ' + (homework.title || '作业详情') + ' ',
    scrollable: true,
    alwaysScroll: true,
    keys: true,
    vi: false,
    style: { border: { fg: 'cyan' } },
  });

  const lines = [];
  lines.push('{bold}{cyan-fg}科目:{/cyan-fg}{/bold}  ' + (homework.subjectName || homework.subject || ''));
  lines.push('{bold}{cyan-fg}类型:{/cyan-fg}{/bold}  ' + typeLabel(homework.type));
  lines.push('{bold}{cyan-fg}状态:{/cyan-fg}{/bold}  ' + '{' + statusColor(homework.status) + '-fg}' + statusLabel(homework.status) + '{/' + statusColor(homework.status) + '-fg}');
  lines.push('{bold}{cyan-fg}截止:{/cyan-fg}{/bold}  ' + (homework.deadline || homework.endTime || ''));
  lines.push('{bold}{cyan-fg}教师:{/cyan-fg}{/bold}  ' + (homework.teacherName || homework.teacher || ''));
  lines.push('');
  lines.push('{bold}{cyan-fg}描述:{/cyan-fg}{/bold}');
  const desc = homework.description || homework.content || homework.desc || '暂无描述';
  desc.split('\n').forEach(function (l) { lines.push('  ' + l); });

  if (homework.topics && homework.topics.length > 0) {
    lines.push('');
    lines.push('{bold}{cyan-fg}题目列表:{/cyan-fg}{/bold}');
    homework.topics.forEach(function (t, i) {
      lines.push('  ' + (i + 1) + '. ' + (t.title || t.content || JSON.stringify(t)));
    });
  }

  blessed.box({
    parent: outerBox,
    top: 0,
    left: 1,
    width: '100%-4',
    height: lines.length + 1,
    content: lines.join('\n'),
    tags: true,
    style: { fg: 'white' },
  });

  // Action bar
  const actionBar = blessed.box({
    parent: screen,
    bottom: 1,
    left: 0,
    width: '100%',
    height: 1,
    content: '',
    style: { fg: 'black', bg: 'blue' },
  });

  const helpBar = blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  Tab 切换操作  Enter 执行  ESC 返回',
    style: { fg: 'black', bg: 'blue' },
  });

  let actionIdx = 0;
  const acts = actions && actions.length > 0 ? actions : ['返回'];

  function renderActionBar() {
    const parts = acts.map(function (a, i) {
      if (i === actionIdx) return ' [{bold}' + a + '{/bold}] ';
      return '  ' + a + '  ';
    });
    actionBar.setContent('{center}' + parts.join('|') + '{/center}');
    screen.render();
  }

function tabHandler() {
  actionIdx = (actionIdx + 1) % acts.length;
  renderActionBar();
}
function enterHandler() {
  cleanup();
  onAction(acts[actionIdx]);
}
function escHandler() {
  cleanup();
  onBack();
}
function cleanup() {
  screen.unkey(['tab'], tabHandler);
  screen.unkey(['enter'], enterHandler);
  screen.unkey(['escape'], escHandler);
}
screen.key(['tab'], tabHandler);
screen.key(['enter'], enterHandler);
screen.key(['escape'], escHandler);

  outerBox.focus();
  renderActionBar();
  screen.render();
}

// ─────────────────────────────────────────────
// showRawText  —— 暂停 blessed，裸终端输出可选中复制
// ─────────────────────────────────────────────

/**
 * 暂停 blessed TUI，将内容直接输出到终端（可用鼠标选中复制），
 * 等用户按 Enter 后调用 onClose 恢复界面。
 */
function showRawText(title, content, onClose) {
  // 1. 暂停 blessed（释放终端控制权）
  screen.program.showCursor();
  screen.program.normalBuffer();
  screen.program.disableMouse();

  // 2. 清屏并输出裸文本
  process.stdout.write('\x1b[2J\x1b[H'); // clear
  const sep = '─'.repeat(60);
  process.stdout.write('\n' + sep + '\n');
  if (title) process.stdout.write('  ' + title + '\n' + sep + '\n');
  process.stdout.write('\n' + (content || '') + '\n\n');
  process.stdout.write(sep + '\n');
  process.stdout.write('  按 Enter 返回...\n');

  // 3. 等待 Enter
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.once('line', function () {
    rl.close();
    // 4. 恢复 blessed
    screen.program.alternateBuffer();
    screen.program.enableMouse();
    screen.program.hideCursor();
    screen.render();
    if (onClose) onClose();
  });
}

// ─────────────────────────────────────────────
// showTextPopup
// ─────────────────────────────────────────────

function showTextPopup(title, content, onClose) {
  clearScreen();

  const box = blessed.box({
    parent: screen,
    top: 1,
    left: 2,
    width: '100%-4',
    height: '100%-4',
    border: { type: 'line' },
    label: ' ' + (title || '') + ' ',
    scrollable: true,
    alwaysScroll: true,
    keys: true,
    vi: true,
    mouse: true,
    content: content || '',
    style: {
      border: { fg: 'cyan' },
      fg: 'white',
    },
  });

  blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  ↑↓ 滚动  Enter/ESC 关闭',
    style: { fg: 'black', bg: 'blue' },
  });

  function close() {
    if (onClose) onClose();
  }

  box.key(['escape', 'enter'], close);
  box.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showInputPopup
// ─────────────────────────────────────────────

function showInputPopup(title, prompt, onConfirm, onCancel) {
  clearScreen();

  const box = blessed.box({
    parent: screen,
    top: 'center',
    left: 'center',
    width: 50,
    height: 8,
    border: { type: 'line' },
    label: ' ' + (title || '输入') + ' ',
    style: { border: { fg: 'cyan' } },
  });

  blessed.text({
    parent: box,
    top: 1,
    left: 2,
    content: prompt || '',
    style: { fg: 'white' },
  });

  const input = blessed.textbox({
    parent: box,
    top: 3,
    left: 2,
    width: '100%-6',
    height: 1,
    inputOnFocus: true,
    style: {
      fg: 'white',
      bg: 'blue',
      focus: { bg: 'blue', bold: true },
    },
  });

  blessed.text({
    parent: box,
    top: 5,
    left: 2,
    content: 'Enter 确认  ESC 取消',
    style: { fg: 'gray' },
  });

  input.key(['enter'], function () {
    const val = input.getValue();
    if (onConfirm) onConfirm(val);
  });

  input.key(['escape'], function () {
    if (onCancel) onCancel();
  });

  input.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showLoading
// ─────────────────────────────────────────────

function showLoading(message) {
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let frameIdx = 0;

  const overlay = blessed.box({
    parent: screen,
    top: 'center',
    left: 'center',
    width: Math.max((message || '').length + 8, 24),
    height: 3,
    border: { type: 'line' },
    content: frames[0] + '  ' + (message || '加载中...'),
    align: 'center',
    valign: 'middle',
    style: {
      fg: 'cyan',
      bg: 'black',
      border: { fg: 'cyan' },
      transparent: false,
    },
  });

  screen.render();

  const timer = setInterval(function () {
    frameIdx = (frameIdx + 1) % frames.length;
    overlay.setContent(frames[frameIdx] + '  ' + (message || '加载中...'));
    screen.render();
  }, 80);

  return {
    hide: function () {
      clearInterval(timer);
      overlay.detach();
      screen.render();
    },
  };
}

// ─────────────────────────────────────────────
// showNotification
// ─────────────────────────────────────────────

function showNotification(message, type) {
  const colorMap = {
    success: 'green',
    error:   'red',
    info:    'cyan',
  };
  const fg = colorMap[type] || 'cyan';

  const notif = blessed.box({
    parent: screen,
    bottom: 1,
    right: 1,
    width: Math.min(Math.max((message || '').length + 4, 20), 60),
    height: 3,
    border: { type: 'line' },
    content: ' ' + (message || ''),
    align: 'center',
    valign: 'middle',
    style: {
      fg: fg,
      bg: 'black',
      border: { fg: fg },
    },
  });

  screen.render();

  setTimeout(function () {
    notif.detach();
    screen.render();
  }, 3000);
}

// ─────────────────────────────────────────────
// showPersonalInfo
// ─────────────────────────────────────────────

function showPersonalInfo(userInfo, onBack) {
  clearScreen();

  const box = blessed.box({
    parent: screen,
    top: 2,
    left: 'center',
    width: 50,
    height: 20,
    border: { type: 'line' },
    label: ' 个人信息 ',
    style: { border: { fg: 'cyan' } },
  });

  const info = userInfo || {};
  const fields = [
    ['用户名',   info.username   || info.loginName  || ''],
    ['姓名',     info.realName   || info.name        || ''],
    ['学校',     info.schoolName || info.school      || ''],
    ['班级',     info.className  || info.clazz       || ''],
    ['学号',     info.studentNo  || info.studentId   || ''],
    ['邮箱',     info.email      || ''],
    ['手机',     info.mobile     || info.phone       || ''],
  ];

  fields.forEach(function (f, i) {
    blessed.text({
      parent: box,
      top: i * 2 + 1,
      left: 2,
      content: padEnd(f[0], 6) + ':  ' + (f[1] || '-'),
      style: { fg: 'white' },
    });
  });

  blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  ESC 返回',
    style: { fg: 'black', bg: 'blue' },
  });

  function escHandler() {
    screen.unkey(['escape'], escHandler);
    if (onBack) onBack();
  }
  screen.key(['escape'], escHandler);

  box.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showSettings
// ─────────────────────────────────────────────

function showSettings(config, onSave, onBack) {
  clearScreen();

  const cfg = config || {};

  const box = blessed.box({
    parent: screen,
    top: 'center',
    left: 'center',
    width: 52,
    height: 16,
    border: { type: 'line' },
    label: ' 账号设置 ',
    style: { border: { fg: 'cyan' } },
  });

  // Current username display
  blessed.text({
    parent: box,
    top: 1,
    left: 2,
    content: '当前用户名: ' + (cfg.username || ''),
    style: { fg: 'gray' },
  });

  // New username
  blessed.text({
    parent: box,
    top: 3,
    left: 2,
    content: '新用户名:',
    style: { fg: 'white' },
  });

  const newUsernameInput = blessed.textbox({
    parent: box,
    top: 3,
    left: 12,
    width: 34,
    height: 1,
    inputOnFocus: true,
    style: {
      fg: 'white',
      bg: 'blue',
      focus: { bg: 'blue', bold: true },
    },
  });

  // New password
  blessed.text({
    parent: box,
    top: 6,
    left: 2,
    content: '新密码: ',
    style: { fg: 'white' },
  });

  const newPasswordInput = blessed.textbox({
    parent: box,
    top: 6,
    left: 12,
    width: 34,
    height: 1,
    inputOnFocus: true,
    censor: true,
    style: {
      fg: 'white',
      bg: 'blue',
      focus: { bg: 'blue', bold: true },
    },
  });

  const saveButton = blessed.button({
    parent: box,
    top: 9,
    left: 'center',
    width: 12,
    height: 1,
    content: '  保存  ',
    align: 'center',
    style: {
      fg: 'black',
      bg: 'cyan',
      focus: { bg: 'yellow', bold: true },
    },
  });

  const statusText = blessed.text({
    parent: box,
    top: 11,
    left: 2,
    content: '',
    style: { fg: 'white' },
  });

  blessed.text({
    parent: box,
    top: 13,
    left: 2,
    content: 'Tab 切换  Enter 保存  ESC 返回',
    style: { fg: 'gray' },
  });

  function doSave() {
    const username = newUsernameInput.getValue().trim();
    const password = newPasswordInput.getValue();
    statusText.style.fg = 'yellow';
    statusText.setContent('保存中...');
    screen.render();
    screen.unkey(['escape'], escHandler);
    screen.unkey(['tab'], tabHandler);
    if (onSave) onSave({ username, password });
  }

  const focusOrder = [newUsernameInput, newPasswordInput, saveButton];
  let focusIdx = 0;

  function nextFocus() {
    focusIdx = (focusIdx + 1) % focusOrder.length;
    focusOrder[focusIdx].focus();
    screen.render();
  }

  function tabHandler() {
    nextFocus();
  }
  screen.key(['tab'], tabHandler);

  newUsernameInput.key(['enter'], function () { nextFocus(); });
  newPasswordInput.key(['enter'], function () { doSave(); });
  saveButton.key(['enter'], function () { doSave(); });
  saveButton.on('press', function () { doSave(); });

  function escHandler() {
    screen.unkey(['escape'], escHandler);
    screen.unkey(['tab'], tabHandler);
    if (onBack) onBack();
  }
  screen.key(['escape'], escHandler);

  newUsernameInput.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showSpeechHomework
// ─────────────────────────────────────────────

/**
 * 语音作业 TUI 流程，分两个阶段：
 *
 *   阶段1 — 详情页：显示作业标题、各分类题目数量及支持情况，
 *            用户按 Enter 进入答题，ESC 返回。
 *
 *   阶段2 — 逐题作答：仅针对 supported=true 的题目，
 *            依次输入分数（默认100）和录音路径（可空），
 *            完成后回调 onSubmit(answers)。
 *
 * @param {object}   speechDetail  - getSpeechHomeworkDetail 返回值
 * @param {function} onSubmit(answers)
 * @param {function} onCancel
 */
function showSpeechHomework(speechDetail, onSubmit, onCancel) {
  if (!speechDetail) { if (onCancel) onCancel(); return; }

  // ── 阶段1：详情页 ──────────────────────────────────────────

  function showDetailPage() {
    clearScreen();

    blessed.box({
      parent: screen, top: 0, left: 0, width: '100%', height: 1,
      content: '  语音作业详情',
      style: { fg: 'black', bg: 'cyan', bold: true },
    });

    const cats = speechDetail.hwSpokenCategoryList || [];

  // 统计
  let totalSupported = 0, totalManualJudge = 0, totalSkipped = 0;
  for (const cat of cats) {
    for (const q of (cat.questions || [])) {
      if (q.supported)         totalSupported++;
      else if (q.manualJudge)  totalManualJudge++;
      else                     totalSkipped++;
    }
  }

    const lines = [];
    lines.push('{bold}标题:{/bold}  ' + (speechDetail.title || ''));
    lines.push('{bold}语言:{/bold}  ' + (speechDetail.isEnglish ? '英语' : '中文'));
    lines.push('{bold}状态:{/bold}  ' + (speechDetail.isExpired ? '{red-fg}已过期{/red-fg}' : '{green-fg}进行中{/green-fg}'));
    lines.push('');
    lines.push('{bold}{cyan-fg}题目分类:{/cyan-fg}{/bold}');

    for (const cat of cats) {
      lines.push('');
      lines.push('  【' + cat.categoryTypeName + '】  共 ' + (cat.questions || []).length + ' 题');

      // 按 answerType 汇总
      const byType = new Map();
        for (const q of (cat.questions || [])) {
          const key = q.answerType + '|' + q.answerTypeName;
          if (!byType.has(key)) byType.set(key, { name: q.answerTypeName, count: 0, supported: q.supported, manualJudge: q.manualJudge });
          byType.get(key).count++;
        }
        for (const [, v] of byType) {
          const tag = v.supported
            ? '{green-fg}[就序提交]{/green-fg}'
            : v.manualJudge
              ? '{yellow-fg}[手动判对错]{/yellow-fg}'
              : '{red-fg}[不支持]{/red-fg}';
          lines.push('    ' + v.name + ' × ' + v.count + '  ' + tag);
        }
    }

  lines.push('');
  lines.push('{bold}就序提交题目:{/bold}  ' + totalSupported + ' 题');
  if (totalManualJudge > 0) {
    lines.push('{yellow-fg}手动判对错题目 ' + totalManualJudge + ' 题（选词/拼写/填空类，由你判断对错）{/yellow-fg}');
  }
  if (totalSkipped > 0) {
    lines.push('{red-fg}不支持题目 ' + totalSkipped + ' 题（尚不支持，需在 APP 内完成）{/red-fg}');
  }
  if (totalSupported === 0 && totalManualJudge === 0) {
    lines.push('{red-fg}本作业无可操作题目，请在 APP 内完成。{/red-fg}');
  }

    const box = blessed.box({
      parent: screen, top: 2, left: 1,
      width: '100%-2', height: '100%-5',
      border: { type: 'line' },
      label: ' ' + (speechDetail.title || '语音作业') + ' ',
      scrollable: true, alwaysScroll: true,
      keys: true, vi: false, mouse: true,
      content: lines.join('\n'),
      tags: true,
      style: { border: { fg: 'cyan' }, fg: 'white' },
    });

    blessed.box({
      parent: screen, bottom: 1, left: 0, width: '100%', height: 1,
      content: totalSupported > 0
        ? '  Enter 开始答题   ESC 返回'
        : '  ESC 返回',
      style: { fg: 'black', bg: 'blue' },
    });
    blessed.box({
      parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
      content: '  ↑↓ 滚动',
      style: { fg: 'black', bg: 'blue' },
    });

    function enterHandler() {
      screen.unkey(['enter'], enterHandler);
      screen.unkey(['escape'], escHandler);
      startAnswering();
    }
    function escHandler() {
      screen.unkey(['escape'], escHandler);
      screen.unkey(['enter'], enterHandler);
      if (onCancel) onCancel();
    }
    if (totalSupported > 0) {
      screen.key(['enter'], enterHandler);
    }
    screen.key(['escape'], escHandler);

    box.focus();
    screen.render();
  }

  // ── 阶段2：逐题作答 ───────────────────────────────────────

  function startAnswering() {
    const cats = speechDetail.hwSpokenCategoryList || [];
    const allQuestions = [];
    for (const cat of cats) {
      for (const q of (cat.questions || [])) {
        if (q.supported || q.manualJudge) {
          allQuestions.push(Object.assign({}, q, { categoryType: cat.categoryType }));
        }
      }
    }

    if (allQuestions.length === 0) {
      if (onSubmit) onSubmit([]);
      return;
    }

    const n = allQuestions.length;
    // 每题状态：分数 / 录音路径 / 对错选择
    const savedScores     = allQuestions.map(function () { return 100; });
    const savedAudioPaths = allQuestions.map(function () { return null; });
    const savedChoices    = allQuestions.map(function () { return 0; }); // 0=对 1=错

    let qIdx  = 0;
    let phase = 'score'; // 'score' | 'audio'

    // ── 导航 ──────────────────────────────────────────────────

    function prevQuestion() {
      if (qIdx > 0) { qIdx--; phase = 'score'; renderQuestion(); }
    }

    function nextQuestion() {
      if (qIdx < allQuestions.length - 1) {
        qIdx++; phase = 'score'; renderQuestion();
      } else {
        showConfirmSubmit();
      }
    }

    function renderQuestion() {
      const q = allQuestions[qIdx];
      if (q.manualJudge)         { showChoicePage(q); }
      else if (phase === 'audio') { showAudioPage(q); }
      else                        { showScorePage(q); }
    }

    // ── A. 分数页（supported 题） ──────────────────────────────

    function showScorePage(q) {
      clearScreen();

      blessed.box({
        parent: screen, top: 0, left: 0, width: '100%', height: 1,
        content: '  ' + speechDetail.title + ' (' + (qIdx + 1) + '/' + n + ')',
        style: { fg: 'black', bg: 'cyan', bold: true },
      });

      const qLabel = buildQuestionLabel(q);
      const infoH  = qLabel.split('\n').length + 2;
      blessed.box({
        parent: screen, top: 2, left: 2,
        width: '100%-4', height: infoH,
        border: { type: 'line' },
        content: qLabel,
        tags: true,
        style: { border: { fg: 'cyan' }, fg: 'white' },
      });

      const promptTop = 2 + infoH + 1;
      blessed.text({
        parent: screen, top: promptTop, left: 2,
        content: '输入分数 (0-100，留空=100):',
        style: { fg: 'white' },
      });

      const scoreInput = blessed.textbox({
        parent: screen, top: promptTop + 1, left: 2,
        width: 18, height: 1,
        inputOnFocus: true,
        style: { fg: 'white', bg: 'blue', focus: { bg: 'blue', bold: true } },
      });

      blessed.box({
        parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
        content: '  ← 上一题   → 下一题   Enter 下一步',
        style: { fg: 'black', bg: 'blue' },
      });

      function readScore() {
        const raw    = scoreInput.getValue().trim();
        const parsed = parseInt(raw, 10);
        savedScores[qIdx] = (!isNaN(parsed) && parsed >= 0 && parsed <= 100) ? parsed : 100;
      }

      function leftHandler() {
        screen.unkey(['left'], leftHandler);
        readScore();
        prevQuestion();
      }
      function rightHandler() {
        screen.unkey(['right'], rightHandler);
        readScore();
        nextQuestion();
      }
      function enterHandler() {
        screen.unkey(['enter'], enterHandler);
        readScore();
        phase = 'audio';
        renderQuestion();
      }

      screen.key(['left'],  leftHandler);
      screen.key(['right'], rightHandler);
      screen.key(['enter'], enterHandler);

      scoreInput.setValue(String(savedScores[qIdx]));
      scoreInput.focus();
      screen.render();
    }

    // ── B. 录音路径页（supported 题，Enter 后） ─────────────────

    function showAudioPage(q) {
      clearScreen();

      blessed.box({
        parent: screen, top: 0, left: 0, width: '100%', height: 1,
        content: '  ' + speechDetail.title + ' (' + (qIdx + 1) + '/' + n + ')',
        style: { fg: 'black', bg: 'cyan', bold: true },
      });

      const qLabel = buildQuestionLabel(q) + '\n{bold}分数:{/bold} ' + savedScores[qIdx];
      const infoH  = qLabel.split('\n').length + 2;
      blessed.box({
        parent: screen, top: 2, left: 2,
        width: '100%-4', height: infoH,
        border: { type: 'line' },
        content: qLabel,
        tags: true,
        style: { border: { fg: 'cyan' }, fg: 'white' },
      });

      const promptTop = 2 + infoH + 1;
      blessed.text({
        parent: screen, top: promptTop, left: 2,
        content: '录音文件路径 (留空=不上传):',
        style: { fg: 'white' },
      });

      const pathInput = blessed.textbox({
        parent: screen, top: promptTop + 1, left: 2,
        width: '100%-6', height: 1,
        inputOnFocus: true,
        style: { fg: 'white', bg: 'blue', focus: { bg: 'blue', bold: true } },
      });

      blessed.box({
        parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
        content: '  ← 返回分数页   → 下一题   Enter 下一题   ESC 跳过',
        style: { fg: 'black', bg: 'blue' },
      });

      function savePath() {
        savedAudioPaths[qIdx] = pathInput.getValue().trim() || null;
      }

      function leftHandler() {
        screen.unkey(['left'], leftHandler);
        phase = 'score';
        renderQuestion();
      }
      function escHandler() {
        screen.unkey(['escape'], escHandler);
        phase = 'score';
        renderQuestion();
      }
      function rightHandler() {
        screen.unkey(['right'], rightHandler);
        savePath();
        nextQuestion();
      }
      function enterHandler() {
        screen.unkey(['enter'], enterHandler);
        savePath();
        nextQuestion();
      }

      screen.key(['left'],   leftHandler);
      screen.key(['escape'], escHandler);
      screen.key(['right'],  rightHandler);
      screen.key(['enter'],  enterHandler);

      pathInput.setValue(savedAudioPaths[qIdx] || '');
      pathInput.focus();
      screen.render();
    }

    // ── C. 对错选择页（manualJudge 题） ──────────────────────────

    function showChoicePage(q) {
      clearScreen();

      blessed.box({
        parent: screen, top: 0, left: 0, width: '100%', height: 1,
        content: '  ' + speechDetail.title + ' (' + (qIdx + 1) + '/' + n + ')',
        style: { fg: 'black', bg: 'cyan', bold: true },
      });

      const qLabel = buildQuestionLabel(q);
      const optLines = (q.options || []).map(function (o, i) {
        return '  ' + String.fromCharCode(65 + i) + '. ' + (o.content || '');
      });
      const fullLabel = optLines.length
        ? qLabel + '\n\n选项:\n' + optLines.join('\n')
        : qLabel;
      const infoH = fullLabel.split('\n').length + 2;

      blessed.box({
        parent: screen, top: 2, left: 2,
        width: '100%-4', height: infoH,
        border: { type: 'line' },
        content: fullLabel,
        tags: true,
        style: { border: { fg: 'magenta' }, fg: 'white' },
      });

      let choiceIdx = savedChoices[qIdx]; // 0=对 1=错
      const choices = ['对', '错'];
      const choiceTop = 2 + infoH + 1;

      const choiceBar = blessed.box({
        parent: screen, top: choiceTop, left: 2,
        width: 24, height: 1,
        content: '',
        tags: true,
        style: { fg: 'white' },
      });

      function renderChoiceBar() {
        const parts = choices.map(function (c, i) {
          return i === choiceIdx
            ? ' {black-fg}{cyan-bg}{bold}[ ' + c + ' ]{/bold}{/cyan-bg}{/black-fg} '
            : '   ' + c + '   ';
        });
        choiceBar.setContent(parts.join('  '));
        screen.render();
      }

      blessed.box({
        parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
        content: '  ← 上一题   → 下一题   Tab 切换对/错   Enter 确认下一题',
        style: { fg: 'black', bg: 'blue' },
      });

      function tabHandler() {
        // Tab: 切换选项，不 unkey，仅重渲染
        choiceIdx = choiceIdx === 0 ? 1 : 0;
        renderChoiceBar();
      }
      function leftHandler() {
        screen.unkey(['left'],  leftHandler);
        screen.unkey(['tab'],   tabHandler);
        savedChoices[qIdx] = choiceIdx;
        prevQuestion();
      }
      function rightHandler() {
        screen.unkey(['right'], rightHandler);
        screen.unkey(['tab'],   tabHandler);
        savedChoices[qIdx] = choiceIdx;
        nextQuestion();
      }
      function enterHandler() {
        screen.unkey(['enter'], enterHandler);
        screen.unkey(['tab'],   tabHandler);
        savedChoices[qIdx] = choiceIdx;
        nextQuestion();
      }

      screen.key(['tab'],   tabHandler);
      screen.key(['left'],  leftHandler);
      screen.key(['right'], rightHandler);
      screen.key(['enter'], enterHandler);

      renderChoiceBar();
    }


    // ── 提交确认页 ─────────────────────────────────────────────

    function showConfirmSubmit() {
      clearScreen();

      blessed.box({
        parent: screen,
        top: 'center',
        left: 'center',
        width: 36,
        height: 1,
        content: '{center}全部 ' + n + ' 题已填写，确认提交？{/center}',
        tags: true,
        style: { fg: 'white' },
      });

      const confirmList = blessed.list({
        parent: screen,
        top: 'center',
        left: 'center',
        width: 36,
        height: 6,
        border: { type: 'line' },
        label: ' 确认提交 ',
        keys: true,
        vi: false,
        mouse: true,
        items: [
          '  ✓ 确认提交  ',
          '  ✗ 返回修改  ',
        ],
        style: {
          border: { fg: 'cyan' },
          selected: { fg: 'black', bg: 'cyan', bold: true },
          item: { fg: 'white' },
        },
      });

      function escHandler() {
        screen.unkey(['escape'], escHandler);
        renderQuestion();
      }

      confirmList.on('select', function (item, index) {
        if (index === 0) {
          submitAll();
        } else {
          renderQuestion();
        }
      });

      screen.key(['escape'], escHandler);
      confirmList.select(0);
      confirmList.focus();
      screen.render();
    }

    // ── 提交 ───────────────────────────────────────────────────

    function submitAll() {
      const answers = allQuestions.map(function (q, i) {
        return {
          spokenQuestionId:      q.spokenQuestionId,
          spokenChildQuestionId: q.spokenChildQuestionId,
          answerType:            q.answerType,
          categoryType:          q.categoryType,
          score:         q.manualJudge ? (savedChoices[i] === 0 ? 100 : 0) : savedScores[i],
          audioPath:     q.manualJudge ? null : savedAudioPaths[i],
        studentAnswer: q.manualJudge && savedChoices[i] === 0 ? (q.answer || '') : '',
          questionContent: q.kind === 'word' ? q.wordName : (q.title || ''),
        };
      });
      if (onSubmit) onSubmit(answers);
    }

    renderQuestion();
  }

  // ── 工具：构建题目显示标签 ────────────────────────────────

  function buildQuestionLabel(q) {
    if (q.kind === 'word') {
      const meanings = (q.wordInterpretList || [])
        .map(function (m) { return (m.partOfSpeech ? m.partOfSpeech + '. ' : '') + (m.interpret || ''); })
        .join('  ');
      return [
        '{bold}' + q.wordName + '{/bold}  ' + (q.pronunciation || ''),
        meanings ? meanings : null,
        '题型: ' + q.answerTypeName,
      ].filter(Boolean).join('\n');
    } else {
      return [
        '{bold}' + (q.title || '(无标题)') + '{/bold}',
        '题型: ' + q.answerTypeName,
      ].join('\n');
    }
  }

  showDetailPage();
}


// ─────────────────────────────────────────────
// showFileUploadTest
// ─────────────────────────────────────────────

function showFileUploadTest(token, cookies, onBack) {
  clearScreen();

  blessed.box({
    parent: screen, top: 0, left: 0, width: '100%', height: 1,
    content: '  文件上传测试 (OSS)',
    style: { fg: 'black', bg: 'cyan', bold: true },
  });

  blessed.box({
    parent: screen, top: 2, left: 2, width: '100%-4', height: 3,
    content: '请输入本地文件的绝对路径，按 Enter 开始上传。\n上传成功后将显示公开访问 URL。',
    tags: true, style: { fg: 'yellow' },
  });

  const inputBox = blessed.textbox({
    parent: screen, top: 6, left: 2, width: '100%-4', height: 3,
    border: { type: 'line' }, label: ' 文件路径 ', inputOnFocus: true,
    style: { border: { fg: 'green' }, fg: 'white', bg: 'black', focus: { bg: 'black', bold: true } },
  });

  const resultBox = blessed.box({
    parent: screen, top: 10, left: 2, width: '100%-4', height: 10,
    border: { type: 'line' }, label: ' 上传结果 ',
    scrollable: true, alwaysScroll: true, keys: true, vi: false, mouse: true,
    content: '等待输入...', tags: true,
    style: { border: { fg: 'cyan' }, fg: 'white' },
  });

  blessed.box({
    parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
    content: '  Enter 上传   ESC 返回',
    style: { fg: 'black', bg: 'blue' },
  });

  function escHandler() {
    screen.unkey(['escape'], escHandler);
    screen.unkey(['enter'], enterHandler);
    if (onBack) onBack();
  }

  function enterHandler() {
    const filePath = inputBox.getValue().trim();
    if (!filePath) {
      resultBox.setContent('{red-fg}错误: 请输入文件路径{/red-fg}');
      screen.render();
      return;
    }

    const fs = require('fs');
    if (!fs.existsSync(filePath)) {
      resultBox.setContent('{red-fg}错误: 文件不存在\n' + filePath + '{/red-fg}');
      screen.render();
      return;
    }

    resultBox.setContent('{yellow-fg}上传中...\n文件: ' + filePath + '{/yellow-fg}');
    screen.render();

    const speech = require('./speech');
    const testHomeworkId = 'upload_test_' + Date.now();

    speech.uploadAudioFile(token, cookies, filePath, testHomeworkId)
      .then(function (url) {
        if (url) {
          resultBox.setContent('{green-fg}上传成功！\n\n下载链接:\n{/green-fg}' + url);
        } else {
          resultBox.setContent('{red-fg}上传失败，请检查文件和网络{/red-fg}');
        }
        screen.render();
      })
      .catch(function (err) {
        resultBox.setContent('{red-fg}上传异常:\n' + (err.message || err) + '{/red-fg}');
        screen.render();
      });
  }

  screen.key(['escape'], escHandler);
  screen.key(['enter'], enterHandler);
  inputBox.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// exports
// ─────────────────────────────────────────────

module.exports = {
  init,
  destroy,
  showLoginScreen,
  showMainMenu,
  showHomeworkList,
  showSubjectFilter,
  showAccountSelect,
  showHomeworkDetail,
  showTextPopup,
  showRawText,
  showInputPopup,
  showLoading,
  showNotification,
  showPersonalInfo,
  showSettings,
  showSpeechHomework,
  showFileUploadTest,
};
