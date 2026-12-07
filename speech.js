'use strict';

/**
 * speech.js - 科大讯飞中学作业学生端 语音/音频作业辅助模块
 *
 * 依赖: node-fetch@2 (CommonJS), fs, path, child_process, crypto (内置), form-data
 *   npm install node-fetch@2 form-data
 *
 * 导出函数:
 *   downloadSampleAudio  - 下载样例音频文件
 *   getOssToken          - 获取阿里云 OSS STS 凭据 (POST+GET 自动回退)
 *   uploadAudioFile      - 上传录音到 OSS 或 fileupload 服务，返回公开 URL
 *   getUploadType        - 查询上传类型配置
 *   openInBrowser        - 生成 WebView 型作业的浏览器打开说明
 *   playSampleAudio      - 调用系统播放器播放音频
 *   recordAudio          - 调用系统录音程序录制音频
 *   uploadToFileupload   - 直接上传到 fileupload.zhixue.com (备用上传路径)
 */

const fetch      = require('node-fetch');
const fs         = require('fs');
const path       = require('path');
const crypto     = require('crypto');
const { spawn }  = require('child_process');
const { URLSearchParams } = require('url');
const FormData   = require('form-data');
const api        = require('./api');

// ============================================================
// 内部工具
// ============================================================

/** 将 cookie jar 对象/字符串格式化为 HTTP Cookie 头值 */
function formatCookieHeader(cookies) {
  if (!cookies) return '';
  if (typeof cookies === 'string') return cookies;
  return Object.entries(cookies).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('; ');
}

/** 确保目录存在 */
function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** 从多个候选键名中取第一个非 null 值 */
function pickField(obj, ...keys) {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

// ============================================================
// 1. downloadSampleAudio
// ============================================================

/**
 * 下载样例音频文件。
 *
 * @param {string}        audioUrl   - 音频文件的 URL
 * @param {string}        [outputPath] - 保存路径，默认 ./downloads/sample_<timestamp>.mp3
 * @param {object|string} [cookies]
 * @returns {Promise<string|null>}   保存的文件路径，失败返回 null
 */
async function downloadSampleAudio(audioUrl, outputPath, cookies) {
  const downloadsDir = path.join(__dirname, 'files', 'download');
  ensureDir(downloadsDir);

  if (!outputPath) {
    outputPath = path.join(downloadsDir, `sample_${Date.now()}.mp3`);
  } else {
    ensureDir(path.dirname(path.resolve(outputPath)));
  }

  const headers = { 'User-Agent': 'okhttp/4.9.0' };
  const cookieStr = formatCookieHeader(cookies);
  if (cookieStr) headers['Cookie'] = cookieStr;

  try {
    console.log(`[speech] 正在下载: ${audioUrl}`);
    const res = await fetch(audioUrl, { headers });
    if (!res.ok) {
      console.error(`[speech] 下载失败: HTTP ${res.status} ${res.statusText}`);
      return null;
    }

    const totalBytes = parseInt(res.headers.get('content-length') || '0', 10);
    let downloaded = 0;

    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(outputPath);
      res.body.on('data', chunk => {
        downloaded += chunk.length;
        if (totalBytes > 0) {
          const pct = ((downloaded / totalBytes) * 100).toFixed(1);
          process.stdout.write(`\r[speech] 下载中... ${(downloaded / 1024).toFixed(1)} KB / ${(totalBytes / 1024).toFixed(1)} KB  (${pct}%)`);
        } else {
          process.stdout.write(`\r[speech] 下载中... ${(downloaded / 1024).toFixed(1)} KB`);
        }
      });
      res.body.on('error', reject);
      res.body.pipe(out);
      out.on('finish', resolve);
      out.on('error', reject);
    });

    process.stdout.write('\n');
    console.log(`[speech] 已保存至: ${outputPath}  (${(downloaded / 1024).toFixed(1)} KB)`);
    return outputPath;
  } catch (err) {
    console.error('[speech] downloadSampleAudio 异常:', err.message);
    return null;
  }
}

// ============================================================
// 2. getOssToken — 获取阿里云 OSS STS 临时凭据
// ============================================================

