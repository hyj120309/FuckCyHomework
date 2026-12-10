'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');

// ─── Constants ───────────────────────────────────────────────────────────────
const SSO_URL = 'https://open.changyan.com/sso/v1/api';
const APP_ID = 'zhixue_student';
const APP_PWD = 'iflytek!@#123student';
const NCET_APP_ID = '5nSML4Imp8JYefnV3EIfXcOgx4JpPQ7M';
const CAS_LOGIN_URL = 'https://www.zhixue.com/container/app/login/casLogin';
const ZXWX_CAS_LOGIN_URL = 'https://www.zhixue.com/apppocket/app/login/zxwxCasLogin';
const IFLYTEK_APP_ID = 'YFil5acT';
const IFLYTEK_APP_SECRET = '9mzUQjwEUeuUs6mVz6aegJRZHiFEDASs';
const CAPTCHA_API_URL = 'https://captcha.changyan.com/captcha/api';

const RSA_MODULUS_HEX =
  '00ccd806a03c7391ee8f884f5902102d95f6d534d597ac42219dd8a79b1465e18' +
  '6c0162a6771b55e7be7422c4af494ba0112ede4eb00fc751723f2c235ca419876' +
  'e7103ea904c29522b72d754f66ff1958098396f17c6cd2c9446e8c2bb5f4000a9' +
  'c1c6577236a57e270bef07e7fe7bbec1f0e8993734c8bd4750e01feb21b6dc9';
const RSA_EXPONENT_HEX = '010001';

// ─── Config helpers ───────────────────────────────────────────────────────────
// 允许用 ZHIXUE_CONFIG 指定配置文件路径：测试脚本必须指向临时文件，
// 否则会覆盖真实账号数据（曾经踩过：测试账号的假密码写进了真实配置）。
const CONFIG_PATH = process.env.ZHIXUE_CONFIG || path.join(__dirname, 'config.json');

function getConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (err) {
    console.error('[auth]', err.message);
    return {};
  }
}

function saveConfig(data) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(data, null, 2), 'utf8');
}

// ─── Multi-account management ─────────────────────────────────────────────────

/**
 * Normalize a legacy single-account config.json into the multi-account shape.
 * Legacy fields live at the top level (username, password, token, ...);
 * new shape nests them under `accounts` and tracks `currentUsername`.
 * Mutates and persists the migrated config when a legacy shape is detected.
 */
function migrateLegacyConfig() {
  const cfg = getConfig();
  if (Array.isArray(cfg.accounts)) return; // already migrated

  const accounts = [];
  if (cfg.username) {
    accounts.push({
      username:    cfg.username,
      password:    cfg.password || '',
      deviceId:    cfg.deviceId || '',
      token:       cfg.token || '',
      userId:      cfg.userId || '',
      mhwToken:    cfg.mhwToken || null,
      tgt:         cfg.tgt || null,
      userInfo:    cfg.userInfo || {},
      clazzInfo:   cfg.clazzInfo || {},
      cookies:     cfg.cookies || {},
      savedAt:     cfg.savedAt || '',
    });
  }

  cfg.accounts = accounts;
  cfg.currentUsername = cfg.currentUsername || (accounts.length ? accounts[0].username : '');
  saveConfig(cfg);
}

/** Return the array of saved accounts. */
function getAccounts() {
  migrateLegacyConfig();
  const cfg = getConfig();
  return Array.isArray(cfg.accounts) ? cfg.accounts : [];
}

/** Return the currently selected username (empty string if none). */
function getCurrentUsername() {
  migrateLegacyConfig();
  const cfg = getConfig();
  return cfg.currentUsername || '';
}

/** Return the account object for the given username, or null. */
function getAccount(username) {
  return getAccounts().find((a) => a.username === username) || null;
}

/** Return the currently selected account object, or null. */
function getCurrentAccount() {
  return getAccount(getCurrentUsername());
}

/** Set the currently selected account by username. */
function setCurrentUsername(username) {
  const cfg = getConfig();
  cfg.currentUsername = username;
  saveConfig(cfg);
}

