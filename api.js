'use strict';

/**
 * api.js - 科大讯飞中学作业学生端 API 请求模块
 *
 * 依赖: node-fetch@2 (CommonJS), uuid
 *   npm install node-fetch@2 uuid
 *
 * 认证流程:
 *   1. SSO 登录 (open.changyan.com) → 获取 TGT / AT
 *   2. casLogin → 获取业务 token
 *   3. 使用 token 调用各 API
 *
 * 所有端点来源:
 *   - api_doc/09-rest-endpoint-inventory.md (权威注册表)
 *   - api_doc/README.md
 *   - python/boomifly/login.py (请求模式参考)
 */

const fetch    = require('node-fetch');
const crypto   = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { URLSearchParams } = require('url');

// ============================================================
// 设备与应用常量 (每次进程启动时随机生成)
// ============================================================

const APP_ID      = 'zhixue_student';
const APP_PWD     = 'iflytek!@#123student'; // 用于 authtoken HMAC

const DEVICE_ID   = [
  uuidv4().replace(/-/g, '').slice(0, 16),
  uuidv4().replace(/-/g, '').slice(0, 16),
  uuidv4().replace(/-/g, '').slice(0, 16),
].join('-');

const DEVICE_ID_B64 = Buffer.from(`${uuidv4()}-${uuidv4()}`).toString('base64');

const BROWSER_VER = 'Android_3.0.0';
const CHANNEL_ID  = 'Android_official';
const USER_AGENT  = 'okhttp/4.9.0';

// MHW JSON body 的 base 对象 (对应 Python mhw_api_post)
const MHW_BASE_BODY_TMPL = {
  appId:             'OAXI57PG',
  appVersion:        '2.2.2298',
  packageName:       'com.iflytek.elpmobile.student',
  sucClientType:     'android',
  sysType:           'Android',
  sysVersion:        'Android Device',
  udid:              '',
};
// DEVICE_ID 将在运行时注入到 sucAccessDeviceId

module.exports.DEVICE_ID     = DEVICE_ID;
module.exports.DEVICE_ID_B64 = DEVICE_ID_B64;
module.exports.APP_ID        = APP_ID;

// ============================================================
// BASE URLs
// ============================================================

const BASE = {
  APP:          'https://app.zhixue.com/app/',  // 403 - NOT AVAILABLE (all app.zhixue.com/app/* return 403)
  STUDY:        'https://app.zhixue.com/study/',
  CONTAINER:    'https://www.zhixue.com/container/',
  POCKET:       'https://www.zhixue.com/apppocket/',
  MHW:          'https://mhw.zhixue.com/hw',           // MHW 作业接口 (不带尾斜杠)
  APP_HOMEWORK: 'https://app.zhixue.com/apphomework/stuapp/student/',
  MHW_MIDDLE:   'https://mhw.zhixue.com/homework_middle_service/stuapp/',
  SSO:          'https://open.changyan.com/sso/v1/api',
  PASS:         'https://pass.changyan.com/',
  NETGATE:      'https://api.zhixue.com/',
  FILEUPLOAD:   'https://fileupload.zhixue.com/fileupload/',
  LOG:          'https://www.zhixue.com/log/',
  ZXBDOWNLOAD:  'https://www.zhixue.com/zxbdownload/',
};

module.exports.BASE = BASE;

// ============================================================
// ENDPOINTS — 认证与登录
// ============================================================