/**
 * 获取阿里云 OSS STS 临时凭据。
 *
 * 端点:
 *   POST https://www.zhixue.com/container/app/oss/newToken
 *   POST https://www.zhixue.com/container/app/oss/token
 *
 * 认证方式: 使用 api.buildAuthHeaders() 标准认证头
 * 回退策略: POST JSON → POST form → GET query
 *
 * @param {string}        token
 * @param {object|string} cookies
 * @returns {Promise<{accessKeyId, accessKeySecret, securityToken, bucket, endpoint}|null>}
 */
async function getOssToken(token, cookies) {
  const endpoints = [
    'https://www.zhixue.com/container/app/oss/newToken',
    'https://www.zhixue.com/container/app/oss/token',
  ];

  const cookieStr = formatCookieHeader(cookies);

  // ── 方法 A: POST JSON ──
  for (const url of endpoints) {
    try {
      const authHeaders = api.buildAuthHeaders(token);
      const headers = Object.assign({
        'Content-Type': 'application/json; charset=UTF-8',
        'User-Agent':   'okhttp/4.9.0',
        'Accept':       'application/json',
      }, authHeaders);
      if (cookieStr) headers['Cookie'] = cookieStr;

      const body = JSON.stringify({ token: token || '' });

      console.log(`[speech] getOssToken POST JSON: ${url}`);
      const res = await fetch(url, { method: 'POST', headers, body, timeout: 15000 });
      const respText = await res.text();

      if (res.ok) {
        const parsed = tryParseOssResponse(respText);
        if (parsed) return parsed;
      } else {
        console.warn(`[speech]   POST JSON HTTP ${res.status}: ${respText.slice(0, 100)}`);
      }
    } catch (err) {
      console.warn(`[speech]   POST JSON 异常: ${err.message}`);
    }
  }

  // ── 方法 B: POST form-urlencoded ──
  for (const url of endpoints) {
    try {
      const authHeaders = api.buildAuthHeaders(token);
      const headers = Object.assign({
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent':   'okhttp/4.9.0',
        'Accept':       'application/json',
      }, authHeaders);
      if (cookieStr) headers['Cookie'] = cookieStr;

      const body = new URLSearchParams({ token: token || '' }).toString();

      console.log(`[speech] getOssToken POST form: ${url}`);
      const res = await fetch(url, { method: 'POST', headers, body, timeout: 15000 });
      const respText = await res.text();

      if (res.ok) {
        const parsed = tryParseOssResponse(respText);
        if (parsed) return parsed;
      } else {
        console.warn(`[speech]   POST form HTTP ${res.status}: ${respText.slice(0, 100)}`);
      }
    } catch (err) {
      console.warn(`[speech]   POST form 异常: ${err.message}`);
    }
  }

  // ── 方法 C: GET query (原始方案，兼容旧版或简单代理) ──
  for (const url of endpoints) {
    try {
      const authHeaders = api.buildAuthHeaders(token);
      const headers = Object.assign({
        'User-Agent': 'okhttp/4.9.0',
        'Accept':     'application/json',
      }, authHeaders);
      if (cookieStr) headers['Cookie'] = cookieStr;

      const fullUrl = `${url}?token=${encodeURIComponent(token || '')}`;
      console.log(`[speech] getOssToken GET: ${fullUrl}`);
      const res = await fetch(fullUrl, { headers, timeout: 15000 });

      if (!res.ok) {
        console.warn(`[speech]   GET HTTP ${res.status}`);
        continue;
      }

      const respText = await res.text();
      const parsed = tryParseOssResponse(respText);
      if (parsed) return parsed;
    } catch (err) {
      console.warn(`[speech]   GET 异常: ${err.message}`);
    }
  }

  console.error('[speech] getOssToken: 所有端点和方法均失败');
  return null;
}

/**
 * 解析 OSS token 响应中的凭据字段。
 * 兼容 OssResultBean / OssConfigResult / OSSInfo 等结构。
 */