/** Insert or update an account (keyed by username) and select it. */
function addOrUpdateAccount(account) {
  const cfg = getConfig();
  if (!Array.isArray(cfg.accounts)) cfg.accounts = [];
  const idx = cfg.accounts.findIndex((a) => a.username === account.username);
  if (idx >= 0) {
    cfg.accounts[idx] = Object.assign({}, cfg.accounts[idx], account);
  } else {
    cfg.accounts.push(account);
  }
  cfg.currentUsername = account.username;
  saveConfig(cfg);
}

/** Remove an account by username; re-select the first remaining account. */
function removeAccount(username) {
  const cfg = getConfig();
  if (!Array.isArray(cfg.accounts)) return;
  cfg.accounts = cfg.accounts.filter((a) => a.username !== username);
  if (cfg.currentUsername === username) {
    cfg.currentUsername = cfg.accounts.length ? cfg.accounts[0].username : '';
  }
  saveConfig(cfg);
}

// ─── Global preferences ───────────────────────────────────────────────────────
// 存在 config.json 顶层的 `prefs` 对象里，与账号数据分离：
// 账号切换/删除不应影响用户的全局偏好。

/** Read a preference value; returns defaultValue when unset. */
function getPreference(key, defaultValue) {
  const cfg = getConfig();
  const prefs = cfg && typeof cfg.prefs === 'object' && cfg.prefs ? cfg.prefs : {};
  const v = prefs[key];
  return v === undefined || v === null ? defaultValue : v;
}

/** Write a preference value and persist immediately. */
function setPreference(key, value) {
  const cfg = getConfig();
  if (!cfg.prefs || typeof cfg.prefs !== 'object') cfg.prefs = {};
  cfg.prefs[key] = value;
  saveConfig(cfg);
}

// ─── Device ID ────────────────────────────────────────────────────────────────
function generateDeviceId() {
  const h = () => crypto.randomBytes(8).toString('hex');
  return `${h()}-${h()}-${h()}`;
}

let DEVICE_ID = '';
function setDeviceId(id) {
  if (id) DEVICE_ID = id;
}

// 初始化设备ID：优先使用当前账户的 deviceId，其次顶层 deviceId，最后随机生成
(function initDeviceId() {
  const current = getCurrentAccount();
  const cfg = getConfig();
  DEVICE_ID = (current && current.deviceId) || cfg.deviceId || generateDeviceId();
})();

// ─── DER / SPKI builder ───────────────────────────────────────────────────────
function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x100) return Buffer.from([0x81, len]);
  return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function derInteger(buf) {
  // Strip unnecessary leading zeros but preserve sign bit
  let start = 0;
  while (start < buf.length - 1 && buf[start] === 0x00 && (buf[start + 1] & 0x80) === 0) {
    start++;
  }
  const data = buf.slice(start);
  // Prepend 0x00 if high bit set (to keep positive)
  const payload = (data[0] & 0x80) ? Buffer.concat([Buffer.from([0x00]), data]) : data;
  return Buffer.concat([Buffer.from([0x02]), derLength(payload.length), payload]);
}

function buildSpkiDer(modulusHex, exponentHex) {
  const modBuf = Buffer.from(modulusHex, 'hex');
  const expBuf = Buffer.from(exponentHex, 'hex');

  // PKCS#1 RSAPublicKey ::= SEQUENCE { modulus INTEGER, publicExponent INTEGER }
  const modInt = derInteger(modBuf);
  const expInt = derInteger(expBuf);
  const pkcs1Seq = Buffer.concat([
    Buffer.from([0x30]),
    derLength(modInt.length + expInt.length),
    modInt,
    expInt,
  ]);

  // BIT STRING wrapping the PKCS#1 key (prepend 0x00 unused-bits byte)
  const bitStringPayload = Buffer.concat([Buffer.from([0x00]), pkcs1Seq]);
  const bitString = Buffer.concat([
    Buffer.from([0x03]),
    derLength(bitStringPayload.length),
    bitStringPayload,
  ]);

  // AlgorithmIdentifier: SEQUENCE { OID 1.2.840.113549.1.1.1, NULL }
  const rsaOid = Buffer.from('300d06092a864886f70d0101010500', 'hex');

  // SubjectPublicKeyInfo ::= SEQUENCE { algorithm AlgorithmIdentifier, subjectPublicKey BIT STRING }
  const spkiBody = Buffer.concat([rsaOid, bitString]);
  return Buffer.concat([
    Buffer.from([0x30]),
    derLength(spkiBody.length),
    spkiBody,
  ]);
}