const EP_AUTH = {
  login:                `${BASE.CONTAINER}app/login`,
  casLogin:             `${BASE.CONTAINER}app/login/casLogin`,
  zxwxCasLogin:         'https://www.zhixue.com/apppocket/app/login/zxwxCasLogin',
  getUserPlainInfo:     `${BASE.CONTAINER}app/login/getUserPlainInfo`,
  getLoginHistory:      `${BASE.CONTAINER}app/getLoginHistory`,
  stuWeakCheckLogin:    `${BASE.CONTAINER}app/stuWeakCheckLogin`,
  checkWeakPwd:         `${BASE.CONTAINER}app/pwd/checkWeakPwd`,
  modifyOriginPWD:      `${BASE.CONTAINER}app/modifyOriginPWD`,
  modifyPwd:            `${BASE.CONTAINER}app/pwd/modifyPwd`,
  modifyPwdV2:          `${BASE.CONTAINER}app/pwd/modifyPwd/v2`,
  sendSMS4Pwd:          `${BASE.CONTAINER}app/sendSMS4Pwd`,
  retrievePwd:          `${BASE.CONTAINER}app/retrievePwd`,
  mobilePhoneModifyPwd: `${BASE.CONTAINER}app/center/set/mobile-phone-modify-password`,
  validateRegx:         `${BASE.CONTAINER}app/validateRegx`,
  findPwd:              `${BASE.CONTAINER}login/findPwd?channel=ANDROID`,
  // 第三方登录
  thirdLogin:           `${BASE.CONTAINER}app/third/login`,
  thirdGetUserInfo:     `${BASE.CONTAINER}app/third/get_user_info`,
  thirdSendSms:         `${BASE.CONTAINER}app/third/send_sms`,
  thirdLoginWithBind:   `${BASE.CONTAINER}app/third/login_with_bind`,
  thirdLoginWithCreate: `${BASE.CONTAINER}app/third/login_with_create`,
  thirdBindList:        `${BASE.CONTAINER}app/third/bind_list`,
  thirdBind:            `${BASE.CONTAINER}app/third/bind`,
  thirdUnbind:          `${BASE.CONTAINER}app/third/unbind`,
  // 注册
  register:             `${BASE.CONTAINER}app/reg/register`,
  getImageCode:         `${BASE.CONTAINER}app/reg/getImageCode`,
  getSmsCode:           `${BASE.CONTAINER}app/reg/getSmsCode`,
  parentReg:            `${BASE.CONTAINER}reg/parent/reg?channel=ANDROID`,
  parentRegChild:       `${BASE.CONTAINER}reg/parent/regChild?channel=ANDROID`,
};

module.exports.EP_AUTH = EP_AUTH;

// ============================================================
// ENDPOINTS — 用户与个人中心
// ============================================================

const EP_USER = {
  personalInfos:          `${BASE.APP}homepage/personalInfos`,
  homeUserIndex:          `${BASE.APP}home/user/index`,
  checkName:              `${BASE.APP}user/checkName`,
  getMyIntegralDetail:    `${BASE.APP}home/user/getMyIntegralDetail`,
  sign:                   `${BASE.APP}home/user/sign`,
  isSign:                 `${BASE.APP}home/user/isSign`,
  addScoreByType:         `${BASE.APP}home/user/addScoreByType`,
  getScoreChangeList:     `${BASE.APP}mall/getScoreChangeList`,
  // 个人信息修改
  modifyUserInfo:         `${BASE.CONTAINER}app/common/user/modifyUserInfo`,
  modifyAvatar:           `${BASE.CONTAINER}app/common/user/modifyAvatar`,
  updateNickName:         `${BASE.CONTAINER}app/common/person/updateNickName`,
  isCanModifyNickName:    `${BASE.CONTAINER}app/common/person/isCanModifyNickName`,
  getUserRoleTag:         `${BASE.CONTAINER}app/common/person/getUserRoleTag`,
  updateUserRoleTag:      `${BASE.CONTAINER}app/common/person/updateUserRoleTag`,
  getPhaseGrade:          `${BASE.CONTAINER}app/common/person/getPhaseGrade`,
  addOrUpdatePhaseGrade:  `${BASE.CONTAINER}app/common/person/addOrUpdatePhaseGrade`,
  addOrUpdateUserArea:    `${BASE.CONTAINER}app/common/person/addOrUpdateUserArea`,
  // 手机号管理
  modifyMobile:           `${BASE.CONTAINER}app/common/user/modifyMobile`,
  sendSMS4Mobile:         `${BASE.CONTAINER}app/common/user/sendSMS4Mobile`,
  checkSMS4Mobile:        `${BASE.CONTAINER}app/common/user/checkSMS4Mobile`,
  sendSMS:                `${BASE.CONTAINER}app/common/user/sendSMS`,
  // 绑定账号/家长
  getBindUsers:           `${BASE.CONTAINER}app/center/getBindUsers`,
  addBindUsers:           `${BASE.CONTAINER}app/center/addBindUsers`,
  changeCurrentUser:      `${BASE.CONTAINER}app/center/changeCurrentUser`,
  unbindUsers:            `${BASE.CONTAINER}app/center/unbindUsers`,
  configUnbind:           `${BASE.CONTAINER}app/config/unbind`,
  bindParentNew:          `${BASE.CONTAINER}app/par/bindParentNew`,
  unbindParent:           `${BASE.CONTAINER}app/par/unbindParent`,
  setChangeChildren:      `${BASE.CONTAINER}app/par/setChangeChildren`,
  // 一机多号
  oneDeviceCheckStatus:      `${BASE.CONTAINER}app/oneDevice/checkStatus`,
  oneDeviceSupportMulti:     `${BASE.CONTAINER}app/oneDevice/supportMultiAccountsById`,
  oneDeviceBind:             `${BASE.CONTAINER}app/oneDevice/bind`,
  // 省份/地区 (pocket)
  getProvinces:           `${BASE.POCKET}app/common/getProvinces`,
  getAreas:               `${BASE.POCKET}app/common/getAreas`,
  getSchools:             `${BASE.POCKET}app/common/getSchools`,
  pocketGetPhaseGrade:    `${BASE.POCKET}app/common/getPhaseGrade`,
  addOrUpdateUserTag:     `${BASE.POCKET}app/common/addOrUpdateUserTag`,
  getUserCertifyInfo:     `${BASE.POCKET}app/common/getUserCertifyInfo`,
  getRemindOfAttendCourse:`${BASE.POCKET}course/user/getRemindOfAttendCourse`,
  courseGetProvinces:     `${BASE.POCKET}course/user/getProvinces`,
  courseGetAreas:         `${BASE.POCKET}course/user/getAreas`,
  // 授权
  getAuthorizationStatus: `${BASE.POCKET}app/authorization/getAuthorizationStatus`,
  pocketAddAuthorization: `${BASE.POCKET}app/authorization/addAuthorization`,
  cancelAuthorization:    `${BASE.POCKET}app/authorization/cancelAuthorization`,
  addAuthorization:       `${BASE.CONTAINER}app/account/addAuthorization`,
  // 身份验证配置
  getIdentityVerificationConfig: `${BASE.CONTAINER}app/common/getIdentityVerificationConfig`,
  getPersonalIdentityUrl:        `${BASE.CONTAINER}app/common/getPersonalIdentityUrl`,
};