function tryParseOssResponse(respText) {
  let body;
  try { body = JSON.parse(respText); } catch (_) { return null; }
  if (!body) return null;

  // 日志记录原始响应
  console.log('[speech] OSS 原始响应:', JSON.stringify(body).slice(0, 300));

  // 提取 data / result 层
  const data = body.data || body.result || body;

  // 尝试 aliOssConfig 结构 (OssConfigResult)
  const aliCfg = data.aliOssConfig;
  if (aliCfg) {
    const ak = pickField(aliCfg, 'accessKeyId', 'AccessKeyId');
    const sk = pickField(aliCfg, 'accessKeySecret', 'AccessKeySecret');
    const st = pickField(aliCfg, 'securityToken', 'SecurityToken');
    if (ak && sk && st) {
      return {
        accessKeyId: ak,
        accessKeySecret: sk,
        securityToken: st,
        bucket: pickField(aliCfg, 'bucket', 'Bucket'),
        endpoint: pickField(aliCfg, 'endpoint', 'endPoint', 'bucketEndPoint', 'EndPoint'),
      };
    }
  }

  // 尝试 stsToken 结构
  const sts = data.stsToken;
  if (sts) {
    const ak = pickField(sts, 'accessKeyId', 'AccessKeyId');
    const sk = pickField(sts, 'accessKeySecret', 'AccessKeySecret');
    const st = pickField(sts, 'securityToken', 'SecurityToken');
    if (ak && sk && st) {
      return {
        accessKeyId: ak,
        accessKeySecret: sk,
        securityToken: st,
        bucket: pickField(sts, 'bucket', 'Bucket'),
        endpoint: pickField(sts, 'endPoint', 'bucketEndPoint', 'EndPoint'),
      };
    }
  }

  // 尝试直接顶层字段
  const ak = pickField(data, 'accessKeyId', 'AccessKeyId');
  const sk = pickField(data, 'accessKeySecret', 'AccessKeySecret');
  const st = pickField(data, 'securityToken', 'SecurityToken');
  if (ak && sk && st) {
    return {
      accessKeyId: ak,
      accessKeySecret: sk,
      securityToken: st,
      bucket: pickField(data, 'bucket', 'Bucket'),
      endpoint: pickField(data, 'endpoint', 'endPoint', 'bucketEndPoint', 'EndPoint'),
    };
  }

  return null;
}

// ============================================================
// 3. uploadAudioFile — OSS 上传，失败时回退到 fileupload 服务
// ============================================================

/**
 * 将本地录音文件上传，返回公开访问 URL。
 *
 * 策略:
 *   1. 获取 OSS STS token
 *   2. 通过带签名的 PUT 请求上传到阿里云 OSS
 *   3. 若 OSS 失败，回退到 fileupload.zhixue.com 上传
 *
 * @param {string}        token
 * @param {object|string} cookies
 * @param {string}        localFilePath  - 本地文件路径
 * @param {string}        homeworkId     - 作业 ID，用于构造 objectKey
 * @returns {Promise<string|null>}       上传后的公开 URL
 */
async function uploadAudioFile(token, cookies, localFilePath, homeworkId) {
  // 1. 获取 OSS STS 凭据
  const creds = await getOssToken(token, cookies);
  if (creds) {
    const result = await uploadToOss(creds, localFilePath, homeworkId);
    if (result) return result;
    console.warn('[speech] OSS 上传失败，尝试 fileupload 服务...');
  } else {
    console.warn('[speech] 无法获取 OSS Token，尝试 fileupload 服务...');
  }

  // 2. 回退: 直接上传到 fileupload.zhixue.com
  return await uploadToFileupload(token, cookies, localFilePath);
}

/**
 * 使用 OSS STS 凭据执行 PUT 上传到阿里云 OSS。
 */
