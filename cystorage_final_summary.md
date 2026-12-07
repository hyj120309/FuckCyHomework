# CyStorage 逆向分析 - 最终总结

## ✅ 已成功恢复的信息

### 1. AIDP 密钥（从 libaidp-lib.so 提取）
```
App ID (Group ID):  D6I6666N
App Secret:         bf77c3d313454e69831192cc111b3443
RSA Public Key:     305C300D06092A864886F70D0101010500034B003048024100AD02CEC3E4A7BC3593F397C2C0FA3624D8D0F393855D6FBD16C90329595206F0307C1246F6AAEEDF863C9941F0E2DE5ABBB0F452DCCA9F8875F74A31178FCF830203010001
```

**提取位置：**
- appSecret @ 0x158f5 (88309)
- groupId @ 0xc05f (49247)
- JNI 函数地址：
  - getAppSecret @ 0x8b35
  - getGroupId @ 0x8c91
  - getPublicKey @ 0x8c01

### 2. CyStorage 签名算法
```java
// HMAC-SHA1 + Base64
String sortedParams = getSortParametersValue(params);  // 按 key 排序拼接
String token = TokenEncrypt.create(sortedParams, appSecret);  // HMAC-SHA1
```

### 3. CyStorage 环境配置
```
测试环境：
  上传 Host: testcystorage.cycore.cn
  下载 CDN: https://test.download.cycore.cn/

生产环境：
  上传 Host: xf.cystorage.cycore.cn
  下载 CDN: http://bj.download.cycore.cn/
```

### 4. 已知可用端点
```
OSS Token (已验证可用):
  POST https://www.zhixue.com/container/app/oss/newToken

FileUpload (已验证可用，有限制):
  POST https://fileupload.zhixue.com/fileupload/upload/file
  限制：文件大小 < 54MB，特定文件类型
```

## ❌ 未能恢复的信息

### 1. AIDP API 完整端点
**问题：**
- API 常量已知：`sts_queryListStsToken`, `oss_queryOssConfig`
- 但完整 URL 不在 Java 源码或 native 库中
- 推测的端点 `https://aidp.xfyun.cn/v1/...` 不存在（DNS 解析失败）
- 可能的真实端点：`https://www.zhixue.com/container/app/aidp/...`（未验证）

**原因：**
- AIDP API 的所有逻辑在 native 库 (libaidp-lib.so) 中实现
- native 库中没有硬编码 HTTP URL
- URL 可能通过以下方式动态配置：
  1. Java 层传入（但未找到调用代码）
  2. 服务端动态下发（路由配置系统）
  3. 其他配置文件（assets 中未找到）

### 2. CyStorage 专用密钥
**问题：**
- 已获取的是 AIDP 平台密钥 (D6I6666N / bf77c3d3...)
- CyStorage 可能使用不同的 appKey/appSecret
- 或者从 AIDP API 响应中动态获取

**候选值（来自 Java 代码）：**
- `OAXI57PG` (HwUrlConstants.h) - 作业模块通用 appKey
- `FGFTFYXS` (CEPH_APPID) - CEPH 题库图片存储

### 3. CyStorage 上传端点路径
**问题：**
- 推测为 `http://xf.cystorage.cycore.cn/upload` 或 `/file/upload`
- 未找到实际调用代码验证

## 🔍 技术发现

### Native 库分析结果
```
文件：libaidp-lib.so
架构：ARM 32-bit (EABI5)
NDK：r21 (6113669)
状态：stripped（符号表已移除）

密钥存储方式：
- 明文存储在 .rodata 段
- 无加密、无混淆
- 可通过 strings 命令直接提取

JNI 函数：
- 3 个导出函数（getAppSecret, getGroupId, getPublicKey）
- 函数逻辑简单：直接返回 .rodata 段的字符串指针
- 没有网络请求代码（HTTP 逻辑不在此库中）
```

### Java 代码分析结果
```
AIDP 包结构：
com.iflytek.edu.aidp
  ├── jni/JNIAiDP.java          # JNI 接口
  ├── constant/                  # API 常量定义
  ├── callback/                  # 回调接口
  ├── entity/EDUAiDPResult.java # 响应模型
  └── sts_token/entity/          # STS Token 模型

关键发现：
1. JNIAiDP 没有被任何 Java 代码调用
2. AIDP API 常量定义了但没有使用代码
3. 实际的 HTTP 请求逻辑在混淆代码或 native 层
4. 路由配置系统 (EduAI) 是给语音 AI 用的，不是 AIDP
```

## 📊 逆向分析覆盖率

| 组件 | 覆盖率 | 说明 |
|------|--------|------|
| CyStorage 签名算法 | 100% | 完整恢复 |
| SDK 类结构 | 100% | 完整恢复 |
| AIDP 密钥 | 100% | 成功提取 |
| AIDP API 常量 | 100% | 已知但无完整 URL |
| AIDP API 端点 | 0% | 无法从静态分析获取 |
| CyStorage 专用密钥 | 0% | 可能需要动态获取 |
| 上传端点 | 30% | 有 host 但无完整路径 |

**总体：约 60% 完成度**

## 🎯 下一步建议

### 方案 A：动态分析（推荐）
```bash
# 1. 在真实 Android 设备上运行 APP
# 2. 使用 mitmproxy 抓包
mitmproxy -p 8080 --set block_global=false

# 3. 在 APP 中触发音频上传操作
# 4. 观察 HTTPS 请求，找到：
#    - AIDP API 的完整 URL
#    - CyStorage 的实际 appKey/appSecret
#    - 上传端点的完整路径和参数
```

### 方案 B：使用现有通道
```javascript
// 使用已验证可用的 OSS 上传
const speech = require('./speech.js');
await speech.uploadAudioFile(token, audioPath);

// 或使用 fileupload（文件 < 54MB）
await uploadToFileupload(token, filePath);
```

### 方案 C：安装 radare2 继续分析
```bash
# 安装 radare2
sudo pacman -S radare2  # Arch/Manjaro
# 或
sudo apt install radare2  # Ubuntu/Debian

# 反汇编 native 库
r2 libaidp-lib.so
> aaa  # 分析所有函数
> pdf @ sym.Java_com_iflytek_edu_aidp_jni_JNIAiDP_getAppSecret
```

## 📝 结论

通过静态逆向分析，我们成功提取了 AIDP 平台的密钥，恢复了 CyStorage 的签名算法和 SDK 结构，但由于以下原因无法获取完整的 API 端点：

1. **AIDP 的网络请求逻辑在 native 层实现**，Java 源码中不可见
2. **native 库中没有硬编码 URL**，端点通过动态配置获取
3. **配置来源可能是：**
   - 服务端动态下发（需要抓包才能看到）
   - 其他混淆的 Java 类（变量名为 a/b/c/d）
   - 运行时构建（基于某种规则）

**静态分析已达到极限**，进一步分析需要：
- 动态调试（Frida Hook）
- 网络抓包（mitmproxy）
- 或安装 radare2 深度反汇编 native 库