module.exports.EP_USER = EP_USER;

// ============================================================
// ENDPOINTS — 作业
// ============================================================

const EP_HOMEWORK = {
  // MHW 作业接口 (POST JSON, token 在 body)
  mhwSubjects:    `${BASE.MHW}/answer/homework/subjects`,
  mhwList:        `${BASE.MHW}/answer/homework/list`,
  mhwDetail:      `${BASE.MHW}/answer/homework/detail`,
  mhwAuthority:   `${BASE.MHW}/auth/getHomeworkAuthority`,
  // APP_HOMEWORK 接口 (POST form, token 在 body/params)
  getUploadType:     `${BASE.APP_HOMEWORK}getUploadType`,
  getHomeworkList:   `${BASE.APP_HOMEWORK}getHomeworkList`,
  getHomeworkDetail: `${BASE.APP_HOMEWORK}getHomeworkDetail`,
  // MHW_MIDDLE 接口 (POST form)
  middleGetUploadType: `${BASE.MHW_MIDDLE}getUploadType`,
};

module.exports.EP_HOMEWORK = EP_HOMEWORK;

// ============================================================
// ENDPOINTS — 学习
// ============================================================

const EP_LEARNING = {
  getCollection:        `${BASE.APP}learning/getCollection`,
  getCollectionSummary: `${BASE.APP}learning/getCollectionSummary`,
  getPress:             `${BASE.APP}student/get/press`,
  learningRecordList:   `${BASE.APP}student/learning/record/list`,
  savePress:            `${BASE.STUDY}learning/save/press`,
  getPresses:           `${BASE.APP}student/get/presses`,
  getStudyMissionList:  `${BASE.APP}mission/getStudyMissionListWithType`,
};

module.exports.EP_LEARNING = EP_LEARNING;

// ============================================================
// ENDPOINTS — 作文/Essay
// ============================================================

const EP_ESSAY = {
  getGrade:     `${BASE.APP}essay/getGrade`,
  getForm:      `${BASE.APP}essay/getForm`,
  getEssayList: `${BASE.APP}essay/getEssayList`,
  getEssay:     `${BASE.APP}essay/getEssay`,
  like:         `${BASE.APP}essay/like`,
  dislike:      `${BASE.APP}essay/dislike`,
};

module.exports.EP_ESSAY = EP_ESSAY;

// ============================================================
// ENDPOINTS — 社交 (SNS)
// ============================================================