async function uploadToOss(creds, localFilePath, homeworkId) {
  const { accessKeyId, accessKeySecret, securityToken, bucket, endpoint } = creds;
  if (!accessKeyId || !accessKeySecret || !securityToken) {
    console.error('[speech] uploadToOss: 凭据不完整');
    return null;
  }

  const uuid = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
  const objectKey = `homework/${homeworkId}/${uuid}.mp3`;

  const host = (endpoint || '').replace(/^https?:\/\//, '');
  const uploadUrl = `https://${bucket}.${host}/${objectKey}`;

  let fileBuffer;
  try {
    fileBuffer = fs.readFileSync(localFilePath);
  } catch (err) {
    console.error('[speech] 读取本地文件失败:', err.message);
    return null;
  }

  const date = new Date().toUTCString();
  const contentType = 'audio/mpeg';
  const signString = `PUT\n\n${contentType}\n${date}\nx-oss-security-token:${securityToken}\n/${bucket}/${objectKey}`;
  const signature = crypto
    .createHmac('sha1', accessKeySecret)
    .update(signString)
    .digest('base64');

  const authHeader = `OSS ${accessKeyId}:${signature}`;

  const headers = {
    'Content-Type':          contentType,
    'Date':                  date,
    'Authorization':         authHeader,
    'x-oss-security-token':  securityToken,
    'Content-Length':        String(fileBuffer.length),
    'User-Agent':            'aliyun-sdk-nodejs',
  };

  try {
    console.log(`[speech] OSS PUT: ${uploadUrl}`);
    const res = await fetch(uploadUrl, { method: 'PUT', headers, body: fileBuffer, timeout: 60000 });

    if (res.ok || res.status === 200) {
      console.log(`[speech] OSS 上传成功: ${uploadUrl}`);
      return uploadUrl;
    }

    const respText = await res.text().catch(() => '');
    console.error(`[speech] OSS 上传失败: HTTP ${res.status}`, respText.slice(0, 300));
    return null;
  } catch (err) {
    console.error('[speech] OSS 上传异常:', err.message);
    return null;
  }
}

// ============================================================
// 3b. uploadToFileupload — 直接上传到 fileupload.zhixue.com
// ============================================================

/**
 * 直接将文件上传到 fileupload.zhixue.com 服务 (备用上传路径)。
 *
 * 端点来源:
 *   source/sources/com/iflytek/elpmobile/assignment/net/b.java:13
 *   H = "https://fileupload.zhixue.com/fileupload/upload/file"
 *
 * 请求方式: POST multipart/form-data
 *
 * @param {string}        token
 * @param {object|string} cookies
 * @param {string}        localFilePath
 * @returns {Promise<string|null>} 文件的公开访问 URL
 */
async function uploadToFileupload(token, cookies, localFilePath) {
  const url = 'https://fileupload.zhixue.com/fileupload/upload/file';
  const cookieStr = formatCookieHeader(cookies);

  // 使用 api.buildAuthHeaders 构造标准认证头
  const headers = Object.assign({
    'User-Agent': 'okhttp/4.9.0',
    'Accept':     'application/json',
  }, api.buildAuthHeaders(token));
  if (cookieStr) headers['Cookie'] = cookieStr;

  // 构造 multipart form-data
  const form = new FormData();
  form.append('file', fs.createReadStream(localFilePath), path.basename(localFilePath));
  // 尝试附加 token 参数
  form.append('token', token || '');

  try {
    console.log(`[speech] 上传到 fileupload: ${url}`);
    const res = await fetch(url, {
      method: 'POST',
      headers: Object.assign(headers, form.getHeaders()),
      body: form,
      timeout: 60000,
    });

    const respText = await res.text();
    console.log(`[speech] fileupload 响应 HTTP ${res.status}:`, respText.slice(0, 300));

    if (res.ok) {
      let data;
      try { data = JSON.parse(respText); } catch (_) { data = null; }

      // 尝试各种可能的响应字段
      if (data) {
        const fileUrl = data.url || data.data || data.fileUrl || data.fileStoreUrl || data.result || respText;
        if (fileUrl && typeof fileUrl === 'string' && fileUrl.startsWith('http')) {
          console.log(`[speech] fileupload 成功: ${fileUrl}`);
          return fileUrl;
        }
      }

      // 如果响应体本身就是 URL
      if (respText.startsWith('http')) {
        return respText.trim();
      }

      console.warn('[speech] fileupload 响应结构未知，返回原始文本');
      return respText;
    }

    console.error(`[speech] fileupload 上传失败: HTTP ${res.status}`);
    return null;
  } catch (err) {
    console.error('[speech] fileupload 上传异常:', err.message);
    return null;
  }
}

// ============================================================
// 4. getUploadType
// ============================================================

/**
 * 查询上传类型配置 (OSS vs 直传等)。
 *
 * 端点来源: api_doc
 *   POST https://mhw.zhixue.com/homework_middle_service/stuapp/getUploadType
 *   body: token=<jwt_token>   (application/x-www-form-urlencoded)
 *
 * @param {string}        token
 * @param {object|string} cookies
 * @returns {Promise<object|null>}  上传类型配置对象
 */
async function getUploadType(token, cookies) {
  const url = 'https://mhw.zhixue.com/homework_middle_service/stuapp/getUploadType';
  const cookieStr = formatCookieHeader(cookies);

  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent':   'okhttp/3.12.12',
    'Accept':       'application/json',
  };
  if (cookieStr) headers['Cookie'] = cookieStr;

  const body = new URLSearchParams({ token: token || '' }).toString();

  try {
    console.log(`[speech] getUploadType: ${url}`);
    const res = await fetch(url, { method: 'POST', headers, body });
    const data = await res.json().catch(() => null);
    if (data) {
      console.log('[speech] getUploadType 响应:', JSON.stringify(data).slice(0, 200));
    } else {
      console.warn(`[speech] getUploadType HTTP ${res.status}`);
    }
    return data;
  } catch (err) {
    console.error('[speech] getUploadType 异常:', err.message);
    return null;
  }
}