// ─── RSA encrypt password ────────────────────────────────────────────────────
function rsaEncrypt(password) {
  const reversed = password.split('').reverse().join('');
  const spkiDer = buildSpkiDer(RSA_MODULUS_HEX, RSA_EXPONENT_HEX);
  const pubKey = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  const encrypted = crypto.publicEncrypt(
    { key: pubKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(reversed, 'utf8')
  );
  return encrypted.toString('hex');
}

// ─── Auth token ───────────────────────────────────────────────────────────────
function generateAuthToken(guid, timestamp) {
  return crypto.createHash('md5').update(guid + timestamp + APP_PWD).digest('hex');
}

// ─── URL-encode form body ─────────────────────────────────────────────────────
function encodeForm(obj) {
  return Object.entries(obj)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

// ─── SSO call ────────────────────────────────────────────────────────────────
async function ssoCall(method, extraParams, cookies) {
  const params = {
    method,
    appId: APP_ID,
    client: 'android',
    deviceId: DEVICE_ID,
    deviceName: 'NodeClient',
    osType: 'android',
    userAgent: 'okhttp/4.9.0',
    networkState: 'wifi',
    userProxy: 'false',
    extInfo: JSON.stringify({ deviceId: DEVICE_ID }),
  };
  if (extraParams) Object.assign(params, extraParams);

  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (cookies) headers['Cookie'] = cookies;

  const resp = await fetch(SSO_URL, {
    method: 'POST',
    headers,
    body: encodeForm(params),
  });
  return resp.json();
}

// ─── CAS headers helper ───────────────────────────────────────────────────────
function makeCasHeaders(deviceIdB64) {
  const authGuid = crypto.randomUUID ? crypto.randomUUID() : generateUUID();
  const authTimestamp = String(Date.now());
  const authToken = generateAuthToken(authGuid, authTimestamp);
  const did = deviceIdB64 || Buffer.from(DEVICE_ID).toString('base64');
  return {
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent': 'okhttp/3.12.12',
    'Accept': 'application/json',
    'deviceId': did,
    'browserVersion': 'Android_2.0.1968',
    'channelId': 'Android_11020002',
    'deviceMac': did,
    'appName': 'com.iflytek.elpmobile.student',
    'channel': '11020002',
    'resolution': '1600*900',
    'authbizcode': '0001',
    'authguid': authGuid,
    'authtimestamp': authTimestamp,
    'authtoken': authToken,
    'deviceType': 'Android Device',
    'deviceName': 'Android+Device',
    'sucAccessDeviceId': DEVICE_ID,
    'sucOriginAppKey': APP_ID,
  };
}

function generateUUID() {
  return crypto.randomBytes(16).toString('hex').replace(
    /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
    '$1-$2-$3-$4-$5'
  );
}

// ─── casLogin ────────────────────────────────────────────────────────────────
async function casLogin(userId, at, ncetAppId) {
  const params = [
    ['at', at],
    ['ncetAppId', ncetAppId || ''],
    ['loginType', ''],
    ['tokenTimeout', '0'],
    ['userId', userId],
    ['autoLogin', 'true'],
  ].filter(([, v]) => v !== null && v !== undefined);

  const deviceIdB64 = Buffer.from(`${generateUUID()}-${generateUUID()}`).toString('base64');
  const headers = makeCasHeaders(deviceIdB64);

  const body = params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const resp = await fetch(CAS_LOGIN_URL, { method: 'POST', headers, body });
  const data = await resp.json();

  // Throw on API-level failure so callers don't silently get token=null
  if (!data || !data.success) {
    const code = data && data.errorCode != null ? data.errorCode : 'unknown';
    const info = data && (data.errorInfo || data.message || data.errorCode) || 'no error info';
    throw new Error(`casLogin failed: errorCode=${code}, errorInfo=${info}`);
  }

  const result = data.result || {};
  const token = result.token || null;
  const userInfo = result.userInfo || {};
  const clazzInfo = result.clazzInfo || {};
  const uid = userInfo.id || result.id || userId;
  return { token, userId: uid, userInfo, clazzInfo, raw: data };
}

// ─── zxwxCasLogin ────────────────────────────────────────────────────────────
async function zxwxCasLogin(userId, at) {
  const params = {
    userId,
    at,
    loginType: 'ZX',
    gradeCode: '',
    autoLogin: 'false',
    tokenTimeout: '0',
  };
  // Use the same auth headers as casLogin (BUG 3)
  const deviceIdB64 = Buffer.from(`${generateUUID()}-${generateUUID()}`).toString('base64');
  const headers = makeCasHeaders(deviceIdB64);
  const resp = await fetch(ZXWX_CAS_LOGIN_URL, {
    method: 'POST',
    headers,
    body: encodeForm(params),
  });
  return resp.json();
}

// ─── Shield sign / headers ───────────────────────────────────────────────────
function generateShieldSign(api, nonce, ts) {
  const values = [api, '', nonce, ts, IFLYTEK_APP_ID, ''].filter(Boolean);
  const str = values.join('|');
  const sig = crypto.createHmac('sha256', IFLYTEK_APP_SECRET).update(str).digest();
  return sig.toString('base64');
}

function makeShieldHeaders(api, token, userId) {
  const nonce = generateUUID();
  const ts = String(Date.now());
  const headers = {
    'Content-type': 'application/json; charset=UTF-8',
    'User-Agent': 'ShieldJavaSDK',
    'S-Auth-Stage': 'RELEASE',
    'S-Auth-AppId': IFLYTEK_APP_ID,
    'S-Auth-Timestamp': ts,
    'S-Auth-Nonce': nonce,
    'S-Auth-Signature': generateShieldSign(api, nonce, ts),
    'S-Auth-Version': '1',
    'S-Auth-GroupId': '',
    'S-Auth-ClientType': 'android',
    'S-Auth-DeviceId': DEVICE_ID,
  };
  if (token) headers['S-Auth-Token'] = token;
  if (userId) headers['S-Token-UserId'] = userId;
  return headers;
}

// ─── GeeTest helpers ──────────────────────────────────────────────────────────
function parseJsbnBigint(nObj) {
  const DB = 28;
  const DV = BigInt(1) << BigInt(DB);
  const t = nObj.t;
  let result = 0n;
  for (let i = 0; i < t; i++) {
    result += BigInt(nObj[i]) * (DV ** BigInt(i));
  }
  return result;
}

function getGeetestRsaKey() {
  const nData = {
    0: 134982529,  1: 254232810,  2: 164556709,  3: 234907349,
    4: 134685994,  5:  35463984,  6: 258277946,  7:  12518857,
    8:  44638621,  9:  93783641, 10: 212253739, 11:  62792472,
    12: 186688352, 13: 109500232, 14: 182488077, 15: 261196188,
    16:  26354094, 17: 103248217, 18: 106891695, 19: 165771045,
    20:  41530993, 21: 263704736, 22: 111785174, 23:  12753611,
    24: 232116673, 25: 155524985, 26: 218291229, 27: 122452343,
    28: 248250238, 29: 118739550, 30: 251169095, 31: 129059733,
    32: 149835464, 33:   5498868, 34:  71719731, 35: 154456417,
    36: 49635, t: 37, s: 0,
  };
  const e = 65537n;
  const n = parseJsbnBigint(nData);

  // Build SPKI DER from n (bigint) and e
  function bigintToBuffer(bi) {
    let hex = bi.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    return Buffer.from(hex, 'hex');
  }
  const modBuf = bigintToBuffer(n);
  const expBuf = bigintToBuffer(e);
  const spkiDer = buildSpkiDer(modBuf.toString('hex'), expBuf.toString('hex'));
  return crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
}

function getStr16() {
  function fourRandomChar() {
    const val = Math.floor(65536 * (1 + Math.random()));
    return val.toString(16).slice(1); // 4 hex chars
  }
  return fourRandomChar() + fourRandomChar() + fourRandomChar() + fourRandomChar();
}

function getPowMsgNonce(base) {
  while (true) {
    const nonce = crypto.randomBytes(8).toString('hex');
    const text = base + nonce;
    const hash = crypto.createHash('sha256').update(text).digest('hex');
    if (hash.startsWith('00')) {
      return nonce;
    }
  }
}

// Parse str to CryptoJS-style word array (big-endian 32-bit words)
function parseStringToWordArray(text) {
  const words = [];
  for (let i = 0; i < text.length; i++) {
    const wordIndex = i >> 2;
    while (words.length <= wordIndex) words.push(0);
    const charCode = text.charCodeAt(i) & 0xff;
    const shift = 24 - (i % 4) * 8;
    words[wordIndex] |= (charCode << shift);
  }
  return words;
}

function aesEncrypt(plaintext, str16) {
  const keyWords = parseStringToWordArray(str16);
  const key = Buffer.concat(keyWords.map(w => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(w >>> 0, 0);
    return b;
  }));
  const iv = Buffer.from('30303030303030303030303030303030', 'hex'); // '0000' * 4 = 16 bytes of '0'
  // PKCS7 pad
  const padLen = 16 - (plaintext.length % 16);
  const padded = Buffer.concat([
    Buffer.from(plaintext, 'utf8'),
    Buffer.alloc(padLen, padLen),
  ]);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  cipher.setAutoPadding(false);
  const enc = Buffer.concat([cipher.update(padded), cipher.final()]);
  return enc.toString('hex');
}

function rsaEncryptKey(str16, pubKey) {
  const encrypted = crypto.publicEncrypt(
    { key: pubKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(str16, 'utf8')
  );
  return encrypted.toString('hex');
}

function getW(setLeft, lotNumber, powMsg, powSign, str16, pubKey) {
  const userresponse = setLeft / 1.0059466666666665 + 2;
  const lotKey = lotNumber.slice(26, 30) + lotNumber.slice(7, 11);
  const lotValue = lotNumber.slice(6, 14);

  const plaintext =
    '{"setLeft":' + setLeft +
    ',"passtime":1887,"userresponse":' + userresponse +
    ',"device_id":"","lot_number":"' + lotNumber +
    '","pow_msg":"' + powMsg +
    '","pow_sign":"' + powSign +
    '","geetest":"captcha","lang":"zh","ep":"123","biht":"1426265548",' +
    '"gee_guard":{"roe":{"aup":"3","sep":"3","egp":"3","auh":"3","rew":"3","snh":"3","res":"3","cdc":"3"}},' +
    '"YciC":"P3Vn","' + lotKey + '":"' + lotValue +
    '","em":{"ph":0,"cp":0,"ek":"11","wd":1,"nt":0,"si":0,"sc":0}}';

  const aesResult = aesEncrypt(plaintext, str16);
  const rsaResult = rsaEncryptKey(str16, pubKey);
  return aesResult + rsaResult;
}

// ─── GeeTest CAPTCHA flow ─────────────────────────────────────────────────────
async function geetestLoad(captchaId, challenge) {
  const cb = `geetest_${Date.now()}`;
  const url = new URL(`${CAPTCHA_API_URL}/load`);
  url.searchParams.set('captcha_id', captchaId);
  url.searchParams.set('challenge', challenge);
  url.searchParams.set('client_type', 'android');
  url.searchParams.set('callback', cb);

  const resp = await fetch(url.toString());
  const text = await resp.text();
  const m = text.match(/geetest_\d+\(([\s\S]*)\)/);
  if (m) return JSON.parse(m[1]);
  return null;
}

async function geetestVerify(captchaId, challenge, lotNumber, payload, processToken, w) {
  const cb = `geetest_${Date.now()}`;
  const url = new URL(`${CAPTCHA_API_URL}/verify`);
  url.searchParams.set('callback', cb);
  url.searchParams.set('captcha_id', captchaId);
  url.searchParams.set('challenge', challenge);
  url.searchParams.set('client_type', 'android');
  url.searchParams.set('lot_number', lotNumber);
  url.searchParams.set('payload', payload);
  url.searchParams.set('process_token', processToken);
  url.searchParams.set('payload_protocol', '1');
  url.searchParams.set('pt', '1');
  url.searchParams.set('w', w);

  const resp = await fetch(url.toString());
  const text = await resp.text();
  const m = text.match(/geetest_\d+\(([\s\S]*)\)/);
  if (m) return JSON.parse(m[1]);
  return null;
}

async function geetestAutoVerify(captchaId, challenge) {
  const pubKey = getGeetestRsaKey();

  const loadData = await geetestLoad(captchaId, challenge);
  if (!loadData || loadData.status !== 'success') return null;

  const data = loadData.data || {};
  const lotNumber = data.lot_number;
  const payload = data.payload;
  const processToken = data.process_token;
  const powDetail = data.pow_detail || {};

  const str16 = getStr16();
  const powMsgBase = `${powDetail.version}|${powDetail.bits}|${powDetail.hashfunc}|${powDetail.datetime}|${captchaId}|${lotNumber}||`;
  const nonce = getPowMsgNonce(powMsgBase);
  const powMsg = powMsgBase + nonce;
  const powSign = crypto.createHash('sha256').update(powMsg).digest('hex');

  const w = getW(0, lotNumber, powMsg, powSign, str16, pubKey);

  const verifyResult = await geetestVerify(captchaId, challenge, lotNumber, payload, processToken, w);
  if (!verifyResult || verifyResult.status !== 'success') return null;

  const resultData = verifyResult.data || {};
  if (resultData.result !== 'success') return null;

  return resultData.seccode || null;
}

// ─── Main login flow ──────────────────────────────────────────────────────────
async function login(username, password) {
  const encPwd = rsaEncrypt(password);

  // Step 1: get captcha config
  const captchaConfig = await ssoCall('sso.get.captcha.type', {
    needCaptchaUrl: 'false',
    appId: IFLYTEK_APP_ID,
  });

  let captchaId = null;
  if (captchaConfig && captchaConfig.code === 'success') {
    try {
      const captchaConf = typeof captchaConfig.data.captchaConf === 'string'
        ? JSON.parse(captchaConfig.data.captchaConf)
        : captchaConfig.data.captchaConf;
      captchaId = captchaConf && captchaConf.gt;
    } catch (err) {
      console.error('[auth] Failed to parse captchaConf:', err.message);
    }
  }

  let tgt = null;
  let at = null;
  let userId = null;

  // Step 2: try geetest + sso.login.account.v2
  if (captchaId) {
    const challenge = generateUUID();
    const seccode = await geetestAutoVerify(captchaId, challenge);
    if (seccode) {
      const thirdCaptchaParam = JSON.stringify(seccode);
      const loginResp = await ssoCall('sso.login.account.v2', {
        appId: IFLYTEK_APP_ID,
        username,
        password: encPwd,
        encode: 'true',
        encodeType: 'R2/P',
        key: 'auto',
        useAreaExamNo: 'false',
        captchaType: 'third',
        thirdCaptchaParam,
      });
      if (loginResp && loginResp.code === 'success') {
        tgt = loginResp.data.tgt;
        at = loginResp.data.at;
        userId = loginResp.data.userId;
      }
    }
  }

  // Step 3: fallback to sso.login.account
  if (!tgt) {
    const loginResp = await ssoCall('sso.login.account', {
      username,
      password: encPwd,
      encode: 'true',
      encodeType: 'R2/P',
      key: 'auto',
      useAreaExamNo: 'false',
    });
    if (loginResp && loginResp.code === 'success') {
      tgt = loginResp.data.tgt;
      at = loginResp.data.at;
      userId = loginResp.data.userId;
    } else {
      throw new Error(`Login failed: ${loginResp && loginResp.message ? loginResp.message : 'unknown'}`);
    }
  }

  // Step 4: sso.login.tgt to get service AT
  const tgtResp = await ssoCall('sso.login.tgt', {
    tgt,
    appId: APP_ID,
    ncetAppId: NCET_APP_ID,
    client: 'android',
    deviceId: DEVICE_ID,
    osType: 'android',
    userAgent: '智学网学生端',
    userProxy: 'false',
    deviceName: 'Android Device',
    networkState: 'wifi',
    extInfo: JSON.stringify({ deviceId: DEVICE_ID.slice(0, 32) }),
  });

  let serviceAt = at;
  if (tgtResp && tgtResp.code === 'success') {
    serviceAt = tgtResp.data.at || at;
    userId = tgtResp.data.userId || userId;
  }

  // Step 5: casLogin — throws on failure (BUG 1)
  const casResult = await casLogin(userId, serviceAt, NCET_APP_ID);
  const token = casResult.token;
  if (!token) throw new Error('casLogin returned no token');
  userId = casResult.userId || userId;

  // Step 6: zxwxCasLogin (optional mhwToken) — use serviceAt (BUG 2)
  let mhwToken = null;
  try {
    const zxResp = await zxwxCasLogin(userId, serviceAt);
    if (zxResp && zxResp.success) {
      mhwToken = (zxResp.result && zxResp.result.token) ? zxResp.result.token : null;
    }
  } catch (err) {
    console.error('[auth] zxwxCasLogin failed:', err.message);
  }

  // Step 7: Save account (multi-account storage)
  addOrUpdateAccount({
    username,
    password,
    deviceId: DEVICE_ID,
    token,
    userId,
    mhwToken,
    tgt,
    userInfo: casResult.userInfo,
    clazzInfo: casResult.clazzInfo,
    cookies: {},
    savedAt: new Date().toISOString(),
  });

  return { token, userId, mhwToken, userInfo: casResult.userInfo, clazzInfo: casResult.clazzInfo, cookies: {} };
}

// ─── autoLogin ───────────────────────────────────────────────────────────────
async function autoLogin(username) {
  const targetUsername = username || getCurrentUsername();
  const account = getAccount(targetUsername);

  if (account && account.tgt) {
    setDeviceId(account.deviceId);
    try {
      const tgtResp = await ssoCall('sso.login.tgt', {
        tgt: account.tgt,
        appId: APP_ID,
        ncetAppId: NCET_APP_ID,
        client: 'android',
        deviceId: DEVICE_ID,
        osType: 'android',
        userAgent: '智学网学生端',
        userProxy: 'false',
        deviceName: 'Android Device',
        networkState: 'wifi',
        extInfo: JSON.stringify({ deviceId: DEVICE_ID.slice(0, 32) }),
      });

      if (tgtResp && tgtResp.code === 'success') {
        const serviceAt = tgtResp.data.at;
        const userId = tgtResp.data.userId || account.userId;

        let token = null;
        let casUserInfo = {};
        let casClazzInfo = {};
        try {
          const casResp = await casLogin(userId, serviceAt, NCET_APP_ID);
          token = casResp.token || null;
          casUserInfo = casResp.userInfo || {};
          casClazzInfo = casResp.clazzInfo || {};
        } catch (err) {
          console.error('[auth] autoLogin casLogin failed:', err.message);
          // Fall through to full login below
        }

        if (!token) {
          console.error('[auth] autoLogin: casLogin returned no token, falling back to full login');
          // Fall through to full login below
        } else {
          let mhwToken = account.mhwToken || null;
          try {
            const zxResp = await zxwxCasLogin(userId, serviceAt);
            if (zxResp && zxResp.success) {
              mhwToken = (zxResp.result && zxResp.result.token) ? zxResp.result.token : null;
            }
          } catch (err) {
            console.error('[auth] autoLogin zxwxCasLogin failed:', err.message);
          }

          addOrUpdateAccount(Object.assign({}, account, {
            token,
            userId,
            mhwToken,
            userInfo: casUserInfo,
            clazzInfo: casClazzInfo,
            savedAt: new Date().toISOString(),
          }));
          return { token, userId, mhwToken, userInfo: casUserInfo, clazzInfo: casClazzInfo, cookies: account.cookies || {} };
        }
      }
    } catch (err) {
      console.error('[auth] autoLogin TGT path failed:', err.message);
    }
  }

  // Fall back to full login
  if (account && account.username && account.password) {
    return login(account.username, account.password);
  }
  if (account && account.username) {
    throw new Error('该账号没有可用的登录凭证，请用「＋ 新增账户」重新登录');
  }
  throw new Error('未选择账号，请先登录');
}

// ─── Exports ─────────────────────────────────────────────────────────────────
module.exports = {
  login,
  autoLogin,
  getConfig,
  saveConfig,
  getAccounts,
  getCurrentUsername,
  getCurrentAccount,
  getAccount,
  setCurrentUsername,
  addOrUpdateAccount,
  removeAccount,
  getPreference,
  setPreference,
  generateAuthToken,
  makeCasHeaders,
  generateShieldSign,
  makeShieldHeaders,
  DEVICE_ID,
  APP_ID,
};