const EP_SNS = {
  post:              `${BASE.CONTAINER}app/sns/post`,
  getMyPosts:        `${BASE.CONTAINER}app/sns/getMyPosts`,
  getMyMsg:          `${BASE.CONTAINER}app/sns/getMyMsg`,
  getMyMsgCount:     `${BASE.CONTAINER}app/sns/getMyMsgCount`,
  getMyFavorites:    `${BASE.CONTAINER}app/sns/getMyFavorites`,
  getHomeRCMD:       `${BASE.CONTAINER}app/sns/getHomeRCMD`,
  getPosts:          `${BASE.CONTAINER}app/sns/getPosts`,
  getPostInfo:       `${BASE.CONTAINER}app/sns/getPostInfo`,
  getPostDetail:     `${BASE.CONTAINER}app/sns/getPostDetail`,
  getReplies:        `${BASE.CONTAINER}app/sns/getReplies`,
  replyPost:         `${BASE.CONTAINER}app/sns/replyPost`,
  like:              `${BASE.CONTAINER}app/sns/like`,
  favorite:          `${BASE.CONTAINER}app/sns/favorite`,
  report:            `${BASE.CONTAINER}app/sns/report`,
  removePost:        `${BASE.CONTAINER}app/sns/removePost`,
  viewPost:          `${BASE.CONTAINER}app/sns/viewPost`,
  sharePost:         `${BASE.CONTAINER}app/sns/sharePost`,
  getRelatedPosts:   `${BASE.CONTAINER}app/sns/getRelatedPosts`,
  getRelatedPostsNew:`${BASE.CONTAINER}app/sns/getRelatedPostsNew`,
  getBoardInfo:      `${BASE.CONTAINER}app/sns/getBoardInfo`,
  getBoards:         `${BASE.CONTAINER}app/sns/getBoards`,
  getBlackboardPosts:`${BASE.CONTAINER}app/sns/getBlackboardPosts`,
  personalInfo:      `${BASE.CONTAINER}app/sns/personal/info`,
  personalRecentTrends:`${BASE.CONTAINER}app/sns/personal/recentTrends`,
  personalSendFlower:`${BASE.CONTAINER}app/sns/personal/sendFlower`,
  getUserScore:      `${BASE.CONTAINER}app/sns/getUserScore`,
  getMyHasNewPost:   `${BASE.CONTAINER}app/sns/getMyHasNewPost`,
  clazzTeachers:     `${BASE.CONTAINER}app/sns/clazzInteraction/teachers`,
  // 分享/转发
  share:             `${BASE.CONTAINER}app/socialFwd/share`,
  replyRingRecord:   `${BASE.CONTAINER}app/socialFwd/replyRingRecord`,
  reportSpitslot:    `${BASE.CONTAINER}app/socialFwd/reportSpitslot`,
  bingoShare:        `${BASE.CONTAINER}app/event/bingo/share`,
};

module.exports.EP_SNS = EP_SNS;

// ============================================================
// ENDPOINTS — 支付与商城
// ============================================================

const EP_PAYMENT = {
  getUserItems:        `${BASE.STUDY}pay/user/getUserItems`,
  getUserVouchers:     `${BASE.STUDY}pay/user/getUserVouchers`,
  getNCEEVouchers:     `${BASE.APP}pay/user/getNCEEVouchers`,
  getTicketsCount:     `${BASE.CONTAINER}app/common/user/getTicketsCount`,
  getVouchers:         `${BASE.CONTAINER}app/common/user/getVouchers`,
  getExperiences:      `${BASE.CONTAINER}app/common/user/getExperiences`,
  getVouchersByType:   `${BASE.CONTAINER}app/common/user/getVouchersByType`,
  consumeVoucherCDkey: `${BASE.CONTAINER}app/common/user/consumeVoucherCDkey`,
  getPayHistory:       `${BASE.CONTAINER}app/common/getPayHistory`,
  mallLogin:           `${BASE.CONTAINER}app/mall/login`,
  mallGetLoginUrl:     `${BASE.CONTAINER}mall/getLoginUrl`,
  getOrders:           `${BASE.CONTAINER}app/order/getOrders`,
  getOrderInfo:        `${BASE.CONTAINER}app/order/getOrderInfo`,
  deleteOrder:         `${BASE.CONTAINER}app/order/deleteOrder`,
  addressList:         `${BASE.CONTAINER}app/address/list`,
  getLogisticsDetail:  `${BASE.POCKET}course/user/getLogisticsDetail`,
  // 框架支付
  getPayInfo:          'https://www.zhixue.com/apipayment/apppay/getPayInfo',
  paySuccess:          'https://www.zhixue.com/apipayment/apppay/paySuccess',
  confirmPayStatus:    'https://www.zhixue.com/apipayment/apppay/confirmPayStatus',
  payOrderDetail:      'https://www.zhixue.com/apipayment/order/detail',
};