// ============================================================
// 5. openInBrowser
// ============================================================

/**
 * 为 WebView 型作业生成浏览器打开说明。
 *
 * @param {string}        url     - WebView 作业 URL
 * @param {object|string} cookies - Cookie 凭据
 * @returns {string}  格式化的多行说明字符串
 */
function openInBrowser(url, cookies) {
  let cookieList = [];
  if (typeof cookies === 'string') {
    cookieList = cookies.split(';').map(s => s.trim()).filter(Boolean);
  } else if (cookies && typeof cookies === 'object') {
    cookieList = Object.entries(cookies).map(([k, v]) => `${k}=${v}`);
  }

  const cookieOneLine = cookieList.join('; ');

  const jsLines = cookieList.map(pair => {
    const eq = pair.indexOf('=');
    const name  = eq >= 0 ? pair.slice(0, eq).trim()  : pair.trim();
    const value = eq >= 0 ? pair.slice(eq + 1).trim()  : '';
    const safeName  = name.replace(/'/g, "\\'");
    const safeValue = value.replace(/'/g, "\\'");
    return `document.cookie = '${safeName}=${safeValue}; path=/; domain=.zhixue.com';`;
  });

  const cookieScript = jsLines.length > 0
    ? jsLines.join('\n')
    : '// （无 cookie）';

  const lines = [
    '╔══════════════════════════════════════════════════════════════╗',
    '║  WebView 作业 — 请在浏览器中手动完成                          ║',
    '╚══════════════════════════════════════════════════════════════╝',
    '',
    '【作业 URL】',
    `  ${url}`,
    '',
    '【Cookie（复制粘贴格式）】',
    `  ${cookieOneLine || '（无）'}`,
    '',
    '【DevTools 自动注入脚本】',
    '  在浏览器 Console 中粘贴以下代码后，再导航到上方 URL：',
    '',
    ...jsLines.map(l => `  ${l}`),
    '',
    '【操作步骤】',
    '  1. 打开 Chrome / Firefox 浏览器',
    '  2. 按 F12 打开开发者工具 → 切换到 Console 标签',
    '  3. 粘贴上方 Cookie 注入脚本，回车执行',
    '  4. 在地址栏导航到上方【作业 URL】',
    '  5. 页面加载后即可完成作业',
    '',
    '注意: Cookie 有时效，若跳转登录页请重新获取 token 并重试。',
  ];

  return lines.join('\n');
}

// ============================================================
// 6. playSampleAudio
// ============================================================

/**
 * 使用系统音频播放器播放音频文件。
 * 优先级: mpv > ffplay > aplay
 *
 * @param {string} filePath - 音频文件路径
 * @returns {Promise<{player: string, process: ChildProcess}>}
 *          当播放进程启动后 resolve（不等待播放完毕）
 */
function playSampleAudio(filePath) {
  const absPath = path.resolve(filePath);

  const players = [
    { cmd: 'mpv',    args: ['--no-video', '--really-quiet', absPath] },
    { cmd: 'ffplay', args: ['-nodisp', '-autoexit', '-loglevel', 'quiet', absPath] },
    { cmd: 'aplay',  args: [absPath] },
  ];

  return new Promise((resolve, reject) => {
    let idx = 0;

    function tryNext() {
      if (idx >= players.length) {
        return reject(new Error('[speech] 未找到可用的音频播放器 (mpv/ffplay/aplay)'));
      }
      const { cmd, args } = players[idx++];

      const child = spawn(cmd, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
      });

      child.on('error', err => {
        if (err.code === 'ENOENT') {
          tryNext();
        } else {
          reject(err);
        }
      });

      child.on('spawn', () => {
        console.log(`[speech] 正在播放 (${cmd}): ${absPath}`);
        resolve({ player: cmd, process: child });
      });

      child.on('close', code => {
        if (code !== 0 && code !== null) {
          console.warn(`[speech] 播放器 ${cmd} 退出码: ${code}`);
        }
      });
    }

    tryNext();
  });
}

// ============================================================
// 7. recordAudio
// ============================================================

/**
 * 录制音频。
 * 使用 arecord（ALSA）或 ffmpeg 采集麦克风输入。
 * 按 Enter 键提前停止录制（若 durationSeconds 内用户未中断则自动停止）。
 *
 * @param {string} [outputPath]       - 输出文件路径，默认 ./files/download/rec_<timestamp>.mp3
 * @param {number} [durationSeconds]  - 最长录制秒数，默认 60
 * @returns {Promise<string>}          录制完成的文件路径
 */
function recordAudio(outputPath, durationSeconds) {
  const dur = (typeof durationSeconds === 'number' && durationSeconds > 0) ? durationSeconds : 60;

  const downloadsDir = path.join(__dirname, 'files', 'download');
  ensureDir(downloadsDir);

  if (!outputPath) {
    outputPath = path.join(downloadsDir, `rec_${Date.now()}.mp3`);
  } else {
    ensureDir(path.dirname(path.resolve(outputPath)));
  }
  const absOut = path.resolve(outputPath);

  const recorders = [
    {
      cmd:  'ffmpeg',
      args: [
        '-y',
        '-f', 'alsa', '-i', 'default',
        '-t', String(dur),
        '-acodec', 'libmp3lame', '-ab', '128k',
        absOut,
      ],
      note: 'ffmpeg (ALSA → mp3)',
    },
    {
      cmd:  'arecord',
      args: ['-f', 'cd', '-t', 'wav', '-d', String(dur), absOut],
      note: 'arecord (ALSA WAV)',
    },
  ];

  return new Promise((resolve, reject) => {
    let idx = 0;

    function tryNext() {
      if (idx >= recorders.length) {
        return reject(new Error('[speech] 未找到可用的录音程序 (ffmpeg/arecord)'));
      }
      const { cmd, args, note } = recorders[idx++];

      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });

      child.on('error', err => {
        if (err.code === 'ENOENT') { tryNext(); return; }
        reject(err);
      });

      child.on('spawn', () => {
        console.log(`[speech] 开始录音 (${note}), 最长 ${dur} 秒`);
        console.log(`[speech] 按 Enter 键提前停止录制...`);
        console.log(`[speech] 输出: ${absOut}`);

        const rl = require('readline').createInterface({ input: process.stdin });
        rl.once('line', () => {
          console.log('\n[speech] 用户停止录制');
          child.kill('SIGTERM');
          rl.close();
        });

        child.on('close', code => {
          rl.close();
          if (fs.existsSync(absOut)) {
            const size = fs.statSync(absOut).size;
            console.log(`[speech] 录音完成: ${absOut} (${(size / 1024).toFixed(1)} KB)`);
            resolve(absOut);
          } else {
            reject(new Error(`[speech] 录音文件未生成 (exit code ${code})`));
          }
        });
      });
    }

    tryNext();
  });
}

// ============================================================
// 导出
// ============================================================

module.exports = {
  downloadSampleAudio,
  getOssToken,
  uploadAudioFile,
  uploadToFileupload,
  getUploadType,
  openInBrowser,
  playSampleAudio,
  recordAudio,
};
