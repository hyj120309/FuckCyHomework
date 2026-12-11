'use strict';

const blessed = require('blessed');
const homework = require('./homework');
const auth = require('./auth');

/** 当前上传方式：true = 手动（直接填链接），false = 自动（本地文件先上传） */
function isManualUpload() {
  try { return auth.getPreference('uploadMode', 'auto') === 'manual'; }
  catch (_) { return false; }
}

let screen = null;

// 当前显示中的通知，切屏时由 clearScreen 一并清掉
let activeNotification = null;

// ── blessed 补丁 ─────────────────────────────────────────────
//
// blessed 自带的宽度表把 emoji 当成 1 列，而现代终端渲染 2 列。
// 差 1 列会让整行右移，撞到容器边界时终端自动换行 → 屏幕滚动，
// blessed 的绝对坐标随之错位，重绘覆盖不全就留下上一帧的残影
// （表现为「账号设设置」这种多出来的字）。
//
// 这里按 Unicode 的 Emoji_Presentation 规则补上宽度判断。
// 只处理「默认就是 emoji 呈现」的码点；✓ ✗ 这类文本符号不受影响。

const EMOJI_WIDE_RANGES = [
  [0x231A, 0x231B], [0x23E9, 0x23EC], [0x23F0, 0x23F0], [0x23F3, 0x23F3],
  [0x25FD, 0x25FE], [0x2614, 0x2615], [0x2648, 0x2653], [0x267F, 0x267F],
  [0x2693, 0x2693], [0x26A1, 0x26A1], [0x26AA, 0x26AB], [0x26BD, 0x26BE],
  [0x26C4, 0x26C5], [0x26CE, 0x26CE], [0x26D4, 0x26D4], [0x26EA, 0x26EA],
  [0x26F2, 0x26F3], [0x26F5, 0x26F5], [0x26FA, 0x26FA], [0x26FD, 0x26FD],
  [0x2705, 0x2705], [0x270A, 0x270B], [0x2728, 0x2728], [0x274C, 0x274C],
  [0x274E, 0x274E], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27B0, 0x27B0], [0x27BF, 0x27BF], [0x2B1B, 0x2B1C], [0x2B50, 0x2B50],
  [0x2B55, 0x2B55],
  [0x1F004, 0x1F004], [0x1F0CF, 0x1F0CF],
  [0x1F300, 0x1F320], [0x1F32D, 0x1F335], [0x1F337, 0x1F37C],
  [0x1F37E, 0x1F393], [0x1F3A0, 0x1F3CA], [0x1F3CF, 0x1F3D3],
  [0x1F3E0, 0x1F3F0], [0x1F3F4, 0x1F3F4], [0x1F3F8, 0x1F43E],
  [0x1F440, 0x1F440], [0x1F442, 0x1F4FC], [0x1F4FF, 0x1F53D],
  [0x1F54B, 0x1F54E], [0x1F550, 0x1F567], [0x1F57A, 0x1F57A],
  [0x1F595, 0x1F596], [0x1F5A4, 0x1F5A4], [0x1F5FB, 0x1F64F],
  [0x1F680, 0x1F6C5], [0x1F6CC, 0x1F6CC], [0x1F6D0, 0x1F6D2],
  [0x1F6D5, 0x1F6D7], [0x1F6EB, 0x1F6EC], [0x1F6F4, 0x1F6FC],
  [0x1F7E0, 0x1F7EB], [0x1F90C, 0x1F93A], [0x1F93C, 0x1F945],
  [0x1F947, 0x1F9FF], [0x1FA70, 0x1FAFF],
];

// East Asian Width = Ambiguous 的符号：在中日韩字体里按 2 列渲染，
// 但 blessed 的宽度表按 1 列算。差 1 列会让整行右移、顶掉右框线，
// 重绘时还会覆盖掉相邻字符（账号列表里「（」消失、右框缺口就是这个）。
const AMBIGUOUS_WIDE = {
  0x2605: 1, // ★
  0x2606: 1, // ☆
  0x25CF: 1, // -
  0x25CB: 1, // ○
  0x25C6: 1, // ◆
  0x25C7: 1, // ◇
  0x25A0: 1, // ■
  0x25A1: 1, // □
  0x25B2: 1, // ▲
  0x25B3: 1, // △
  0x25BC: 1, // ▼
  0x25BD: 1, // ▽
  0x203B: 1, // ※
};

function isEmojiPresentation(cp) {
  for (let i = 0; i < EMOJI_WIDE_RANGES.length; i++) {
    const r = EMOJI_WIDE_RANGES[i];
    if (cp >= r[0] && cp <= r[1]) return true;
  }
  return false;
}

/**
 * 给 blessed 的宽度函数打补丁。
 * 必须在创建 screen 之前调用 —— screen/element/helpers 都持有
 * 同一个 unicode 模块实例，改一次全局生效。
 */
function patchBlessedWidth() {
  const unicode = require('blessed/lib/unicode');
  if (unicode.__emojiPatched) return;
  unicode.__emojiPatched = true;

  const origCharWidth = unicode.charWidth;

  unicode.charWidth = function (str, i) {
    const cp = typeof str !== 'number'
      ? unicode.codePointAt(str, i || 0)
      : str;

    // 变体选择符本身不占列
    if (cp === 0xFE0F || cp === 0xFE0E) return 0;

    // 紧跟 U+FE0F 的字符会切换成 emoji 呈现，占 2 列
    // （例如 ⚙ U+2699 默认是文本呈现，⚙️ = U+2699 U+FE0F 才是 2 列）
    if (typeof str !== 'number') {
      const next = unicode.codePointAt(str, (i || 0) + (cp > 0xFFFF ? 2 : 1));
      if (next === 0xFE0F) return 2;
    }

    if (isEmojiPresentation(cp)) return 2;
    if (AMBIGUOUS_WIDE[cp]) return 2;

    return origCharWidth(str, i);
  };
}

patchBlessedWidth();

// ─────────────────────────────────────────────
// init / destroy
// ─────────────────────────────────────────────

/**
 * 按终端能力决定边框字符来源。
 *
 * blessed 只要 terminfo 里声明了 enter_alt_charset_mode 就会用 ACS
 * （发送 ESC(0 进入、把 ┌─┐ 换成 l q k 这些字母）。
 *
 * 但它的 ACS 状态只在 draw() 结束时才关闭（ESC(B），换行时只发 SGR
 * 复位就跳下一行。终端只要在换行/复位时把字符集状态丢了，后面的
 * 边框字母就会原样显示出来 —— 就是截图里那种 lq、x、m…j。
 *
 * ncurses 的做法是：终端声明支持 UTF-8 时根本不用 ACS，直接输出
 * Unicode 制表符。这里照做 —— 不支持 UTF-8 的终端仍然保留 ACS。
 */
function patchAcsForUtf8(scr) {
  const tput = scr.tput;
  if (!tput || !tput.unicode) return;   // 不支持 UTF-8：保持 ACS
  if (tput.strings) tput.strings.enter_alt_charset_mode = undefined;
}

function init() {
  // TUI 模式下任何 console.* 都会直接写到终端，把界面打碎
  // （备用缓冲区里裸写 = 花屏）。全部重定向到日志文件。
  const fs = require('fs');
  const LOG = '/tmp/zhixue_tui.log';
  const w = function (kind) {
    return function () {
      try {
        const args = Array.prototype.slice.call(arguments).map(function (a) {
          try { return typeof a === 'string' ? a : JSON.stringify(a); }
          catch (_) { return String(a); }
        });
        fs.appendFileSync(LOG, '[' + new Date().toISOString() + '] ' + kind + ' ' + args.join(' ') + '\n');
      } catch (_) {}
    };
  };
  console.log = w('log');
  console.error = w('error');
  console.warn = w('warn');

  // 进程级兜底：未捕获的异常/拒绝一律落日志并留在 TUI 里提示，
  // 绝不静默退出（真机上曾表现为"程序自己退出，未见到任何报错"）
  const crash = function (kind, err) {
    try {
      fs.appendFileSync(LOG, '[' + new Date().toISOString() + '] ' + kind + ' ' +
        ((err && err.stack) || String(err)) + '\n');
    } catch (_) {}
    try {
      if (screen) {
        showNotification('发生错误: ' + ((err && err.message) || kind) + '（详情见 /tmp/zhixue_tui.log）', 'error', 5000);
      }
    } catch (_) {}
  };
  process.on('uncaughtException', function (err) { crash('UNCAUGHT', err); });
  process.on('unhandledRejection', function (err) { crash('UNHANDLED', err); });

  screen = blessed.screen({
    smartCSR: true,
    fullUnicode: true,
    // 有些终端的 terminfo 缺 U8 能力位（如 Alpine 精简 terminfo），
    // 会让 blessed 把所有中文替换成 '?'。这里强制按 UTF-8 输出。
    forceUnicode: true,
    title: '智学网学生端',
    dockBorders: true,
  });

  patchAcsForUtf8(screen);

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
  activeNotification = null;
  // 清掉上一页残留的所有按键监听。
  // 注意 blessed 的 screen.key() 实际注册的是 'key <name>' 事件
  // （Screen.key -> program.key.apply(screen, ...) -> screen.on('key tab')），
  // 只清 'keypress' 会漏掉这些，导致离开页面后按键仍然触发旧逻辑。
  // blessed 的 Node 是自研 EventEmitter，没有 eventNames()，直接读 _events
  const evtNames = Object.keys(screen._events || {});
  evtNames.forEach(function (name) {
    if (name === 'keypress' || String(name).indexOf('key ') === 0) {
      screen.removeAllListeners(name);
    }
  });
  // 重新挂上常驻的 Ctrl+C
  screen.key(['C-c'], function () {
    screen.destroy();
    process.exit(0);
  });
}

/**
 * 结束 textbox 的读取状态。
 *
 * blessed 的 textbox 在 inputOnFocus 下会进入 readInput，期间 grabKeys=true，
 * screen 级按键全部失效。切换焦点前必须先 _done，否则旧控件会继续吞按键。
 */
function endTextboxRead(tb) {
  if (!tb) return;
  // tab 会被 textbox 当作普通字符插进 value，这里先清掉
  if (typeof tb.getValue === 'function') {
    const v = String(tb.getValue() || '');
    if (v.indexOf('\t') >= 0) tb.setValue(v.replace(/\t/g, ''));
  }
  if (typeof tb._done === 'function') {
    tb._done(null, tb.getValue ? tb.getValue() : undefined);
  }
}

/**
 * 自管单行输入框。
 *
 * blessed 的 textbox 在 inputOnFocus 下有两大坑：
 *   1. grabKeys=true 时 screen 级按键全失效，Enter 要按两次
 *   2. setValue 预填后光标在末尾，用户输入会拼接到旧值后面
 *
 * 这里不走 textbox，自己维护缓冲区 + 光标，由页面统一在 keypress 里分发。
 *
 * @param {object} opts - { parent, top, left, width, label, placeholder, maxLen, filter }
 * @returns {{ handleKey, getValue, setValue, focus, box, isFocused }}
 */
/**
 * 页面刚打开时忽略回车。
 *
 * blessed 对同一个 '\r' 会派发两次（enter + return）。
 * 上一页按 Enter 跳转后，第二次派发会漏进新页面，
 * 被误认为「用户在新页面按了回车」，直接把流程推进一格。
 *
 * 用法：
 *   const guard = makeEnterGuard();
 *   ...
 *   if (key.name === 'enter' || key.name === 'return') {
 *     if (guard.ignore()) return;
 *     ...
 *   }
 */
function makeEnterGuard(ms) {
  const openedAt = Date.now();
  const window_ = ms || 150;
  return {
    ignore: function () { return Date.now() - openedAt < window_; },
  };
}

function makeLineInput(opts) {
  opts = opts || {};
  const parent  = opts.parent || screen;
  const width   = opts.width || 18;
  const maxLen  = opts.maxLen || 16;
  const filter  = opts.filter || function (ch) { return /^[0-9.\-]$/.test(ch); };

  let buf     = '';
  let focused = false;

  const box = blessed.box({
    parent: parent,
    top:    opts.top,
    left:   opts.left,
    width:  width,
    height: 1,
    content: '',
    tags:   true,
    style:  { fg: 'white', bg: 'blue', bold: true },
  });

  function render() {
    // censor: 密码框只显示星号，长度与真实内容一致
    const shown = opts.censor ? '*'.repeat(buf.length) : buf;
    let text;
    if (focused) {
      text = ' ' + shown + '{underline} {/underline}';
    } else {
      text = shown ? ' ' + shown : ' {gray-fg}' + (opts.placeholder || '') + '{/gray-fg}';
    }
    box.setContent(text);
    if (screen) screen.render();
  }

  function handleKey(ch, key) {
    if (!focused || !key) return false;
    const name = key.name;

    if (name === 'backspace') {
      buf = buf.slice(0, -1);
      render();
      return true;
    }
    if (name === 'enter' || name === 'return' || name === 'tab' ||
        name === 'escape' || name === 'left' || name === 'right') {
      return false;          // 交给页面处理
    }
    if (ch && ch.length === 1 && filter(ch)) {
      if (buf.length < maxLen) {
        buf += ch;
        render();
      }
      return true;
    }
    return false;
  }

  return {
    box: box,
    handleKey: handleKey,
    getValue: function () { return buf; },
    setValue: function (v) { buf = String(v == null ? '' : v); render(); },
    focus: function () { focused = true; render(); },
    blur: function () { focused = false; render(); },
    isFocused: function () { return focused; },
    clear: function () { buf = ''; render(); },
  };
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
    6:   '英语听说',
    17:  '中文听说',
    110: '新语音',
    13:  '打卡(旧)',
    107: '新打卡',
    105: '答题卡',
    100: '答题',
    102: '答题',
    114: '中文作文',
    115: '英文作文',
    111: '试卷',
    116: '辅导',
  };
  return map[hwType] || '作业';
}