module.exports.EP_PAYMENT = EP_PAYMENT;

// ============================================================
// ENDPOINTS — 错题本
// ============================================================

const EP_ERRORBOOK = {
  getSubjects:       `${BASE.CONTAINER}app/errorbook/getSubjects`,
  getErrorbook:      `${BASE.CONTAINER}app/errorbook/getErrorbook`,
  photoGetAlbum:     `${BASE.CONTAINER}app/errorbook/photo/getAlbum`,
  photoUpload:       `${BASE.CONTAINER}app/errorbook/photo/upload`,
  photoDelete:       `${BASE.CONTAINER}app/errorbook/photo/delete`,
  deleteWrongTopic:  `${BASE.CONTAINER}app/errorbook/deleteWrongTopic`,
};

module.exports.EP_ERRORBOOK = EP_ERRORBOOK;

// ============================================================
// ENDPOINTS — 系统与配置
// ============================================================

const EP_SYSTEM = {
  serverInfo:            `${BASE.APP}system/serverInfo`,
  getBannerList:         `${BASE.CONTAINER}app/common/getBannerList`,
  getStartPage:          `${BASE.CONTAINER}app/getStartPage`,
  commonSign:            `${BASE.CONTAINER}app/common/sign`,
  commonGetStatus:       `${BASE.CONTAINER}app/common/getStatus`,
  commonDaily:           `${BASE.CONTAINER}app/common/daily`,
  getNewMenuList:        `${BASE.CONTAINER}app/common/getNewMenuList`,
  getMenuList:           `${BASE.CONTAINER}app/common/getMenuList`,
  getMenuByTag:          `${BASE.CONTAINER}app/common/getMenuByTag`,
  getPopupsList:         `${BASE.CONTAINER}app/common/getPopupsList`,
  getModuleList:         `${BASE.CONTAINER}app/common/getModuleList`,
  getAppConfig:          `${BASE.CONTAINER}app/getAppConfig`,
  getAppConfigForCia:    `${BASE.CONTAINER}app/getAppConfigForCia`,
  getOnOff:              `${BASE.CONTAINER}app/config/getOnOff`,
  getHomePageEntryConfig:`${BASE.CONTAINER}app/config/getHomePageEntryConfig`,
  checkUpdate:           `${BASE.CONTAINER}app/checkUpdate`,
  checkUpdateByInfo:     `${BASE.CONTAINER}app/checkUpdateByInfo`,
  getUpdateType:         `${BASE.CONTAINER}app/getUpdateType`,
  getModuleUpdateInfo:   `${BASE.CONTAINER}app/getModuleUpdateInfo`,
  appDownloadUrl:        `${BASE.CONTAINER}app/appDownloadUrl`,
  fetchAppConfig:        'https://api.zhixue.com/api-appconfig/fetchAppConfig',
  // 通知消息
  getMyHasNewMessage:       `${BASE.CONTAINER}app/common/getMyHasNewMessage`,
  getMyHasNewMessages:      `${BASE.CONTAINER}app/common/getMyHasNewMessages`,
  getMyNoticeMessageAll:    `${BASE.CONTAINER}app/common/getMyNoticeMessageAll`,
  getMyActivityMessagePager:`${BASE.CONTAINER}app/common/getMyActivityMessagePager`,
  // 用户行为
  useraction:            `${BASE.APP}stat/useraction`,
  batchCreateLog:        'https://www.zhixue.com/log/userActionLog/batchCreate1',
  // Tinker 热补丁
  getPatchInfo:          `${BASE.ZXBDOWNLOAD}tinkerPatch/getPatchInfo`,
  updatePatchInfo:       `${BASE.ZXBDOWNLOAD}tinkerPatch/updatePatchInfo`,
  // 自动批改
  photoMarkingSituation: 'https://www.zhixue.com/automarkingstudent/app/photoMarking/situation',
  // 反馈
  submitFeedback:           'https://www.zhixue.com/apikdktactivity/feedback/submitFeedback',
  getFeedbackReplyList:     'https://www.zhixue.com/apikdktactivity/feedback/getFeedbackReplyList',
  getFeedbackRemind:        'https://www.zhixue.com/apikdktactivity/feedback/getFeedbackRemind',
};

module.exports.EP_SYSTEM = EP_SYSTEM;

// ============================================================
// ENDPOINTS — OSS 存储
// ============================================================

const EP_OSS = {
  token:    'https://www.zhixue.com/container/app/oss/token',
  newToken: 'https://www.zhixue.com/container/app/oss/newToken',
  upload:   BASE.FILEUPLOAD,
};

module.exports.EP_OSS = EP_OSS;

// ============================================================
// 认证工具函数
// ============================================================

/**
 * 生成 authtoken = MD5(authguid + authtimestamp + APP_PWD)
 * 对应 Python: generate_auth_token()
 */
function generateAuthToken(authGuid, authTimestamp) {
  return crypto
    .createHash('md5')
    .update(authGuid + authTimestamp + APP_PWD, 'utf8')
    .digest('hex');
}

/**
 * 构造标准认证请求头 (适用于 container / app / study 接口)
 * 对应 Python: api_get / api_post_form 中的 headers 构造
 * @param {string} [token] - 业务 token (sucUserToken)
 * @returns {Object}
 */
function buildAuthHeaders(token) {
  const authGuid      = uuidv4();
  const authTimestamp = String(Date.now());
  const authToken     = generateAuthToken(authGuid, authTimestamp);

  const headers = {
    'User-Agent':       USER_AGENT,
    'Accept':           'application/json',
    'authbizcode':      '0001',
    'authguid':         authGuid,
    'authtimestamp':    authTimestamp,
    'authtoken':        authToken,
    'sucOriginAppKey':  APP_ID,
    'deviceId':         DEVICE_ID,
    'browserVersion':   BROWSER_VER,
    'channelId':        CHANNEL_ID,
    'appName':          'com.iflytek.elpmobile.student',
    'deviceMac':        DEVICE_ID_B64,
  };

  if (token) {
    headers['sucUserToken'] = token;
    headers['Authorization'] = token;
  }

  return headers;
}

module.exports.buildAuthHeaders = buildAuthHeaders;
module.exports.generateAuthToken = generateAuthToken;

// ============================================================
// apiGet — 标准 GET 请求
// ============================================================

/**
 * 向任意 URL 发起 GET 请求，自动附加认证头和 token 参数。
 * @param {string}  url
 * @param {string}  [token]   - 业务 token
 * @param {Object}  [params]  - 查询参数 (token 会自动注入)
 * @param {string}  [cookies] - Cookie 字符串
 * @returns {Promise<{success: boolean, data: any, statusCode: number, method: string}>}
 */
async function apiGet(url, token, params, cookies) {
  const qp = Object.assign({}, params);
  if (token && !qp.token) qp.token = token;

  const qs = new URLSearchParams(qp).toString();
  const fullUrl = qs ? `${url}?${qs}` : url;

  const headers = buildAuthHeaders(token);
  if (cookies) headers['Cookie'] = cookies;

  try {
    const res  = await fetch(fullUrl, { method: 'GET', headers, timeout: 30000 });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { data = text; }
    const success = res.ok && _isApiSuccess(data);
    return { success, data, statusCode: res.status, method: 'GET' };
  } catch (err) {
    return { success: false, data: null, statusCode: 0, method: 'GET', error: err.message };
  }
}

module.exports.apiGet = apiGet;

/**
 * mhwGet — 与 mhwRequest 同样的鉴权头，但用 GET + query 传参。
 * 旧版作业提交 /homework_middle_service/stuapp/submitHomework 就是 GET。
 */
async function mhwGet(url, token, params, cookies) {
  const authGuid      = uuidv4();
  const authTimestamp = String(Date.now());
  const authToken     = generateAuthToken(authGuid, authTimestamp);

  const qp = Object.assign({}, params);
  const qs = new URLSearchParams(qp).toString();
  const fullUrl = qs ? url + '?' + qs : url;

  const headers = {
    'User-Agent':    'okhttp/3.12.12',
    'Accept':        'application/json',
    'authbizcode':   '0001',
    'authguid':      authGuid,
    'authtimestamp': authTimestamp,
    'authtoken':     authToken,
    'Authorization': token || '',
    'sucUserToken':  token || '',
  };
  if (cookies) headers['Cookie'] = cookies;

  try {
    const res  = await fetch(fullUrl, { method: 'GET', headers, timeout: 30000 });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { data = text; }
    const success = res.ok && _isApiSuccess(data);
    return { success, data, statusCode: res.status, method: 'MHW_GET' };
  } catch (err) {
    return { success: false, data: null, statusCode: 0, method: 'MHW_GET', error: err.message };
  }
}

module.exports.mhwGet = mhwGet;

/**
 * mhwPostForm — 表单 POST（application/x-www-form-urlencoded）。
 * 旧版作业提交 /homework_middle_service/stuapp/submitHomework 用的就是这个，
 * 且 token 必须放在**表单字段**里（放 header 会报 3003 token不存在）。
 */