/**
 * 表格专用的类型标签：不带 emoji。
 * emoji 在不同终端/字体下宽度不一致（有的算 1 列有的算 2 列），
 * 放进定宽表格必然错位，所以列表页只用纯文字。
 */
function typeLabelPlain(hwType) {
  const map = {
    6:   '英语听说',
    17:  '中文听说',
    110: '新语音',
    13:  '打卡(旧)',
    107: '新打卡',
    105: '答题卡',
    100: '答题',
    102: '答题',
    114: '中文作文',
    115: '英文作文',
    111: '试卷',
    116: '辅导',
  };
  return map[hwType] || '作业';
}

// status = completeStatus（0=未完成, 1=已提交）
// corrected = 人工批改是否全部完成（homework.normalizeHomework 计算）
function statusLabel(status, corrected, todayPunch) {
  if (todayPunch) return '待打卡';
  const s = Number(status);
  if (s === 0) return '待完成';
  if (s === 1) return corrected ? '已批改' : '已提交';
  return String(status !== undefined && status !== null ? status : '?');
}

function statusColor(status, corrected) {
  const s = Number(status);
  if (s === 0) return 'yellow';
  if (s === 1) return corrected ? 'cyan' : 'green';
  return 'white';
}

// ── 文本宽度工具 ────────────────────────────────────────────
//
// 终端里中文占 2 列、ASCII 占 1 列，emoji 也是 2 列但用 charCodeAt
// 会把它当成两个「宽字符」算成 4 列。这里统一按码点判断。

function charWidth(cp) {
  // 控制字符不占位
  if (cp < 32) return 0;
  // 组合附加符号
  if (cp >= 0x0300 && cp <= 0x036F) return 0;
  // 零宽字符
  if (cp === 0x200B || cp === 0x200C || cp === 0x200D || cp === 0xFEFF) return 0;

  // CJK 统一表意文字、假名、韩文、全角符号
  if ((cp >= 0x1100 && cp <= 0x115F) ||   // 韩文字母
      (cp >= 0x2E80 && cp <= 0xA4CF) ||   // CJK 部首 ~ 彝文
      (cp >= 0xAC00 && cp <= 0xD7A3) ||   // 韩文音节
      (cp >= 0xF900 && cp <= 0xFAFF) ||   // CJK 兼容表意
      (cp >= 0xFE30 && cp <= 0xFE6F) ||   // CJK 兼容形式
      (cp >= 0xFF00 && cp <= 0xFF60) ||   // 全角 ASCII
      (cp >= 0xFFE0 && cp <= 0xFFE6)) {
    return 2;
  }

  // emoji 及杂项符号
  if ((cp >= 0x1F300 && cp <= 0x1F9FF) ||   // 各类 emoji
      (cp >= 0x1F000 && cp <= 0x1F02F) ||   // 麻将等
      (cp >= 0x2600 && cp <= 0x27BF) ||     // 杂项符号 / 装饰符号
      (cp >= 0x1F1E6 && cp <= 0x1F1FF)) {   // 区域指示符（国旗）
    return 2;
  }

  return 1;
}

/** 字符串在终端里的显示宽度 */
function displayWidth(str) {
  str = String(str == null ? '' : str);
  let w = 0;
  for (const ch of str) {          // for..of 按码点遍历，正确处理代理对
    w += charWidth(ch.codePointAt(0));
  }
  return w;
}

/** 按显示宽度截断，超出部分用 … 代替 */
function truncate(str, len) {
  str = String(str == null ? '' : str);
  if (displayWidth(str) <= len) return str;

  let out = '';
  let w = 0;
  for (const ch of str) {
    const cw = charWidth(ch.codePointAt(0));
    if (w + cw > len - 1) break;   // 留 1 列给省略号
    out += ch;
    w += cw;
  }
  return out + '…';
}