async function mhwPostForm(url, token, params, cookies) {
  const authGuid      = uuidv4();
  const authTimestamp = String(Date.now());
  const authToken     = generateAuthToken(authGuid, authTimestamp);

  const body = new URLSearchParams(params).toString();

  const headers = {
    'Content-Type':  'application/x-www-form-urlencoded',
    'User-Agent':    'okhttp/3.12.12',
    'Accept':        'application/json',
    'authbizcode':   '0001',
    'authguid':      authGuid,
    'authtimestamp': authTimestamp,
    'authtoken':     authToken,
    'Authorization': token || '',
    'sucUserToken':  token || '',
  };
  if (cookies) headers['Cookie'] = cookies;

  try {
    const res  = await fetch(url, { method: 'POST', headers, body, timeout: 30000 });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { data = text; }
    const success = res.ok && _isApiSuccess(data);
    return { success, data, statusCode: res.status, method: 'MHW_POST_FORM' };
  } catch (err) {
    return { success: false, data: null, statusCode: 0, method: 'MHW_POST_FORM', error: err.message };
  }
}

module.exports.mhwPostForm = mhwPostForm;

// ============================================================
// apiPost — 标准 POST form-urlencoded 请求
// ============================================================

/**
 * 向任意 URL 发起 POST (application/x-www-form-urlencoded) 请求。
 * @param {string}  url
 * @param {string}  [token]
 * @param {Object}  [params]
 * @param {string}  [cookies]
 * @returns {Promise<{success: boolean, data: any, statusCode: number, method: string}>}
 */
async function apiPost(url, token, params, cookies) {
  const body = Object.assign({}, params);
  if (token && !body.token) body.token = token;

  const headers = buildAuthHeaders(token);
  headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (cookies) headers['Cookie'] = cookies;

  try {
    const res  = await fetch(url, {
      method:  'POST',
      headers,
      body:    new URLSearchParams(body).toString(),
      timeout: 30000,
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { data = text; }
    const success = res.ok && _isApiSuccess(data);
    return { success, data, statusCode: res.status, method: 'POST' };
  } catch (err) {
    return { success: false, data: null, statusCode: 0, method: 'POST', error: err.message };
  }
}

module.exports.apiPost = apiPost;

// ============================================================
// tryRequest — 智能请求：先 GET，失败则 POST
// ============================================================

/**
 * 首先尝试 GET 请求；若 HTTP 非 200 或响应体中含错误码，则重试为 POST form-urlencoded。
 * 适合方法未知的端点（api_doc 中 Method: Unknown 的接口）。
 *
 * @param {string}  url
 * @param {string}  [token]
 * @param {Object}  [params]
 * @param {string}  [cookies]
 * @returns {Promise<{success: boolean, data: any, statusCode: number, method: string}>}
 */
async function tryRequest(url, token, params, cookies) {
  const getResult = await apiGet(url, token, params, cookies);

  // 若 GET 成功则直接返回
  if (getResult.success) return getResult;

  // GET 失败时降级为 POST
  const postResult = await apiPost(url, token, params, cookies);
  return postResult;
}

module.exports.tryRequest = tryRequest;

// ============================================================
// mhwRequest — MHW 专用 JSON POST 请求
// ============================================================

/**
 * 向 MHW (mhw.zhixue.com/hw) 发起 POST 请求，body 为 JSON。
 * Token 仅放在请求头 (Authorization + sucUserToken)，不放入 body。
 * 对应 Python: mhw_api_post()
 *
 * 响应结构: { code: "000000", result: ..., time: ..., traceId: ... }
 * 使用 extractData(res.data) 取出 result 字段。
 *
 * @param {string}  url      - 完整 URL（如 EP_HOMEWORK.mhwSubjects）
 * @param {string}  token    - 业务 token (放 header，不放 body)
 * @param {Object}  [params] - 放入 body.params 的参数 (不含 token)
 * @param {string}  [cookies]
 * @returns {Promise<{success: boolean, data: any, statusCode: number, method: string}>}
 */
async function mhwRequest(url, token, params, cookies) {
  const authGuid      = uuidv4();
  const authTimestamp = String(Date.now());
  const authToken     = generateAuthToken(authGuid, authTimestamp);

  // Token goes in HEADERS only (not in body.base or body.params).
  // Mirrors Python mhw_api_post exactly.
  const bodyObj = {
    base: Object.assign({ sucAccessDeviceId: DEVICE_ID }, MHW_BASE_BODY_TMPL),
    params: Object.assign({}, params),
  };

  const headers = {
    'Content-Type':  'application/json; charset=UTF-8',
    'User-Agent':    'okhttp/3.12.12',
    'Accept':        'application/json',
    'authbizcode':   '0001',
    'authguid':      authGuid,
    'authtimestamp': authTimestamp,
    'authtoken':     authToken,
    'Authorization': token || '',
    'sucUserToken':  token || '',
  };
  if (cookies) headers['Cookie'] = cookies;

  try {
    const res  = await fetch(url, {
      method:  'POST',
      headers,
      body:    JSON.stringify(bodyObj),
      timeout: 30000,
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { data = text; }
    const success = res.ok && _isApiSuccess(data);
    return { success, data, statusCode: res.status, method: 'MHW_POST' };
  } catch (err) {
    return { success: false, data: null, statusCode: 0, method: 'MHW_POST', error: err.message };
  }
}

module.exports.mhwRequest = mhwRequest;

// ============================================================
// mhwRequestRaw — MHW JSON POST with raw params (no stringify nested arrays)
// ============================================================

/**
 * Same as mhwRequest but params are NOT cloned/converted — useful when
 * params contain arrays/objects that must stay as JSON arrays (not strings).
 *
 * Used by spoken homework submit where spokenAnswerList must be an array.
 *
 * @param {string}  url
 * @param {string}  token
 * @param {Object}  paramsRaw  - will be used directly in body.params (not cloned)
 * @param {string}  [cookies]
 * @returns {Promise<{success: boolean, data: any, statusCode: number, method: string}>}
 */
async function mhwRequestRaw(url, token, paramsRaw, cookies) {
  const authGuid      = uuidv4();
  const authTimestamp = String(Date.now());
  const authToken     = generateAuthToken(authGuid, authTimestamp);

  const bodyObj = {
    base:   Object.assign({ sucAccessDeviceId: DEVICE_ID }, MHW_BASE_BODY_TMPL),
    params: paramsRaw,  // use directly — no Object.assign clone
  };

  const headers = {
    'Content-Type':  'application/json; charset=UTF-8',
    'User-Agent':    'okhttp/3.12.12',
    'Accept':        'application/json',
    'authbizcode':   '0001',
    'authguid':      authGuid,
    'authtimestamp': authTimestamp,
    'authtoken':     authToken,
    'Authorization': token || '',
    'sucUserToken':  token || '',
  };
  if (cookies) headers['Cookie'] = cookies;

  try {
    const res  = await fetch(url, {
      method:  'POST',
      headers,
      body:    JSON.stringify(bodyObj),
      timeout: 30000,
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { data = text; }
    const success = res.ok && _isApiSuccess(data);
    return { success, data, statusCode: res.status, method: 'MHW_RAW' };
  } catch (err) {
    return { success: false, data: null, statusCode: 0, method: 'MHW_RAW', error: err.message };
  }
}

module.exports.mhwRequestRaw = mhwRequestRaw;

// ============================================================
// 内部辅助: 判断 API 层是否成功
// ============================================================

/**
 * 检测响应体中的业务成功标记。
 * 服务端可能用多种字段表达成功（code/isSuccess/success/errorCode）。
 * @param {any} data - 已解析的 JSON 对象
 * @returns {boolean}
 */
function _isApiSuccess(data) {
  if (!data) return false;
  const code = data.code;
  // mhw uses "000000" as success code
  if (code === '000000') return true;
  // standard container/pocket use 0 or "0"
  if (code === 0 || code === '0' || code === '0000') return true;
  // other common patterns
  if (data.success === true && !data.errorCode) return true;
  if (data.isSuccess === true) return true;
  if (code === 200 || code === '200') return true;
  // non-JSON / no code field: don't block
  if (code === undefined && data.success === undefined && data.isSuccess === undefined) return true;
  return false;
}

/**
 * 从 API 响应中提取业务数据，兼容两种结构：
 *   - mhw: 数据在 "result" 字段
 *   - container/pocket: 数据在 "data" 字段
 * @param {any} data - 已解析的 JSON 对象
 * @returns {any}
 */
function extractData(data) {
  if (!data) return null;
  // mhw uses "result" field
  if (data.result !== undefined) return data.result;
  // container/pocket use "data" field
  if (data.data !== undefined) return data.data;
  return null;
}

module.exports.extractData = extractData;
module.exports._isApiSuccess = _isApiSuccess;