/** 按显示宽度右补空格（超长时先截断） */
function padEnd(str, len) {
  const t = truncate(str, len);
  const pad = len - displayWidth(t);
  return pad > 0 ? t + ' '.repeat(pad) : t;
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

  blessed.text({
    parent: box,
    top: 4,
    left: 2,
    content: '密码: ',
    style: { fg: 'white' },
  });

  const printable = function (ch) { return ch >= ' ' && ch !== '\x7f'; };

  // 用自管输入组件：blessed textbox 在 Enter 之后会 _done()，
  // 关掉 grabKeys 并移除 keypress 监听，登录失败后就再也输不进字、
  // Tab 也不响应（表现为「界面卡住」）。这个组件没有这个问题。
  const usernameInput = makeLineInput({
    parent: box, top: 1, left: 10, width: 36,
    maxLen: 40, placeholder: '请输入用户名', filter: printable,
  });

  const passwordInput = makeLineInput({
    parent: box, top: 4, left: 10, width: 36,
    maxLen: 64, censor: true, placeholder: '请输入密码', filter: printable,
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

  // 焦点：0=用户名 1=密码 2=登录按钮
  let focusIdx = 0;
  let busy = false;

  function renderFocus() {
    loginButton.style.bg = focusIdx === 2 ? 'yellow' : 'cyan';
    loginButton.style.bold = focusIdx === 2;
    if (focusIdx === 0) { usernameInput.focus(); passwordInput.blur(); }
    else if (focusIdx === 1) { usernameInput.blur(); passwordInput.focus(); }
    else { usernameInput.blur(); passwordInput.blur(); }
    screen.render();
  }

  function focusAt(i) {
    focusIdx = (i + 3) % 3;
    renderFocus();
  }

  function showError(message) {
    statusText.style.fg = 'red';
    statusText.setContent(message);
    busy = false;
    renderFocus();
  }

  function doLogin() {
    if (busy) return;
    const username = usernameInput.getValue().trim();
    const password = passwordInput.getValue();
    if (!username || !password) {
      showError('请输入用户名和密码');
      return;
    }
    busy = true;
    statusText.style.fg = 'yellow';
    statusText.setContent('登录中...');
    screen.render();
    onLogin(username, password, showError);
  }

  loginButton.on('press', function () { doLogin(); });

  // 同一个 \r 会被 blessed 派发成 enter + return 两次，去重
  let lastEnterAt = 0;
  function onKeypress(ch, key) {
    if (!key) return;
    if (key.name === 'tab') {
      focusAt(focusIdx + 1);
      return;
    }
    if (key.name === 'enter' || key.name === 'return') {
      const now = Date.now();
      if (now - lastEnterAt < 120) return;
      lastEnterAt = now;
      if (focusIdx === 0) { focusAt(1); return; }
      doLogin();
      return;
    }
    if (focusIdx === 2) return;             // 按钮上不接收字符
    if (focusIdx === 0) usernameInput.handleKey(ch, key);
    else passwordInput.handleKey(ch, key);
  }
  screen.on('keypress', onKeypress);

  focusAt(0);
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
    '  查看所有作业',
    '  按科目筛选作业',
    '  批量提交（新语音）',
    '  个人信息',
    '  账号设置',
    '  文件上传测试',
    '  切换用户',
    '  退出',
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
    content: '  ↑↓ 移动   Enter 选择   ESC 退出',
    style: { fg: 'black', bg: 'blue' },
  });

  list.on('select', function (item, index) {
    onSelect(index, menuItems[index]);
  });

  list.key(['escape'], function () {
    screen.destroy();
    process.exit(0);
  });

  list.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showHomeworkList
// ─────────────────────────────────────────────

function showHomeworkList(homeworks, paginationInfo, onSelect, onNextPage, onPrevPage, onFilter, onStatusFilter, onBack, status) {
  clearScreen();

  const pg    = paginationInfo || {};
  const page  = pg.page       || 1;
  const total = pg.totalPages || 1;
  const count = pg.total      || (homeworks ? homeworks.length : 0);

  // 当前筛选状态：0=待完成 1=已提交 -1=全部
  const curStatus = (status === undefined || status === null) ? 0 : status;
  const statusTag = curStatus === 0 ? '待完成'
                  : curStatus === 1 ? '已提交'
                  : '全部';

  const title = '作业列表 [' + statusTag + ']  第' + page + '/' + total + '页  共' + count + '条';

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

  const isEmpty = !homeworks || homeworks.length === 0;

  if (isEmpty) {
    blessed.text({
      parent: outerBox,
      top: 'center',
      left: 'center',
      content: '暂无作业',
      style: { fg: 'gray' },
    });
  } else {
    // 列宽按终端宽度分配：窄屏时标题列自动收窄
    const W = screen.width || 80;
    const wIdx  = 4;
    const wSubj = 10;
    const wType = 9;
    const wStat = 6;
    const wDate = 10;
    // 固定列 + 分隔符 ' | ' ×5 + 左右边距
    const fixed = wIdx + wSubj + wType + wStat + wDate + 3 * 5 + 4;
    const wTitle = Math.max(8, Math.min(24, W - fixed - 3));

    // 表头与 list item 都从第 0 列开始，不能加前导空格
    const header = padEnd('序号', wIdx) + ' | ' +
      padEnd('科目', wSubj) + ' | ' +
      padEnd('标题', wTitle) + ' | ' +
      padEnd('类型', wType) + ' | ' +
      padEnd('状态', wStat) + ' | ' +
      padEnd('截止日期', wDate);

    blessed.text({
      parent: outerBox,
      top: 0,
      left: 0,
      content: header,
      style: { fg: 'cyan', bold: true },
    });

    const listItems = homeworks.map(function (hw, i) {
      const dl = homework.formatDeadline(hw.deadline) || '-';
      return (
        padEnd(i + 1, wIdx) + ' | ' +
        padEnd(hw.subject || '', wSubj) + ' | ' +
        padEnd(hw.title || '', wTitle) + ' | ' +
        padEnd(typeLabelPlain(hw.type), wType) + ' | ' +
        padEnd(statusLabel(hw.status, hw.corrected, hw.todayPunch), wStat) + ' | ' +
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

    list.focus();
  }

  // ── 按键统一绑在 screen 上，空列表时同样有效 ──────────────
  function nextStatus() {
    // 0 → 1 → -1 → 0 循环
    const next = curStatus === 0 ? 1 : (curStatus === 1 ? -1 : 0);
    if (onStatusFilter) onStatusFilter(next);
  }

  const handlers = {
    tab:    nextStatus,
    zero:   function () { if (onStatusFilter) onStatusFilter(0); },
    one:    function () { if (onStatusFilter) onStatusFilter(1); },
    all:    function () { if (onStatusFilter) onStatusFilter(-1); },
    filter: function () { if (onFilter) onFilter(); },
    next:   function () { if (page < total && onNextPage) onNextPage(); },
    prev:   function () { if (page > 1 && onPrevPage) onPrevPage(); },
    back:   function () { if (onBack) onBack(); },
  };

  screen.key(['tab'], handlers.tab);
  screen.key(['0'], handlers.zero);
  screen.key(['1'], handlers.one);
  screen.key(['a'], handlers.all);
  screen.key(['f'], handlers.filter);
  screen.key(['right', ']'], handlers.next);
  screen.key(['left', '['], handlers.prev);
  screen.key(['escape', 'backspace'], handlers.back);

  // 底部双行帮助栏
  blessed.box({
    parent: screen,
    bottom: 1,
    left: 0,
    width: '100%',
    height: 1,
    content: '  ← 上一页   → 下一页   Tab 切换状态   0 待完成   1 已提交   a 全部   f 筛选科目',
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

function showAccountSelect(accounts, currentUsername, onSelect, onAddNew, onBack, onDelete) {
  clearScreen();

  const accountItems = (accounts || []).map(function (a) {
    const name = (a.userInfo && a.userInfo.name) || '';
    // 用 ASCII 标记而不是 ★：★ 属于 East Asian Width=Ambiguous，
    // 在 CJK 字体里按 2 列渲染、blessed 按 1 列算，整行会错位并顶掉右框线
    // （表现为「（」消失、右边框缺口）。ASCII 字符宽度恒为 1，不会错位。
    const label = (a.username === currentUsername ? '* ' : '  ') +
      a.username + (name ? ' (' + name + ')' : '');
    return { username: a.username, name, label };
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

  blessed.text({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  ↑↓ 选择   Enter 登录/新增   D 删除   ESC 返回',
    style: { fg: 'black', bg: 'blue' },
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

  // D 删除当前选中账户（「＋ 新增账户」行不可删）。
  // onDelete 未传入时（老调用方）不启用该功能。
  function rerender() {
    showAccountSelect(accounts, currentUsername, onSelect, onAddNew, onBack, onDelete);
  }

  listWidget.key(['d', 'D'], function () {
    if (!onDelete) return;
    const idx = listWidget.selected;
    if (idx < 0 || idx >= accountItems.length) return;
    const item = accountItems[idx];
    showConfirmDialog(
      '删除账户',
      [
        '确定删除以下账户吗？',
        '  ' + item.username + (item.name ? ' (' + item.name + ')' : ''),
        '删除后需要重新登录才能使用。',
      ],
      function onYes() { onDelete(item.username); },
      function onNo() { rerender(); }
    );
  });

  listWidget.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showHomeworkDetail
// ─────────────────────────────────────────────

function showHomeworkDetail(hw, actions, onAction, onBack) {
  clearScreen();
  hw = hw || {};

  // 先算出动作栏要占几行，正文区域再让位
  const actsTmp = actions && actions.length > 0 ? actions : ['返回'];
  const barW = actsTmp.reduce(function (sum, a) {
    return sum + displayWidth(a) + 5;
  }, 0);
  const barLines = barW > (screen.width || 80) ? 2 : 1;

  const outerBox = blessed.box({
    parent: screen,
    top: 0,
    left: 0,
    width: '100%',
    height: '100%-' + (2 + barLines),
    border: { type: 'line' },
    label: ' ' + (hw.title || '作业详情') + ' ',
    scrollable: true,
    alwaysScroll: true,
    keys: true,
    vi: false,
    tags: true,
    padding: { left: 1, right: 1 },
    style: { border: { fg: 'cyan' } },
  });

  // 内容直接交给 outerBox，让它自己滚动；
  // 不再套一层固定高度的内层 box（长描述会被裁掉且滚不到）。
  const lines = [];
  lines.push('{bold}{cyan-fg}科目:{/cyan-fg}{/bold}  ' + (hw.subjectName || hw.subject || ''));
  lines.push('{bold}{cyan-fg}类型:{/cyan-fg}{/bold}  ' + typeLabel(hw.type));
  lines.push('{bold}{cyan-fg}状态:{/cyan-fg}{/bold}  ' + '{' + statusColor(hw.status, hw.corrected) + '-fg}' + statusLabel(hw.status, hw.corrected, hw.todayPunch) + '{/' + statusColor(hw.status, hw.corrected) + '-fg}');
  lines.push('{bold}{cyan-fg}截止:{/cyan-fg}{/bold}  ' +
    (homework.formatDeadlineTime(hw.deadline || hw.endTime) || '未设置'));
  lines.push('{bold}{cyan-fg}教师:{/cyan-fg}{/bold}  ' + (hw.teacherName || hw.teacher || ''));
  const cardQs = homework.flattenAnswerCardQuestions(hw);
  if (cardQs.length) {
    lines.push('{bold}{cyan-fg}题目:{/cyan-fg}{/bold}  共 ' + cardQs.length + ' 题');
  }
  lines.push('');
  lines.push('{bold}{cyan-fg}描述:{/cyan-fg}{/bold}');
  const desc = hw.description || hw.content || hw.desc || '暂无描述';
  String(desc).split('\n').forEach(function (l) { lines.push('  ' + l); });

  if (hw.topics && hw.topics.length > 0) {
    lines.push('');
    lines.push('{bold}{cyan-fg}题目列表:{/cyan-fg}{/bold}');
    hw.topics.forEach(function (t, i) {
      lines.push('  ' + (i + 1) + '. ' + (t.title || t.content || JSON.stringify(t)));
    });
  }

  outerBox.setContent(lines.join('\n'));
  outerBox.setScrollPerc(0);

  const actionBar = blessed.box({
    parent: screen,
    bottom: 1,
    left: 0,
    width: '100%',
    height: barLines,
    content: '',
    tags: true,
    style: { fg: 'black', bg: 'blue' },
  });

  const helpBar = blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  Tab 切换操作   Enter 执行   ESC 返回',
    style: { fg: 'black', bg: 'blue' },
  });

  let actionIdx = 0;
  const acts = actions && actions.length > 0 ? actions : ['返回'];

  function renderActionBar() {
    const parts = acts.map(function (a, i) {
      if (i === actionIdx) return '{black-fg}{yellow-bg}{bold} ' + a + ' {/bold}{/yellow-bg}{/black-fg}';
      return '  ' + a + '  ';
    });

    let text;
    if (barLines === 1) {
      text = parts.join('|');
    } else {
      const half = Math.ceil(parts.length / 2);
      text = parts.slice(0, half).join('|') + '\n' + parts.slice(half).join('|');
    }
    actionBar.setContent(text);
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
  // blessed 的 screen 开着 useBuffer：program.xxx() 的控制序列都先进
  // 内部缓冲，flush() 时才真正写到终端。所以：
  //  1) 先把缓冲里残留的输出发干净
  //  2) 切 normal buffer 后必须立刻 flush，让 1049l 真正到达终端
  // 否则裸文本会写进"还是 alternate buffer"的屏幕，随后任何一次
  // render()→flush 把压着的 1049l 发出去，URL 整页被切没 —— 表现为
  // "TUI 消失后什么都没显示"。
  screen.program.flush();
  screen.program.showCursor();
  screen.program.disableMouse();
  screen.program.normalBuffer();
  screen.program.flush();      // ← 关键：让缓冲区切换立即生效

  // 2. 清屏并输出裸文本（此时已在 normal buffer）
  process.stdout.write('\x1b[2J\x1b[H'); // clear
  const sep = '─'.repeat(60);
  process.stdout.write('\n' + sep + '\n');
  if (title) process.stdout.write('  ' + title + '\n' + sep + '\n');
  process.stdout.write('\n' + (content || '') + '\n\n');
  process.stdout.write(sep + '\n');
  process.stdout.write('  按 Enter 返回...\n');

  // 3. 等待 Enter
  const readline = require('readline');
  // terminal:false —— 关键！默认 readline 会把终端切成 cooked 模式
  // （关闭 rawMode、打开回显），blessed 以为 raw 还开着，
  // 之后每次按键都回显到屏幕上，界面立刻炸掉。
  const rl = readline.createInterface({
    input: process.stdin, output: process.stdout, terminal: false,
  });
  rl.once('line', function () {
    rl.close();
    // rl.close() 内部会 process.stdin.pause()——blessed 靠 stdin 读键并保持
    // 事件循环存活，一暂停，循环空掉，Node 直接干净退出（code 0、无任何
    // 报错，表现为"程序自己退出了"）。必须立刻恢复。
    if (process.stdin.isTTY) process.stdin.resume();
    // 4. 恢复 blessed：切回 alternate buffer 的序列也要 flush 立即生效，
    //    再 alloc() 强制全量重绘（否则 render 认为无变化，留残影）
    screen.program.alternateBuffer();
    screen.program.enableMouse();
    screen.program.hideCursor();
    screen.program.flush();     // ← 切回 alt buffer 立即生效
    screen.alloc();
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

  // 用自管输入：blessed textbox 在 inputOnFocus 下会丢掉聚焦后的第一个字符
  const input = makeLineInput({
    parent: box,
    top: 3,
    left: 2,
    width: Math.max(20, 50 - 6),
    placeholder: '',
    maxLen: 300,
    filter: function (ch) { return ch >= ' ' && ch !== '\x7f'; },
  });

  blessed.text({
    parent: box,
    top: 5,
    left: 2,
    content: 'Enter 确认   ESC 取消',
    style: { fg: 'gray' },
  });

  let done = false;
  const enterGuard = makeEnterGuard();
  let lastSubmitAt = 0;

  /**
   * 注意：submit() 不再急切移除 keypress 监听。
   *
   * 原实现一进 onConfirm 就把监听摘掉，如果 onConfirm 里只弹了
   * 一个「文件不存在/链接非法」的错误提示就 return（不切屏），
   * 弹窗还留在屏上但任何按键——包括 ESC——都没人处理了，
   * 用户会被困死在弹窗里只能杀进程。
   *
   * 现在改为：
   *  · 校验失败留在弹窗 → 还能改输入、重新提交、ESC 取消；
   *  · 成功提交 → onConfirm 内部切屏，clearScreen() 会清掉所有
   *    screen 级 keypress/key * 监听（含本弹窗），无泄漏。
   */
  function submit() {
    if (done) return;
    const now = Date.now();
    // 同一次 \r 会被 blessed 派发成 enter + return 两次，
    // 300ms 内的第二次派发忽略（手动重提间隔远大于此）
    if (now - lastSubmitAt < 300) return;
    lastSubmitAt = now;
    const val = input.getValue();
    if (onConfirm) onConfirm(val);
  }

  function cancel() {
    if (done) return;
    done = true;
    screen.removeListener('keypress', onKeypress);
    if (onCancel) onCancel();
  }

  function onKeypress(ch, key) {
    if (!key) return;
    if (input.handleKey(ch, key)) return;
    if (key.name === 'escape') { cancel(); return; }
    if (key.name === 'enter' || key.name === 'return') {
      if (enterGuard.ignore()) return;
      submit();
      return;
    }
  }
  screen.on('keypress', onKeypress);

  input.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showConfirmDialog
// ─────────────────────────────────────────────

/**
 * 通用确认弹窗。messageLines 为多行正文（字符串数组）。
 * 默认焦点在「取消」上，需要 Tab 切到确认——防止手滑直接回车删掉。
 * ESC 等同取消。
 */
function showConfirmDialog(title, messageLines, onYes, onNo, yesLabel, defaultYes) {
  clearScreen();
  const lines = Array.isArray(messageLines) ? messageLines : [String(messageLines || '')];

  const box = blessed.box({
    parent: screen,
    top: 'center',
    left: 'center',
    width: Math.min(Math.max(44, (screen.width || 80) - 8), 60),
    height: lines.length + 6,
    border: { type: 'line' },
    label: ' ' + (title || '确认') + ' ',
    style: { border: { fg: 'yellow' } },
  });

  lines.forEach(function (l, i) {
    blessed.text({
      parent: box,
      top: 1 + i,
      left: 2,
      content: l,
      style: { fg: i === 0 ? 'white' : 'cyan' },
    });
  });

  // 不用 blessed Button 的焦点机制：focus() 在整页重绘后不可靠
  //（screen.focused 会挂着已 detach 的旧按钮，Enter 全被死对象吃掉，
  // 表现为"再提交就卡住"）。改为自管选中 + screen 级按键。
  const half = Math.floor(box.width / 2);
  const yesLabelStr = ' ' + (yesLabel || '确认删除') + ' ';
  const noLabelStr = '  取消  ';
  let sel = defaultYes ? 0 : 1;    // 0=确认 1=取消

  const yesBtn = blessed.box({
    parent: box,
    top: lines.length + 2,
    left: Math.max(2, half - 13),
    width: 12,
    height: 1,
    align: 'center',
    tags: true,
  });
  const noBtn = blessed.box({
    parent: box,
    top: lines.length + 2,
    left: half + 2,
    width: 8,
    height: 1,
    align: 'center',
    tags: true,
  });

  blessed.text({
    parent: box,
    top: lines.length + 4,
    left: 2,
    content: 'Tab 切换  Enter 确认  ESC 取消',
    style: { fg: 'gray' },
  });

  function renderBtns() {
    yesBtn.setContent(sel === 0
      ? '{black-fg}{yellow-bg}{bold}' + yesLabelStr + '{/bold}{/yellow-bg}{/black-fg}'
      : '{white-fg}{red-bg}' + yesLabelStr + '{/red-bg}{/white-fg}');
    noBtn.setContent(sel === 1
      ? '{black-fg}{yellow-bg}{bold}' + noLabelStr + '{/bold}{/yellow-bg}{/black-fg}'
      : '{black-fg}{cyan-bg}' + noLabelStr + '{/cyan-bg}{/black-fg}');
    screen.render();
  }

  let done = false;
  const enterGuard = makeEnterGuard();

  function fire(isYes) {
    if (done) return;
    done = true;
    cleanup();
    if (isYes) { if (onYes) onYes(); } else { if (onNo) onNo(); }
  }

  function tabHandler()  { sel = 1 - sel; renderBtns(); }
  function enterHandler() {
    if (enterGuard.ignore()) return;
    fire(sel === 0);
  }
  function escHandler()   { fire(false); }
  function cleanup() {
    screen.unkey(['tab'], tabHandler);
    screen.unkey(['enter', 'return'], enterHandler);
    screen.unkey(['escape'], escHandler);
  }

  screen.key(['tab'], tabHandler);
  screen.key(['enter', 'return'], enterHandler);
  screen.key(['escape'], escHandler);

  renderBtns();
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

/**
 * 底部浮层通知。
 *
 * 注意：调用后如果立刻 clearScreen() 切屏，通知会随之消失
 * （控件被 detach）。需要「提示完再跳转」的场景请用
 * showNotificationAndWait()。
 *
 * @param {string} message
 * @param {string} type - success | error | info
 * @param {number} [ms] - 显示时长，默认 2500
 * @returns {Promise} 通知消失后 resolve
 */
function showNotification(message, type, ms) {
  const colorMap = {
    success: 'green',
    error:   'red',
    info:    'cyan',
  };
  const fg = colorMap[type] || 'cyan';

  // 同一时间只保留一个通知
  if (activeNotification) {
    try { activeNotification.detach(); } catch (_) {}
    activeNotification = null;
  }

  // 宽度按「显示宽度」算，中文占 2 列
  const textW = displayWidth(message || '');
  const width  = Math.min(Math.max(textW + 4, 20), Math.max(20, (screen.width || 80) - 4));

  const notif = blessed.box({
    parent: screen,
    bottom: 2,           // 不压住 bottom:0 / bottom:1 的两行帮助栏
    right: 1,
    width: width,
    height: 3,
    border: { type: 'line' },
    content: ' ' + (message || ''),
    align: 'center',
    valign: 'middle',
    tags: true,
    style: {
      fg: fg,
      bg: 'black',
      border: { fg: fg },
    },
  });

  activeNotification = notif;
  screen.render();

  return new Promise(function (resolve) {
    setTimeout(function () {
      if (activeNotification === notif) activeNotification = null;
      try { notif.detach(); } catch (_) {}
      screen.render();
      resolve();
    }, ms || 2500);
  });
}

/**
 * 提示并等待其消失，然后再执行后续动作。
 * 用于「提交成功 → 返回列表」这类需要让用户看到提示的流程。
 */
async function showNotificationAndWait(message, type, ms) {
  await showNotification(message, type, ms);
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
    ['用户名',   info.username  || info.loginName  || '-'],
    ['姓名',     info.realName  || info.name       || '-'],
    ['学校',     info.schoolName|| info.school     || '-'],
    ['班级',     info.className || info.clazz      || '-'],
    ['学号',     info.studentNo || info.studentId  || '-'],
    ['年级',     info.grade                        || '-'],
    ['性别',     info.gender                       || '-'],
    ['账号ID',   info.accountId || info.userId     || '-'],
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
    height: 19,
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

  // 上传方式偏好：auto=自动上传（本地文件先传 cyststorage）
  //               manual=手动上传（直接填文件链接）
  let uploadMode = cfg.uploadMode === 'manual' ? 'manual' : 'auto';
  const MODE_LABEL = { auto: '自动上传', manual: '手动上传' };

  blessed.text({
    parent: box,
    top: 9,
    left: 2,
    content: '上传方式:',
    style: { fg: 'white' },
  });

  const modeToggle = blessed.box({
    parent: box,
    top: 9,
    left: 12,
    width: 16,
    height: 1,
    tags: true,
    content: ' < ' + MODE_LABEL[uploadMode] + ' > ',
    style: {
      fg: 'white',
      bg: 'blue',
      focus: { bg: 'magenta', bold: true },
    },
  });

  function renderMode() {
    modeToggle.setContent(' < ' + MODE_LABEL[uploadMode] + ' > ');
    screen.render();
  }

  function toggleMode() {
    uploadMode = uploadMode === 'auto' ? 'manual' : 'auto';
    renderMode();
  }

  // 语音作业提交接口：new=官方新接口（pre/submit + dictation/submit），
  //                   old=旧接口（spoken/submit，不校验截止时间也不评测）
  let submitApi = cfg.submitApi === 'old' ? 'old' : 'new';
  const API_LABEL = { new: '新接口', old: '旧接口' };

  blessed.text({
    parent: box,
    top: 11,
    left: 2,
    content: '提交接口:',
    style: { fg: 'white' },
  });

  const apiToggle = blessed.box({
    parent: box,
    top: 11,
    left: 12,
    width: 16,
    height: 1,
    tags: true,
    content: ' < ' + API_LABEL[submitApi] + ' > ',
    style: {
      fg: 'white',
      bg: 'blue',
      focus: { bg: 'magenta', bold: true },
    },
  });

  function renderApiMode() {
    apiToggle.setContent(' < ' + API_LABEL[submitApi] + ' > ');
    screen.render();
  }

  function toggleApi() {
    submitApi = submitApi === 'new' ? 'old' : 'new';
    renderApiMode();
  }

  const saveButton = blessed.button({
    parent: box,
    top: 13,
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
    top: 15,
    left: 2,
    content: '',
    style: { fg: 'white' },
  });

  blessed.text({
    parent: box,
    top: 17,
    left: 2,
    content: 'Tab 切换  ←→ 改选项  Enter 保存  ESC 返回',
    style: { fg: 'gray' },
  });

  function doSave() {
    const username = newUsernameInput.getValue().trim();
    const password = newPasswordInput.getValue();
    statusText.style.fg = 'yellow';
    statusText.setContent('保存中...');
    screen.render();
    screen.unkey(['escape'], escHandler);
    if (onSave) onSave({ username, password, uploadMode, submitApi });
  }

  const focusOrder = [newUsernameInput, newPasswordInput, modeToggle, apiToggle, saveButton];
  let focusIdx = 0;

  function nextFocus() {
    const cur = focusOrder[focusIdx];
    endTextboxRead(cur);
    focusIdx = (focusIdx + 1) % focusOrder.length;
    setTimeout(function () {
      focusOrder[focusIdx].focus();
      screen.render();
    }, 0);
  }

  // Tab 绑在控件上：textbox 聚焦时 grabKeys=true，screen 级 Tab 不会触发
  newUsernameInput.key(['tab'], function () { nextFocus(); });
  newPasswordInput.key(['tab'], function () { nextFocus(); });
  modeToggle.key(['tab'], function () { nextFocus(); });
  // 左右键 / Enter / 空格在切换器上直接切换模式
  modeToggle.key(['left', 'right', 'enter', 'return', 'space'], function () { toggleMode(); });
  apiToggle.key(['tab'], function () { nextFocus(); });
  apiToggle.key(['left', 'right', 'enter', 'return', 'space'], function () { toggleApi(); });
  saveButton.key(['tab'], function () { nextFocus(); });

  newUsernameInput.key(['enter'], function () { nextFocus(); });
  newPasswordInput.key(['enter'], function () { doSave(); });
  // 注意：blessed Button 在 Enter/空格按下时会自动触发 'press'，
  // 这里只绑 press，避免一次回车触发两次 doSave（双重保存+双重通知）
  saveButton.on('press', function () { doSave(); });

  function escHandler() {
    screen.unkey(['escape'], escHandler);
    if (onBack) onBack();
  }
  screen.key(['escape'], escHandler);

  blessed.text({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 1,
    content: '  提交接口：新=与官方 App 一致的报文（默认）  旧=历史报文（报告里会显示待合格）',
    style: { fg: 'black', bg: 'blue' },
  });

  newUsernameInput.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showClockHomework —— 107 新打卡作答页
// ─────────────────────────────────────────────

/**
 * 打卡作答页：查看要求 + 管理附件（多文件/多文本）+ 提交。
 *
 * @param {object} detail  - getClockHomeworkDetail 的 result
 * @param {Array}  initial - 初始附件 [{kind:'file'|'text', name, path, text}]
 * @param {function} onSubmit(attachments) - 返回确认后的附件列表
 * @param {function} onCancel
 */
function showClockHomework(detail, initial, onSubmit, onCancel, selInit) {
  clearScreen();
  // 强制全量重绘：clearScreen 只 detach 控件，blessed 内部 diff 状态
  // （olines）还留着上一屏的行，新旧行部分相同时会按 cell diff 更新，
  // 产生字符级残影（时段行混入上一屏的截止时间片段）。
  screen.alloc();
  detail = detail || {};
  let sel = typeof selInit === 'number' ? selInit : 0;
  const enterGuard = makeEnterGuard();

  const title = detail.title || '打卡作业';
  const desc  = detail.description || '暂无要求';
  const clock = detail.hwClockDetailResponse || {};
  const topicAtts = detail.hwTopicAttachments || [];

  const header = blessed.box({
    parent: screen, top: 0, left: 0, width: '100%', height: 1,
    content: '  打卡: ' + title,
    style: { fg: 'black', bg: 'cyan', bold: true },
  });

  const infoBox = blessed.box({
    parent: screen, top: 1, left: 0, width: '100%', height: 8,
    border: { type: 'line' }, label: ' 打卡要求 ',
    scrollable: true, alwaysScroll: true, keys: true,
    tags: true, padding: { left: 1, right: 1 },
    style: { border: { fg: 'cyan' } },
  });

  // 按显示宽度截断（中文 2 列）：截 38 个全角字符以内，避免超宽折行
  // 把后面的行挤乱（表现为时段行/资料行串位）。
  function clipCn(text, maxCols) {
    let w = 0, out = '';
    for (const ch of String(text || '')) {
      const cw = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1;
      if (w + cw > maxCols) return out + '…';
      out += ch; w += cw;
    }
    return out;
  }

  const period = clock.daysBeginTime && clock.daysEndTime
    ? (clock.daysBeginTime + ' - ' + clock.daysEndTime + ' / ' + (clock.answerUnit || '天'))
    : '';
  const topicLines = topicAtts.length
    ? topicAtts.map(function (a, i) { return '  [' + (i + 1) + '] ' + a.name + ' (' + (a.extensionName || '') + ')'; })
    : [];
  infoBox.setContent([
    '{bold}要求:{/bold}  ' + clipCn(desc.replace(/\n/g, ' '), (screen.width || 80) - 12),
    period ? '{bold}时段:{/bold}  ' + period : '',
    topicAtts.length ? '{bold}老师资料:{/bold}' : '',
  ].concat(topicLines).filter(Boolean).join('\n'));

  // 附件列表
  const listBox = blessed.box({
    parent: screen, top: 9, left: 0, width: '100%', height: '100%-13',
    border: { type: 'line' }, label: ' 我的打卡内容 ',
    scrollable: true, alwaysScroll: true, keys: true,
    tags: true, padding: { left: 1, right: 1 },
    style: { border: { fg: 'green' } },
  });

  const atts = (initial || []).slice();

  const TYPE_NAME = { 1: '照片', 2: '音频', 3: '视频', 4: '文件', 5: '文本' };

  function renderList() {
    if (!atts.length) {
      listBox.setContent('{gray-fg}  (空，按 A 添加文件 / T 添加文本){/gray-fg}');
    } else {
      const lines = atts.map(function (a, i) {
        const mark = i === sel ? '{black-fg}{yellow-bg} > {/yellow-bg}{/black-fg}' : '   ';
        let desc2;
        if (a.kind === 'text') {
          const t = a.text || '';
          desc2 = t.trim() ? '[文本] ' + t.slice(0, 40) : '[文本] (' + t.length + ' 个空白字符)';
        } else {
          desc2 = '[' + (TYPE_NAME[a.fileType] || '文件') + '] ' + (a.name || a.path || '');
        }
        return mark + ' ' + desc2;
      });
      listBox.setContent(lines.join('\n'));
    }
    // 不用 setScrollPerc：它内部 _scrollBottom 会遍历子元素算高度，
    // 在弹窗刚关闭的中间状态下有元素已 detach，触发
    // "Cannot read properties of null (reading 'itop')"。
    // 列表通常不满屏，直接 render 即可；满了再补 setScroll。
    if (atts.length > (listBox.height - 2)) {
      try { listBox.setScrollPerc(100); } catch (_) {}
    }
    screen.render();
  }

  const helpBar = blessed.box({
    parent: screen, bottom: 1, left: 0, width: '100%', height: 1,
    content: '  ↑↓ 选择   A 添加文件   T 添加文本   D 删除   Enter 提交   ESC 返回',
    style: { fg: 'black', bg: 'blue' },
  });
  const statusBar = blessed.box({
    parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
    content: '', tags: true,
    style: { fg: 'black', bg: 'blue' },
  });

  function status(msg, color) {
    statusBar.setContent('  ' + (msg || ''));
    statusBar.style.fg = color || 'black';
    screen.render();
  }

  // ── 添加文件（路径/链接，多个用空格分隔）──
  // 注意：showInputPopup 是整页（内部 clearScreen），不是覆盖层。
  // 确认后带着最新 atts 整页重绘本页。
  function promptAddFiles() {
    showInputPopup('添加打卡文件',
      '输入文件路径或链接（多个用空格分隔）:',
      function (input) {
        const items = String(input || '').trim().split(/\s+/).filter(Boolean);
        if (!items.length) { rerender(); return; }
        items.forEach(function (p) {
          atts.push({ kind: 'file', name: p.split('/').pop() || p, path: p, fileType: homework.clockFileTypeOf(p) });
        });
        rerender();
      },
      function () { rerender(); });
  }

  // ── 添加文本 ──
  function promptAddText() {
    showInputPopup('添加打卡文本', '输入打卡内容（如朗读感想）:',
      function (input) {
        // 不 trim：用户可以只打卡一个空格（输入了任何字符就算有效内容）
        const t = String(input || '');
        if (t.length) atts.push({ kind: 'text', text: t, fileType: 5 });
        rerender();
      },
      function () { rerender(); });
  }

  function deleteSelected() {
    if (!atts.length) return;
    atts.splice(sel, 1);
    if (sel >= atts.length) sel = Math.max(0, atts.length - 1);
    status('已删除，剩 ' + atts.length + ' 项');
    renderList();
  }

  function confirmSubmit() {
    if (!atts.length) {
      status('还没有添加任何打卡内容', 'red');
      return;
    }
    showConfirmDialog('提交打卡', [
      '将提交 ' + atts.length + ' 项打卡内容：',
    ].concat(atts.slice(0, 5).map(function (a) {
      if (a.kind !== 'text') return '  - ' + (a.name || a.path);
      const t = a.text || '';
      return '  - ' + (t.trim() ? '[文本] ' + t.slice(0, 30) : '[文本] (' + t.length + ' 个空白字符)');
    })).concat(atts.length > 5 ? ['  ...'] : []), function onYes() {
      cleanup();
      onSubmit(atts.slice());
    }, function onNo() {
      rerender();
    }, '确认提交', true);
  }

  function rerender() {
    // 整页重绘（showInputPopup 是整页弹窗，必须重建本页）
    showClockHomework(detail, atts, onSubmit, onCancel, sel);
  }

  function cleanup() {
    screen.removeListener('keypress', onKeypress);
  }

  function onKeypress(ch, key) {
    if (!key) return;
    const name = key.name;
    if (name === 'escape') { cleanup(); if (onCancel) onCancel(); return; }
    if (name === 'up')   { sel = Math.max(0, sel - 1); renderList(); return; }
    if (name === 'down') { sel = Math.min(Math.max(0, atts.length - 1), sel + 1); renderList(); return; }
    if (ch === 'a' || ch === 'A') { promptAddFiles(); return; }
    if (ch === 't' || ch === 'T') { promptAddText(); return; }
    if (ch === 'd' || ch === 'D') { deleteSelected(); return; }
    if (name === 'enter' || name === 'return') { if (enterGuard.ignore()) return; confirmSubmit(); return; }
  }
  screen.on('keypress', onKeypress);

  renderList();
  status('提示: 文件可填本地路径(自动上传)或链接; 文本用于朗读感想等');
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

  // 全流程共享的题目统计（由 showDetailPage 重新计算）
  let totalSupported = 0, totalManualJudge = 0, totalSkipped = 0;

  // ── 阶段1：详情页 ──────────────────────────────────────────

  function showDetailPage() {
    clearScreen();

    blessed.box({
      parent: screen, top: 0, left: 0, width: '100%', height: 1,
      content: '  语音作业详情',
      style: { fg: 'black', bg: 'cyan', bold: true },
    });

    const cats = speechDetail.hwSpokenCategoryList || [];
    totalSupported = 0; totalManualJudge = 0; totalSkipped = 0;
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
      content: totalSupported + totalManualJudge > 0
        ? '  Enter 逐题答题   S 一键提交   ESC 返回'
        : '  S 一键提交   ESC 返回',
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
      screen.unkey(['s', 'S-s'], bulkHandler);
      startAnswering();
    }
    function escHandler() {
      screen.unkey(['escape'], escHandler);
      screen.unkey(['enter'], enterHandler);
      screen.unkey(['s', 'S-s'], bulkHandler);
      if (onCancel) onCancel();
    }
    function bulkHandler() {
      screen.unkey(['enter'], enterHandler);
      screen.unkey(['escape'], escHandler);
      screen.unkey(['s', 'S-s'], bulkHandler);
      startBulkSubmit();
    }
    if (totalSupported + totalManualJudge > 0) {
      screen.key(['enter'], enterHandler);
      screen.key(['s', 'S-s'], bulkHandler);
    }
    screen.key(['escape'], escHandler);

    box.focus();
    screen.render();
  }

  // ── 阶段1.5：一键提交（只输入一次分数 + 正确率） ─────────────

  function startBulkSubmit() {
    showSpeechBulkSubmit(
      speechDetail,
      function (answers) { if (onSubmit) onSubmit(answers); },
      function () { showDetailPage(); }
    );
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

      const scoreInput = makeLineInput({
        top: promptTop + 1, left: 2, width: 18,
        placeholder: '默认 100',
        maxLen: 3,
        filter: function (ch) { return /^[0-9]$/.test(ch); },
      });

      blessed.box({
        parent: screen, bottom: 1, left: 0, width: '100%', height: 1,
        content: '  ← 上一题   → 下一题   Enter 下一步   ESC 退出答题',
        style: { fg: 'black', bg: 'blue' },
      });
      blessed.box({
        parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
        content: '  直接输入数字即可，留空按 100 分提交',
        style: { fg: 'black', bg: 'blue' },
      });

      function readScore() {
        const raw    = scoreInput.getValue().trim();
        const parsed = parseInt(raw, 10);
        // 留空 = 100；越界不再静默吞掉，原样保留交给服务端判断
        savedScores[qIdx] = raw === '' ? 100 : (isNaN(parsed) ? 100 : parsed);
      }

      function leftHandler() {
        cleanup();
        readScore();
        prevQuestion();
      }
      function rightHandler() {
        cleanup();
        readScore();
        nextQuestion();
      }
      function enterHandler() {
        cleanup();
        readScore();
        phase = 'audio';
        renderQuestion();
      }
      function escHandler() {
        cleanup();
        if (onCancel) onCancel();
      }
      function cleanup() {
        screen.removeListener('keypress', onKeypress);
      }

      // 本页自行接管 keypress，不再用 textbox（避开 grabKeys 导致的双 Enter）
      const enterGuard = makeEnterGuard();
      function onKeypress(ch, key) {
        if (!key) return;
        if (scoreInput.handleKey(ch, key)) return;
        if (key.name === 'left')  { leftHandler();  return; }
        if (key.name === 'right') { rightHandler(); return; }
        if (key.name === 'enter' || key.name === 'return') {
          if (enterGuard.ignore()) return;
          enterHandler();
          return;
        }
        if (key.name === 'escape') { escHandler(); return; }
      }
      screen.on('keypress', onKeypress);

      // 不预填 100，避免 "100" + 用户输入拼成 "10085"
      scoreInput.setValue('');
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
      const manual = isManualUpload();
      blessed.text({
        parent: screen, top: promptTop, left: 2,
        content: manual ? '录音文件链接 (留空=不上传):' : '录音文件路径 (留空=不上传):',
        style: { fg: 'white' },
      });

      const pathInput = makeLineInput({
        top: promptTop + 1, left: 2, width: Math.max(30, screen.width - 8),
        placeholder: manual ? '留空表示不上传录音，可填 http(s) 链接' : '留空表示不上传录音',
        maxLen: 300,
        filter: function (ch) { return ch >= ' ' && ch !== '\x7f'; },
      });

      // 「使用示例音频」按钮：Tab 聚焦到它，Enter/空格把本题的标准读音
      // 地址直接填进输入框（最终就按这个链接提交）
      const sampleUrl = homework.sampleAudioOf(q);
      let focusArea = 'input';   // 'input' | 'button'
      let ignoreEnterUntil = 0;  // 应用示例音频后短暂屏蔽回车，挡住同一次 \r 的二次派发

      const sampleBtn = blessed.box({
        parent: screen,
        top: promptTop + 3, left: 2,
        width: 22, height: 1,
        content: '',
        tags: true,
        style: { fg: 'black', bg: 'cyan' },
      });

      function renderSampleBtn() {
        const label = sampleUrl ? ' 使用示例音频 ' : ' 无示例音频 ';
        if (focusArea === 'button') {
          sampleBtn.setContent('{black-fg}{yellow-bg}{bold}' + label + '{/bold}{/yellow-bg}{/black-fg}');
        } else {
          sampleBtn.setContent('{black-fg}{cyan-bg}' + label + '{/cyan-bg}{/black-fg}');
        }
        screen.render();
      }

      function applySample() {
        if (!sampleUrl) return;
        pathInput.setValue(sampleUrl);
        pathInput.focus();
        focusArea = 'input';
        // blessed 会把同一个 \r 派发成 enter + return 两次；第二次进来时
        // 焦点已回到输入框，会被当成「下一题」直接跳走。这里挡住 300ms。
        ignoreEnterUntil = Date.now() + 300;
        renderSampleBtn();
      }

      blessed.box({
        parent: screen, bottom: 1, left: 0, width: '100%', height: 1,
        content: '  Tab 切到按钮   ← 返回分数页   → 下一题   Enter 下一题   ESC 返回',
        style: { fg: 'black', bg: 'blue' },
      });
      blessed.box({
        parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
        content: '  留空则不带录音提交；示例音频会把标准读音链接填入输入框',
        style: { fg: 'black', bg: 'blue' },
      });

      function savePath() {
        savedAudioPaths[qIdx] = pathInput.getValue().trim() || null;
      }

      function leftHandler() {
        cleanup();
        phase = 'score';
        renderQuestion();
      }
      function escHandler() {
        // 文案说「返回分数页」，行为也保持一致
        cleanup();
        phase = 'score';
        renderQuestion();
      }
      function rightHandler() {
        cleanup();
        savePath();
        nextQuestion();
      }
      function enterHandler() {
        cleanup();
        savePath();
        nextQuestion();
      }
      function cleanup() {
        screen.removeListener('keypress', onKeypress);
      }

      const enterGuard = makeEnterGuard();
      function onKeypress(ch, key) {
        if (!key) return;

        if (key.name === 'tab') {
          focusArea = focusArea === 'input' ? 'button' : 'input';
          renderSampleBtn();
          return;
        }
        if (focusArea === 'button') {
          if (key.name === 'enter' || key.name === 'return' || key.name === 'space') {
            if (enterGuard.ignore()) return;
            applySample();
            return;
          }
          if (key.name === 'escape') { escHandler(); return; }
          if (key.name === 'left')   { leftHandler();  return; }
          if (key.name === 'right')  { rightHandler(); return; }
          return;
        }

        if (pathInput.handleKey(ch, key)) return;
        if (key.name === 'left')   { leftHandler();  return; }
        if (key.name === 'escape') { escHandler();   return; }
        if (key.name === 'right')  { rightHandler(); return; }
        if (key.name === 'enter' || key.name === 'return') {
          if (Date.now() < ignoreEnterUntil) return;
          if (enterGuard.ignore()) return;
          enterHandler();
          return;
        }
      }
      screen.on('keypress', onKeypress);

      pathInput.setValue(savedAudioPaths[qIdx] || '');
      pathInput.focus();
      renderSampleBtn();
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

      const W = 40;

      // 标题写进列表的 label，避免两个控件都 top:'center' 互相盖住
      const confirmList = blessed.list({
        parent: screen,
        top: 'center',
        left: 'center',
        width: W,
        height: 7,
        border: { type: 'line' },
        label: ' 全部 ' + n + ' 题已填写，确认提交？ ',
        keys: true,
        vi: false,
        mouse: true,
        items: [
          '  [Y] 确认提交  ',
          '  [N] 返回修改  ',
        ],
        style: {
          border: { fg: 'cyan' },
          selected: { fg: 'black', bg: 'cyan', bold: true },
          item: { fg: 'white' },
        },
      });

      blessed.box({
        parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
        content: '  ↑↓ 选择   Enter 确认   ESC 返回修改',
        style: { fg: 'black', bg: 'blue' },
      });

      function escHandler() {
        screen.unkey(['escape'], escHandler);
        renderQuestion();
      }

      confirmList.on('select', function (item, index) {
        screen.unkey(['escape'], escHandler);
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
// showSpeechBulkSubmit
// ─────────────────────────────────────────────

/**
 * 语音作业「一键提交」完整流程（独立入口，不经过详情页）：
 *
 *   1. 汇总题目 → 显示统计
 *   2. 只让用户输入一次「分数」+「正确率」
 *   3. 提交前确认页
 *   4. 回调 onSubmit(answers)
 *
 * @param {object}   speechDetail - getSpeechHomeworkDetail 返回值
 * @param {function} onSubmit(answers)
 * @param {function} onCancel
 */
function showSpeechBulkSubmit(speechDetail, onSubmit, onCancel, prepareAudio) {
  if (!speechDetail) { if (onCancel) onCancel(); return; }

  const stats = homework.summarizeSpokenQuestions(speechDetail);

  if (stats.total === 0) {
    showNotification('本作业无可提交题目', 'error');
    if (onCancel) onCancel();
    return;
  }
  if (stats.scored + stats.judged === 0) {
    showNotification('本作业题目类型暂不支持自动提交', 'error');
    if (onCancel) onCancel();
    return;
  }

  function askParams() {
    showSpokenBulkInput(
      {
        title:   speechDetail.title,
        scored:  stats.scored,
        judged:  stats.judged,
        skipped: stats.skipped,
      },
      function (vals) {
        // 用户填了录音：先交给调用方解析成可直接提交的地址
        // （手动模式原样返回链接；自动模式先把本地文件传上去）
        function buildAndConfirm(audioPath, useSample) {
          const built = homework.buildBulkSpokenAnswers(speechDetail, {
            score:          vals.score,
            accuracyRate:   vals.accuracyRate,
            audioPath:      audioPath || null,
            useSampleAudio: !!useSample,
          });
          confirmAndSubmit(built, vals, audioPath, !!useSample);
        }

        // 示例音频：每题用自己的标准读音，不需要上传也不需要填录音
        if (vals.useSampleAudio) { buildAndConfirm(null, true); return; }

        if (vals.audioPath && prepareAudio) {
          Promise.resolve(prepareAudio(vals.audioPath)).then(function (resolved) {
            if (!resolved) return;      // 解析失败：停在输入页让用户改
            buildAndConfirm(resolved, false);
          }).catch(function () {});
          return;
        }
        buildAndConfirm(vals.audioPath || null, false);
      },
      function () {
        if (onCancel) onCancel();
      }
    );
  }

  function confirmAndSubmit(built, vals, audioPath, useSample) {
    clearScreen();

    const st = built.stats;
    const W  = 68;

    blessed.box({
      parent: screen, top: 0, left: 0, width: '100%', height: 1,
      content: '  一键提交 · 确认',
      style: { fg: 'black', bg: 'yellow', bold: true },
    });

    const lines = [];
    lines.push('{bold}作业:{/bold}  ' + (speechDetail.title || ''));
    lines.push('');
    const scoreOOR = (st.score < 0 || st.score > 100);
    if (st.scored > 0) {
      lines.push('{bold}计分/朗读题:{/bold}  ' + st.scored + ' 题  →  全部 {bold}' +
        (scoreOOR ? '{yellow-fg}' : '') + st.score +
        (scoreOOR ? '{/yellow-fg} {red-fg}(超出 0-100，服务端可能拒收){/red-fg}' : '') +
        '{/bold} 分');
    }
    if (st.judged > 0) {
      lines.push('{bold}判对错题:{/bold}  ' + st.judged + ' 题  →  ' +
        '{green-fg}对 ' + st.correct + '{/green-fg} / {red-fg}错 ' + st.wrong + '{/red-fg}' +
        '   (正确率 ' + Math.round(st.rate * 100) + '%)');
    } else {
      lines.push('{bold}判对错题:{/bold}  无');
    }
    if (st.total === 0) lines.push('{red-fg}没有可提交的题目{/red-fg}');
    if (useSample) {
      lines.push('{bold}录音附件:{/bold}  {green-fg}每题使用自己的示例音频{/green-fg}');
    } else if (audioPath) {
      lines.push('{bold}录音附件:{/bold}  全部朗读/跟读题共用同一个  ' + audioPath);
    } else {
      lines.push('{bold}录音附件:{/bold}  {gray-fg}不附带{/gray-fg}');
    }
    const durText = ((vals && vals.durationText) || '').trim();
    lines.push('{bold}作答用时:{/bold}  ' + (durText ? durText + ' 秒' : '随机 60-120 秒'));
    lines.push('{bold}合计提交:{/bold}  ' + st.total + ' 题');

    blessed.box({
      parent: screen, top: 2, left: 1, width: '100%-2', height: 12,
      border: { type: 'line' },
      label: ' 即将提交 ',
      tags: true,
      content: lines.join('\n'),
      style: { border: { fg: 'yellow' } },
    });

    const list = blessed.list({
      parent: screen, top: 14, left: 1, width: '100%-2', height: 6,
      border: { type: 'line' },
      label: ' 操作 ',
      keys: true, vi: false, mouse: true,
      items: [
        '  [Y] 确认提交  ',
        '  [E] 重新输入分数/正确率  ',
        '  [N] 取消  ',
      ],
      style: {
        border: { fg: 'yellow' },
        selected: { fg: 'black', bg: 'yellow', bold: true },
        item: { fg: 'white' },
      },
    });

    const handlers = {};

    handlers.esc = function () {
      screen.unkey(['escape'], handlers.esc);
      if (onCancel) onCancel();
    };

    list.on('select', function (item, index) {
      screen.unkey(['escape'], handlers.esc);
      if (index === 0) {
        if (onSubmit) onSubmit(built.answers, vals);
      } else if (index === 1) {
        askParams();
      } else {
        if (onCancel) onCancel();
      }
    });

    screen.key(['escape'], handlers.esc);
    list.select(0);
    list.focus();
    screen.render();
  }

  askParams();
}

// ─────────────────────────────────────────────
// showSpokenBulkInput
// ─────────────────────────────────────────────

/**
 * 一键提交参数输入页：一次输入「计分题分数」和「判对错题正确率」。
 *
 * 不使用 blessed textbox —— 它依赖 grabKeys/focus 轮转，在自绘页面里
 * 焦点会被 rewindFocus 抢走，输入不可靠。这里直接接管 keypress，
 * 自己维护两个输入缓冲区，行为完全确定。
 *
 * 分数不做 0-100 的硬校验：只要是个整数就接受。越界（>100 或 <0）
 * 时弹出警告，确认后才继续提交 —— 服务端可能拒收，但决定权在用户。
 *
 * @param {object}   info     - { title, scored, judged, skipped }
 * @param {function} onConfirm({ score, accuracyRate, scoreOutOfRange })
 *                            accuracyRate 为 0-1；score 为原始输入整数
 * @param {function} onCancel
 */
function showSpokenBulkInput(info, onConfirm, onCancel) {
  clearScreen();
  // 本页自行接管 keypress，清掉残留焦点，避免旧控件的输入逻辑干扰
  screen.focused = null;
  info = info || {};

  const scored  = info.scored  || 0;
  const judged  = info.judged  || 0;
  const skipped = info.skipped || 0;
  const batchCount = info.batchCount || 0;      // >0 = 批量模式（题目数未知）
  const isBatch    = batchCount > 0;

  const W = 64;
  const HAS_JUDGE = isBatch || judged > 0;

  // 输入状态：field = 'score' | 'rate'
  let field      = 'score';
  let scoreBuf   = '';
  let rateBuf    = '';
  let audioBuf   = '';        // 录音文件路径/链接：所有朗读题共用同一个
  let durBuf     = '';        // 作答用时：留空=随机 60-120；"90"=固定；"60-120"=区间随机
  let useSample  = false;     // 使用示例音频：每题提交自己的标准读音
  let hintMsg    = '';
  let hintKind   = 'error';   // 'error' | 'warn'
  // 初始化为当前时间：从上一页按 Enter 进入本页时，同一个 \r 会被
  // blessed 派发两次（enter + return），第二次会漏进来，这里直接挡掉
  let lastEnterAt = Date.now();
  let confirming  = false;

  blessed.box({
    parent: screen, top: 0, left: 0, width: '100%', height: 1,
    content: (isBatch ? '  批量提交 · ' : '  一键提交 · ') + (info.title || '语音作业'),
    style: { fg: 'black', bg: 'cyan', bold: true },
  });

  const wrap = blessed.box({
    parent: screen,
    top: 'center', left: 'center',
    width: W, height: 22,
    border: { type: 'line' },
    label: isBatch ? ' 批量提交 ' : ' 一键提交 ',
    tags: true,
    style: { border: { fg: 'yellow' } },
  });

  const summaryLines = isBatch
    ? [
        '{bold}将对 {/bold}{bold}{green-fg}' + batchCount + '{/green-fg}{/bold}{bold} 份新语音作业自动提交{/bold}',
        '  {green-fg}-{/green-fg} 每份的计分/朗读题  →  统一填入分数',
        '  {yellow-fg}-{/yellow-fg} 每份的判对错题    →  按正确率自动判对/错',
        '',
        '{gray-fg}  两份作业的题目构成可能不同，同一组参数逐份套用{/gray-fg}',
      ].join('\n')
    : [
        '{bold}自动作答 {/bold}' + (scored + judged) + ' 题：',
        '  {green-fg}-{/green-fg} 计分/朗读题  {bold}' + scored + '{/bold} 题  →  统一填入分数',
        '  {yellow-fg}-{/yellow-fg} 判对错题    {bold}' + judged + '{/bold} 题  →  按正确率自动判对/错',
        skipped > 0 ? '  {red-fg}-{/red-fg} 不支持题    ' + skipped + ' 题  →  跳过' : '',
      ].filter(Boolean).join('\n');

  blessed.box({
    parent: wrap, top: 1, left: 2, width: W - 6, height: isBatch ? 5 : 4,
    content: summaryLines, tags: true,
    style: { fg: 'white' },
  });

  // 字段行（内容动态刷新）
  const scoreLine = blessed.box({
    parent: wrap, top: 7, left: 2, width: W - 6, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });
  const rateLine = blessed.box({
    parent: wrap, top: 9, left: 2, width: W - 6, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });
  const audioLine = blessed.box({
    parent: wrap, top: 11, left: 2, width: W - 6, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });
  const sampleLine = blessed.box({
    parent: wrap, top: 13, left: 2, width: W - 6, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });
  const durLine = blessed.box({
    parent: wrap, top: 15, left: 2, width: W - 6, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });
  const hintLine = blessed.box({
    parent: wrap, top: 17, left: 2, width: W - 6, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });
  const preview = blessed.box({
    parent: wrap, top: 19, left: 2, width: W - 6, height: 1,
    content: '', tags: true, style: { fg: 'cyan' },
  });

  blessed.box({
    parent: screen, bottom: 1, left: 0, width: '100%', height: 1,
    content: '  Tab 切换字段   Enter 下一步 / 提交   ←→ 开关示例音频   Backspace 删除   ESC 取消',
    style: { fg: 'black', bg: 'blue' },
  });
  blessed.box({
    parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
    content: isBatch
      ? '  示例音频=每题提交自己的标准读音；开启后忽略录音字段'
      : '  示例音频=每题提交自己的标准读音；开启后忽略录音字段',
    style: { fg: 'black', bg: 'blue' },
  });

  /** 分数：任意整数（含负数）→ 数字；空 → null；非法 → NaN 用 isScoreParsed 判断 */
  function scoreNum() {
    if (scoreBuf === '' || scoreBuf === '-') return null;
    const v = parseInt(scoreBuf, 10);
    return isNaN(v) ? null : v;
  }
  function scoreInvalid() {
    return scoreBuf !== '' && scoreBuf !== '-' && scoreNum() === null;
  }
  function scoreOut() {
    const v = scoreNum();
    return v !== null && (v < 0 || v > 100);
  }
  function rateVal() {
    if (rateBuf === '') return null;
    const v = parseFloat(rateBuf);
    if (isNaN(v) || v < 0 || v > 100) return null;
    return v / 100;
  }

  function render() {
    const cursorBg = '{black-bg}{white-fg} ';

    // 分数行
    const scoreText = '计分题分数 (任意整数):  ';
    if (field === 'score') {
      scoreLine.setContent(
        scoreText + cursorBg + (scoreBuf || '') + ' {/white-fg}{/black-bg}' +
        (scoreBuf === '' ? ' {gray-fg}默认 100{/gray-fg}' : '')
      );
    } else {
      scoreLine.setContent(
        scoreText + (scoreOut() ? '{yellow-fg}' : '{gray-fg}') +
        (scoreBuf === '' ? '默认 100' : scoreBuf) +
        (scoreOut() ? '{/yellow-fg}' : '{/gray-fg}')
      );
    }

    // 正确率行
    if (!HAS_JUDGE) {
      rateLine.setContent('判断题正确率 (%):  {gray-fg}本作业无判对错题目，忽略{/gray-fg}');
    } else if (field === 'rate') {
      rateLine.setContent(
        '判断题正确率 (%):  ' + cursorBg + (rateBuf || '') + ' {/white-fg}{/black-bg}' +
        (rateBuf === '' ? ' {gray-fg}默认 100{/gray-fg}' : '')
      );
    } else {
      rateLine.setContent(
        '判断题正确率 (%):  {gray-fg}' + (rateBuf === '' ? '默认 100' : rateBuf) + '{/gray-fg}'
      );
    }

    // 示例音频开关行
    const sampleLabel = '示例音频 (每题用自己的):  ';
    const onOff = useSample ? '{green-fg}< 开启 >{/green-fg}' : '{gray-fg}< 关闭 >{/gray-fg}';
    if (field === 'sample') {
      sampleLine.setContent(sampleLabel + cursorBg + (useSample ? '开启' : '关闭') + ' {/white-fg}{/black-bg}');
    } else {
      sampleLine.setContent(sampleLabel + onOff);
    }

    // 录音行
    const audioLabel = isManualUpload()
      ? '录音文件链接 (留空=不附带):  '
      : '录音文件路径 (留空=不附带):  ';
    if (useSample) {
      audioLine.setContent(audioLabel + '{gray-fg}已使用示例音频，忽略此字段{/gray-fg}');
    } else if (field === 'audio') {
      audioLine.setContent(
        audioLabel + cursorBg + (audioBuf || '') + ' {/white-fg}{/black-bg}' +
        (audioBuf === '' ? ' {gray-fg}不附带录音{/gray-fg}' : '')
      );
    } else {
      audioLine.setContent(
        audioLabel + '{gray-fg}' + (audioBuf === '' ? '不附带录音' : audioBuf) + '{/gray-fg}'
      );
    }

    // 作答用时行
    const durLabel = '作答用时 (秒/区间):  ';
    if (field === 'duration') {
      durLine.setContent(
        durLabel + cursorBg + (durBuf || '') + ' {/white-fg}{/black-bg}' +
        (durBuf === '' ? ' {gray-fg}默认随机 60-120{/gray-fg}' : '')
      );
    } else {
      durLine.setContent(
        durLabel + '{gray-fg}' + (durBuf === '' ? '随机 60-120' : durBuf) + '{/gray-fg}'
      );
    }

    // 提示行
    if (hintMsg) {
      hintLine.setContent('  ' + (hintKind === 'warn' ? '{yellow-fg}' : '{red-fg}') +
        hintMsg + (hintKind === 'warn' ? '{/yellow-fg}' : '{/red-fg}'));
    } else {
      hintLine.setContent('');
    }

    // 预览
    const s = scoreNum();
    const r = rateVal();
    const parts = [];
    if (isBatch) {
      const sc = s === null ? 100 : s;
      parts.push('{bold}' + batchCount + '{/bold} 份 → 每份计分题 ' + sc + ' 分' +
        (sc < 0 || sc > 100 ? ' {yellow-fg}(越界){/yellow-fg}' : ''));
      const rate = r === null ? 1 : r;
      parts.push('判对率 {green-fg}' + Math.round(rate * 100) + '%{/green-fg}');
      preview.setContent('  {bold}预览:{/bold} ' + parts.join('   '));
      screen.render();
      return;
    }
    if (scored > 0) {
      parts.push(scored + ' 题 → ' + (s === null ? 100 : s) + ' 分' +
        (s !== null && (s < 0 || s > 100) ? ' {yellow-fg}(越界){/yellow-fg}' : ''));
    }
    if (HAS_JUDGE) {
      const rate = r === null ? 1 : r;
      const ok = Math.round(judged * rate);
      parts.push('判对 {green-fg}' + ok + '{/green-fg} / 判错 {red-fg}' + (judged - ok) + '{/red-fg}');
    }
    preview.setContent(parts.length ? '  {bold}预览:{/bold} ' + parts.join('   ') : '');

    screen.render();
  }

  // ── 越界确认弹窗 ──────────────────────────────────────────

  function askForceContinue() {
    confirming = true;
    const v = scoreNum();

    const overlay = blessed.box({
      parent: screen,
      top: 'center', left: 'center',
      width: 64, height: 14,
      border: { type: 'line' },
      label: ' 分数超出常规范围 ',
      tags: true,
      style: { border: { fg: 'yellow' } },
    });

    const body = [
      '',
      '  你输入的分数是  {bold}{yellow-fg}' + v + '{/yellow-fg}{/bold}',
      '',
      '  超出常规范围 {bold}0 - 100{/bold}，',
      '  服务端很可能校验失败并返回错误。',
      '',
      '  是否强制继续提交？',
    ].join('\n');

    blessed.box({
      parent: overlay, top: 0, left: 1, width: 60, height: 8,
      content: body, tags: true, style: { fg: 'white' },
    });

    const bar = blessed.box({
      parent: overlay, top: 9, left: 1, width: 60, height: 1,
      content: '', tags: true, style: { fg: 'white' },
    });

    const help = blessed.box({
      parent: overlay, top: 11, left: 1, width: 60, height: 1,
      content: '  Tab 切换   Enter 确认   ESC 返回修改',
      tags: true, style: { fg: 'gray' },
    });

    let pick = 0;             // 0 = 返回修改，1 = 强制继续
    const labels = ['返回修改', '强制继续，风险自担'];
    // 打开弹窗的那次回车会继续冒泡到这里，先屏蔽一小段时间
    let lastActAt = Date.now();

    function renderBar() {
      const parts = labels.map(function (l, i) {
        return i === pick
          ? ' {black-bg}{yellow-fg}{bold} ' + l + ' {/bold}{/yellow-fg}{/black-bg} '
          : '   ' + l + '   ';
      });
      bar.setContent('{center}' + parts.join('') + '{/center}');
      screen.render();
    }

    function close() {
      overlay.detach();
      confirming = false;
      screen.focused = null;
      screen.removeListener('keypress', onKey);
      // 吃掉关闭弹窗那次回车残留的重复事件（blessed 会把 \r 派发两次）
      lastEnterAt = Date.now();
    }

    function onKey(ch, key) {
      if (!key || !confirming) return;
      const now = Date.now();
      if (now - lastActAt < 120) return;

      const name = key.name;

      if (name === 'tab' || name === 'left' || name === 'right') {
        lastActAt = now;
        pick = pick === 0 ? 1 : 0;
        renderBar();
        return;
      }
      if (name === 'escape') {
        lastActAt = now;
        close();
        field = 'score';
        hintMsg = '已取消，请修改分数';
        hintKind = 'warn';
        render();
        return;
      }
      if (name === 'enter' || name === 'return') {
        lastActAt = now;
        if (pick === 1) {
          close();
          doSubmit();
        } else {
          close();
          field = 'score';
          hintMsg = '已取消，请修改分数';
          hintKind = 'warn';
          render();
        }
      }
    }

    screen.on('keypress', onKey);
    renderBar();
  }

  // ── 提交 ──────────────────────────────────────────────────

  function doSubmit() {
    screen.removeListener('keypress', keyHandlers.keypress);
    const s = scoreNum();
    const out = {
      score:          s === null ? 100 : s,
      accuracyRate:   (HAS_JUDGE && rateVal() !== null) ? rateVal() : 1,
      scoreOutOfRange: (s !== null && (s < 0 || s > 100)),
      batch:           isBatch,
      useSampleAudio:  useSample,
      audioPath:       useSample ? null : (audioBuf.trim() || null),
      durationText:    durBuf.trim(),
    };
    if (onConfirm) onConfirm(out);
  }

  function finish() {
    // 非法（根本不是数字）才拦，范围不拦
    if (scoreInvalid()) {
      field = 'score';
      scoreBuf = '';
      hintMsg = '请输入整数（可带负号）';
      hintKind = 'error';
      render();
      return;
    }
    if (HAS_JUDGE && rateBuf !== '' && rateVal() === null) {
      field = 'rate';
      rateBuf = '';
      hintMsg = '正确率必须是 0-100 的数字';
      hintKind = 'error';
      render();
      return;
    }
    if (scoreOut()) {
      askForceContinue();
      return;
    }
    doSubmit();
  }

  const keyHandlers = {};

  keyHandlers.keypress = function (ch, key) {
    if (!key) return;
    const name = key.name;
    if (confirming) return;   // 弹窗期间由 list 自己处理

    if (name === 'tab') {
      const order = HAS_JUDGE
        ? ['score', 'rate', 'audio', 'sample', 'duration']
        : ['score', 'audio', 'sample', 'duration'];
      const i = order.indexOf(field);
      field = order[(i + 1) % order.length];
      hintMsg = '';
      render();
      return;
    }
    if (name === 'escape') {
      keyHandlers.escape();
      return;
    }
    if (name === 'enter' || name === 'return') {
      // 同一个 \r 会被 blessed 派发两次（enter + return），去重
      const now = Date.now();
      if (now - lastEnterAt < 120) return;
      lastEnterAt = now;
      if (field === 'score' && HAS_JUDGE) {
        if (scoreInvalid()) {
          scoreBuf = '';
          hintMsg = '请输入整数（可带负号）';
          hintKind = 'error';
          render();
          return;
        }
        hintMsg = '';
        field = 'rate';
        render();
        return;
      }
      if (field === 'rate') {
        if (rateBuf !== '' && rateVal() === null) {
          rateBuf = '';
          hintMsg = '正确率必须是 0-100 的数字';
          hintKind = 'error';
          render();
          return;
        }
        hintMsg = '';
        field = 'audio';
        render();
        return;
      }
      if (field === 'audio') {
        hintMsg = '';
        field = 'sample';
        render();
        return;
      }
      if (field === 'sample') {
        hintMsg = '';
        field = 'duration';
        render();
        return;
      }
      finish();
      return;
    }
    // 作答用时：数字或 a-b 区间
    if (field === 'duration') {
      if (name === 'backspace') {
        durBuf = durBuf.slice(0, -1);
        hintMsg = '';
        render();
        return;
      }
      if (ch && /^[0-9-]$/.test(ch)) {
        if (durBuf.length >= 9) return;
        if (ch === '-' && (durBuf.includes('-') || durBuf === '')) return;
        durBuf += ch;
        hintMsg = '';
        render();
      }
      return;
    }

    // 示例音频字段：←→ / 空格 开关（Enter 仍是「下一步」）
    if (field === 'sample') {
      if (name === 'left' || name === 'right' || name === 'space') {
        useSample = !useSample;
        hintMsg = '';
        render();
      }
      return;
    }

    if (name === 'backspace') {
      if (field === 'score')      { scoreBuf = scoreBuf.slice(0, -1); }
      else if (field === 'rate')  { rateBuf  = rateBuf.slice(0, -1);  }
      else                        { audioBuf = audioBuf.slice(0, -1); }
      hintMsg = '';
      render();
      return;
    }

    // 录音字段：任意可打印字符
    if (field === 'audio') {
      if (ch && ch >= ' ' && ch !== '\x7f') {
        if (audioBuf.length >= 200) return;
        audioBuf += ch;
        hintMsg = '';
        render();
      }
      return;
    }

    // 数字 / 负号 / 小数点
    if (ch && /^[0-9.\-]$/.test(ch)) {
      if (field === 'score') {
        if (ch === '.') return;                       // 分数只要整数
        if (ch === '-') {
          // 负号只能在开头，且只出现一次
          if (scoreBuf !== '') return;
          scoreBuf = '-';
          hintMsg = '';
          render();
          return;
        }
        if (scoreBuf.length >= 6) return;             // 支持 -99999
        scoreBuf += ch;
        hintMsg = '';
        if (scoreOut()) {
          hintMsg = '! 分数 ' + scoreNum() + ' 超出 0-100，继续将需要确认';
          hintKind = 'warn';
        }
      } else {
        if (ch === '-') return;                       // 正确率不允许负数
        if (ch === '.' && rateBuf.includes('.')) return;
        if (rateBuf.length >= 4) return;
        rateBuf += ch;
        hintMsg = '';
      }
      render();
    }
  };

  keyHandlers.escape = function () {
    screen.removeListener('keypress', keyHandlers.keypress);
    if (onCancel) onCancel();
  };

  screen.on('keypress', keyHandlers.keypress);

  render();
}

// ─────────────────────────────────────────────
// showFetchProgress
// ─────────────────────────────────────────────

/**
 * 「获取全部作业」进度页。
 *
 * 显示：进度条 / 已获取页数 / 剩余页数 / 已收集作业数。
 *
 * 用法：
 *   const p = ui.showFetchProgress();
 *   p.update({ pagesFetched, totalPages, remaining, items });
 *   p.done();   // 或直接切到下一页
 *
 * @returns {{update:function, done:function}}
 */
function showFetchProgress() {
  clearScreen();
  screen.focused = null;

  blessed.box({
    parent: screen, top: 0, left: 0, width: '100%', height: 1,
    content: '  批量提交 · 获取待完成作业',
    style: { fg: 'black', bg: 'cyan', bold: true },
  });

  const box = blessed.box({
    parent: screen,
    top: 'center', left: 'center',
    width: 70, height: 10,
    border: { type: 'line' },
    label: ' 正在获取待完成作业 ',
    tags: true,
    style: { border: { fg: 'cyan' } },
  });

  const barLine = blessed.box({
    parent: box, top: 1, left: 2, width: 66, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });

  const pageLine = blessed.box({
    parent: box, top: 3, left: 2, width: 66, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });

  const itemLine = blessed.box({
    parent: box, top: 5, left: 2, width: 66, height: 1,
    content: '', tags: true, style: { fg: 'cyan' },
  });

  blessed.box({
    parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
    content: '  自动翻页中，请稍候…',
    style: { fg: 'black', bg: 'blue' },
  });

  const BAR_W = 54;

  function drawBar(done, total) {
    if (!total) {
      // 总页数未知：显示流动的点
      return '{cyan-fg}' + '▌' + '░'.repeat(BAR_W - 1) + '{/cyan-fg}' + '  …';
    }
    const ratio  = total > 0 ? done / total : 0;
    const filled = Math.min(BAR_W, Math.round(BAR_W * ratio));
    const empty  = BAR_W - filled;
    const pct    = Math.round(ratio * 100);
    return '{cyan-fg}' + '█'.repeat(filled) + '{/cyan-fg}' +
           '{gray-fg}' + '░'.repeat(empty) + '{/gray-fg}' + ' ' + pct + '%';
  }

  function render(st) {
    const fetched = st.pagesFetched || 0;
    const total   = st.totalPages;          // null = 未知
    const remain  = st.remaining;           // null = 未知
    const items   = st.items || 0;

    barLine.setContent('  ' + drawBar(fetched, total));

    if (total) {
      pageLine.setContent(
        '  已获取 {bold}{cyan-fg}' + fetched + '{/cyan-fg}{/bold} / ' + total + ' 页' +
        '    剩余 {bold}{yellow-fg}' + remain + '{/yellow-fg}{/bold} 页'
      );
    } else {
      pageLine.setContent(
        '  已获取 {bold}{cyan-fg}' + fetched + '{/cyan-fg}{/bold} 页' +
        '    正在探测总页数…'
      );
    }

    itemLine.setContent('  已收集作业  {bold}' + items + '{/bold} 份');
    screen.render();
  }

  render({ pagesFetched: 0, totalPages: null, remaining: null, items: 0 });

  return {
    update: function (st) { render(st || {}); },
    done:   function () { /* 保持画面，由后续页面接管 */ },
  };
}

// ─────────────────────────────────────────────
// showBatchSpeechSelect
// ─────────────────────────────────────────────

/**
 * 批量提交 · 作业勾选页
 *
 * 列出所有「新语音」(hwType=110) 作业，默认全选，空格可取消单项。
 *
 * @param {Array}    items    - 作业对象数组
 * @param {function} onConfirm(selectedItems)
 * @param {function} onCancel
 */
function showBatchSpeechSelect(items, onConfirm, onCancel) {
  clearScreen();
  items = items || [];

  const selected = items.map(function () { return true; });

  blessed.box({
    parent: screen, top: 0, left: 0, width: '100%', height: 1,
    content: '  批量提交 · 新语音作业',
    style: { fg: 'black', bg: 'cyan', bold: true },
  });

  const infoBar = blessed.box({
    parent: screen, top: 1, left: 0, width: '100%', height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });

  const list = blessed.list({
    parent: screen,
    top: 3, left: 1,
    width: '100%-2', height: '100%-6',
    border: { type: 'line' },
    label: ' 选择要提交的作业 ',
    keys: true, vi: false, mouse: true,
    items: [],
    style: {
      border: { fg: 'cyan' },
      selected: { fg: 'black', bg: 'cyan', bold: true },
      item: { fg: 'white' },
    },
  });

  blessed.box({
    parent: screen, bottom: 1, left: 0, width: '100%', height: 1,
    content: '  ↑↓ 移动   空格 勾选/取消   A 全选   N 全不选   Enter 开始批量提交   ESC 返回',
    style: { fg: 'black', bg: 'blue' },
  });

  function selectedCount() {
    return selected.filter(Boolean).length;
  }

  // 每行的标题列宽按终端宽度算，避免长标题顶破右边框
  function rowTitleWidth() {
    const W = screen.width || 80;
    // '[✓] ' + 标题 + ' | ' + 科目(8) + ' | ' + 时间(16) + 边框/缩进
    return Math.max(10, W - 2 - 4 - 3 - 8 - 3 - 16 - 2);
  }

  function buildRow(hw, i) {
    // blessed 的 list item 不解析 tags，这里用纯文本符号
    const mark = selected[i] ? '[x]' : '[ ]';
    const title = padEnd(hw.title || '(无标题)', rowTitleWidth());
    const subj  = padEnd(hw.subject || '', 8);
    const dl    = homework.formatDeadlineTime(hw.deadline);
    return mark + ' ' + title + ' | ' + subj + ' | ' + dl;
  }

  function refreshInfo() {
    infoBar.setContent(
      '  共 {bold}' + items.length + '{/bold} 份新语音作业，已选 ' +
      '{bold}{green-fg}' + selectedCount() + '{/green-fg}{/bold} 份'
    );
  }

  let listPopulated = false;

  /**
   * 重绘全部行。
   *
   * 首次调用必须 setItems（此时 this.items 还是空的，直接 setItem 会崩）；
   * 之后只逐条 setItem —— setItems 会把滚动位置重置到顶部，
   * 用户勾选第 20 项后画面会跳回第 1 项。
   */
  function refreshAll() {
    const cur = list.selected || 0;
    const rows = items.map(buildRow);

    if (!listPopulated) {
      list.setItems(rows);
      listPopulated = true;
    } else {
      for (let i = 0; i < rows.length; i++) {
        list.setItem(i, rows[i]);
      }
    }

    list.select(Math.min(cur, items.length - 1));
    refreshInfo();
    screen.render();
  }

  /** 只更新某一行（勾选时用），滚动位置完全不动 */
  function refreshRow(i) {
    list.setItem(i, buildRow(items[i], i));
    refreshInfo();
    screen.render();
  }

  const handlers = {};

  handlers.space = function () {
    const i = list.selected;
    if (i === undefined || i === null || i < 0 || i >= items.length) return;
    selected[i] = !selected[i];
    refreshRow(i);        // 只改这一行，滚动位置不动
  };
  handlers.all = function () {
    selected.fill(true);
    refreshAll();
  };
  handlers.none = function () {
    selected.fill(false);
    refreshAll();
  };
  handlers.enter = function () {
    const picked = items.filter(function (_, i) { return selected[i]; });
    if (picked.length === 0) {
      showNotification('请至少选择一份作业', 'error');
      return;
    }
    cleanup();
    if (onConfirm) onConfirm(picked);
  };
  handlers.escape = function () {
    cleanup();
    if (onCancel) onCancel();
  };

  function cleanup() {
    list.unkey(['space'], handlers.space);
    list.unkey(['a', 'S-a'], handlers.all);
    list.unkey(['n', 'S-n'], handlers.none);
    list.unkey(['enter'], handlers.enter);
    screen.unkey(['escape'], handlers.escape);
  }

  list.key(['space'], handlers.space);
  list.key(['a', 'S-a'], handlers.all);
  list.key(['n', 'S-n'], handlers.none);
  list.key(['enter'], handlers.enter);
  screen.key(['escape'], handlers.escape);

  refreshAll();
  list.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showBatchConfirm
// ─────────────────────────────────────────────

/**
 * 批量提交 · 最终确认页
 *
 * 单份一键提交有确认页，批量原来没有 —— 参数页按 Enter 就直接开始
 * 提交 N 份作业，中途无法中断。这里补上。
 *
 * @param {number}   count     - 作业份数
 * @param {object}   vals      - { score, accuracyRate, scoreOutOfRange }
 * @param {function} onConfirm
 * @param {function} onBack    - 返回参数页
 * @param {function} onCancel
 */
function showBatchConfirm(count, vals, onConfirm, onBack, onCancel) {
  clearScreen();

  const st = vals || {};
  const scoreOOR = (st.score < 0 || st.score > 100);
  const rate = typeof st.accuracyRate === 'number' ? st.accuracyRate : 1;

  blessed.box({
    parent: screen, top: 0, left: 0, width: '100%', height: 1,
    content: '  批量提交 · 确认',
    style: { fg: 'black', bg: 'yellow', bold: true },
  });

  const lines = [];
  lines.push('{bold}即将提交 {/bold}{bold}{yellow-fg}' + count + '{/yellow-fg}{/bold}{bold} 份新语音作业{/bold}');
  lines.push('');
  lines.push('  每份的计分/朗读题  →  {bold}' +
    (scoreOOR ? '{yellow-fg}' : '') + st.score + (scoreOOR ? '{/yellow-fg}' : '') + '{/bold} 分' +
    (scoreOOR ? '  {red-fg}(超出 0-100，服务端可能拒收){/red-fg}' : ''));
  lines.push('  每份的判对错题    →  正确率 {bold}' + Math.round(rate * 100) + '%{/bold}');
  const audioPath = st.audioPath || null;
  const audioShort = audioPath
    ? (audioPath.length > 42 ? audioPath.slice(0, 39) + '...' : audioPath)
    : '';
  lines.push('  录音附件          →  ' +
    (st.useSampleAudio ? '{green-fg}每题使用自己的示例音频{/green-fg}'
      : audioPath ? '{green-fg}全部朗读题共用{/green-fg}  ' + audioShort
                  : '{gray-fg}不附带{/gray-fg}'));
  const durText = (st.durationText || '').trim();
  lines.push('  作答用时          →  ' +
    (durText ? durText + ' 秒' : '{gray-fg}随机 60-120 秒{/gray-fg}'));
  lines.push('');
  lines.push('{yellow-fg}  提交过程中无法中断，请确认参数无误。{/yellow-fg}');

  blessed.box({
    parent: screen, top: 2, left: 1, width: '100%-2', height: 10,
    border: { type: 'line' },
    label: ' 提交摘要 ',
    tags: true,
    content: lines.join('\n'),
    style: { border: { fg: 'yellow' } },
  });

  const list = blessed.list({
    parent: screen, top: 13, left: 1, width: '100%-2', height: 7,
    border: { type: 'line' },
    label: ' 操作 ',
    keys: true, vi: false, mouse: true,
    items: [
      '  [Y] 确认，开始提交  ',
      '  [E] 返回修改分数/正确率  ',
      '  [N] 取消，返回主菜单  ',
    ],
    style: {
      border: { fg: 'yellow' },
      selected: { fg: 'black', bg: 'yellow', bold: true },
      item: { fg: 'white' },
    },
  });

  blessed.box({
    parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
    content: '  ↑↓ 选择   Enter 确认   ESC 取消',
    style: { fg: 'black', bg: 'blue' },
  });

  function escHandler() {
    screen.unkey(['escape'], escHandler);
    if (onCancel) onCancel();
  }

  list.on('select', function (item, index) {
    screen.unkey(['escape'], escHandler);
    if (index === 0) {
      if (onConfirm) onConfirm();
    } else if (index === 1) {
      if (onBack) onBack();
    } else {
      if (onCancel) onCancel();
    }
  });

  screen.key(['escape'], escHandler);
  list.select(0);
  list.focus();
  screen.render();
}

// ─────────────────────────────────────────────
// showBatchProgress
// ─────────────────────────────────────────────

/**
 * 批量提交 · 进度页
 *
 * 显示总数 / 已完成 / 剩余 / 当前作业标题，以及一条字符进度条。
 *
 * @param {number} total
 * @returns {{update:function, finish:function}}
 */
function showBatchProgress(total, onAbort) {
  clearScreen();
  total = total || 0;

  blessed.box({
    parent: screen, top: 0, left: 0, width: '100%', height: 1,
    content: '  批量提交 · 进行中',
    style: { fg: 'black', bg: 'green', bold: true },
  });

  const box = blessed.box({
    parent: screen,
    top: 'center', left: 'center',
    width: 72, height: 11,
    border: { type: 'line' },
    label: ' 提交进度 ',
    tags: true,
    style: { border: { fg: 'green' } },
  });

  const barLine = blessed.box({
    parent: box, top: 1, left: 2, width: 68, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });

  const countLine = blessed.box({
    parent: box, top: 3, left: 2, width: 68, height: 1,
    content: '', tags: true, style: { fg: 'white' },
  });

  const curLine = blessed.box({
    parent: box, top: 5, left: 2, width: 68, height: 1,
    content: '', tags: true, style: { fg: 'cyan' },
  });

  const subLine = blessed.box({
    parent: box, top: 7, left: 2, width: 68, height: 1,
    content: '', tags: true, style: { fg: 'gray' },
  });

  const helpBar = blessed.box({
    parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
    content: '  正在自动逐份提交…',
    style: { fg: 'black', bg: 'blue' },
  });

  // ESC 中断：由调用方通过 onAbort 决定是否支持
  let aborted = false;
  if (typeof onAbort === 'function') {
    helpBar.setContent('  正在自动逐份提交…   按 ESC 中断（当前这份会提交完）');
    screen.key(['escape'], function escAbort() {
      screen.unkey(['escape'], escAbort);
      aborted = true;
      helpBar.setContent('  {black-bg}{red-fg} 正在中断，等待当前作业完成… {/red-fg}{/black-bg}');
      screen.render();
    });
  }

  const BAR_W = 56;

  function drawBar(done, tot) {
    const ratio = tot > 0 ? done / tot : 0;
    const filled = Math.min(BAR_W, Math.round(BAR_W * ratio));
    const empty  = BAR_W - filled;
    const pct    = Math.round(ratio * 100);
    return '{green-fg}' + '█'.repeat(filled) + '{/green-fg}' +
           '{gray-fg}' + '░'.repeat(empty) + '{/gray-fg}' + ' ' + pct + '%';
  }

  function render(state) {
    const done   = state.done   || 0;
    const ok     = state.ok     || 0;
    const fail   = state.fail   || 0;
    const remain = Math.max(0, total - done);

    barLine.setContent(drawBar(done, total));
    countLine.setContent(
      '  总数 {bold}' + total + '{/bold}   ' +
      '已完成 {bold}{green-fg}' + done + '{/green-fg}{/bold}   ' +
      '剩余 {bold}{yellow-fg}' + remain + '{/yellow-fg}{/bold}   ' +
      '成功 {green-fg}' + ok + '{/green-fg} / 失败 {red-fg}' + fail + '{/red-fg}'
    );
    curLine.setContent(
      state.current
        ? '  正在提交: {bold}' + truncate(state.current, 50) + '{/bold}'
        : (done >= total ? '  全部处理完毕' : '  准备中…')
    );
    subLine.setContent(state.note ? '  ' + truncate(state.note, 60) : '');
    screen.render();
  }

  function truncate(s, n) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  render({ done: 0, ok: 0, fail: 0, current: '' });

  return {
    update: function (state) { render(state || {}); },
    finish: function () { /* 保持画面，由结果页接管 */ },
    isAborted: function () { return aborted; },
  };
}

// ─────────────────────────────────────────────
// showBatchResult
// ─────────────────────────────────────────────

/**
 * 批量提交 · 结果页
 *
 * @param {Array}    results  - [{ title, ok, message }]
 * @param {function} onClose
 */
function showBatchResult(results, onClose) {
  clearScreen();
  results = results || [];

  const okCount   = results.filter(function (r) { return r.ok; }).length;
  const failCount = results.length - okCount;

  blessed.box({
    parent: screen, top: 0, left: 0, width: '100%', height: 1,
    content: '  批量提交 · 结果',
    style: { fg: 'black', bg: okCount === results.length ? 'green' : 'yellow', bold: true },
  });

  const lines = [];
  lines.push('{bold}总计:{/bold} ' + results.length + ' 份    ' +
    '{green-fg}成功 ' + okCount + '{/green-fg}    ' +
    '{red-fg}失败 ' + failCount + '{/red-fg}');
  lines.push('');
  results.forEach(function (r, i) {
    const mark = r.ok ? '{green-fg}[OK]{/green-fg}' : '{red-fg}[X]{/red-fg}';
    lines.push('  ' + mark + ' ' + (i + 1) + '. ' + (r.title || '(无标题)') +
      (r.ok ? '' : '   {red-fg}' + (r.message || '提交失败') + '{/red-fg}'));
  });

  const box = blessed.box({
    parent: screen,
    top: 2, left: 1, width: '100%-2', height: '100%-4',
    border: { type: 'line' },
    label: ' 提交结果 ',
    scrollable: true, alwaysScroll: true,
    keys: true, vi: false, mouse: true,
    tags: true,
    content: lines.join('\n'),
    style: { border: { fg: 'cyan' }, fg: 'white' },
  });

  blessed.box({
    parent: screen, bottom: 0, left: 0, width: '100%', height: 1,
    content: '  Enter/ESC 返回主菜单   ↑↓ 滚动',
    style: { fg: 'black', bg: 'blue' },
  });

  function close() {
    screen.unkey(['enter'], close);
    screen.unkey(['escape'], close);
    if (onClose) onClose();
  }
  screen.key(['enter'], close);
  screen.key(['escape'], close);

  box.focus();
  screen.render();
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

  blessed.box({
    parent: screen, top: 5, left: 2, width: '100%-4', height: 3,
    border: { type: 'line' }, label: ' 文件路径 ',
    tags: true,
    style: { border: { fg: 'green' } },
  });

  const pathInput = makeLineInput({
    top: 6, left: 4, width: Math.max(30, screen.width - 12),
    placeholder: '/path/to/file.mp3',
    maxLen: 200,
    filter: function (ch) { return ch >= ' ' && ch !== '\x7f'; },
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

  let busy = false;   // 防重入：一次上传只允许一个进行中的请求

  function escHandler() {
    screen.removeListener('keypress', onKeypress);
    if (onBack) onBack();
  }

  function enterHandler() {
    if (busy) return;
    const filePath = pathInput.getValue().trim();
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

    busy = true;
    resultBox.setContent('{yellow-fg}上传中...\n文件: ' + filePath + '{/yellow-fg}');
    screen.render();

    const speech = require('./speech');
    const testHomeworkId = 'upload_test_' + Date.now();

    speech.uploadAudioFile(token, cookies, filePath, testHomeworkId)
      .then(function (url) {
        busy = false;
        if (url) {
          resultBox.setContent('{green-fg}上传成功！\n\n下载链接:\n{/green-fg}' + url);
        } else {
          resultBox.setContent('{red-fg}上传失败，请检查文件和网络{/red-fg}');
        }
        screen.render();
      })
      .catch(function (err) {
        busy = false;
        resultBox.setContent('{red-fg}上传异常:\n' + (err.message || err) + '{/red-fg}');
        screen.render();
      });
  }

  const enterGuard = makeEnterGuard();
  function onKeypress(ch, key) {
    if (!key) return;
    if (pathInput.handleKey(ch, key)) return;
    if (key.name === 'escape') { escHandler(); return; }
    if (key.name === 'enter' || key.name === 'return') {
      if (enterGuard.ignore()) return;
      enterHandler();
      return;
    }
  }
  screen.on('keypress', onKeypress);

  pathInput.focus();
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
  showConfirmDialog,
  showLoading,
  showNotification,
  showNotificationAndWait,
  showPersonalInfo,
  showSettings,
  showSpeechHomework,
  showSpokenBulkInput,
  showSpeechBulkSubmit,
  showFetchProgress,
  showBatchSpeechSelect,
  showBatchConfirm,
  showBatchProgress,
  showBatchResult,
  showFileUploadTest,
  showClockHomework,
};
