# App 端接入指南

本文档说明 App 端如何对接本仓库的热更新链路：从 GitHub 下载 `index.json` 和加密脚本，解密解压后得到明文 JS 并加载。

---

## 一、改动清单（先看这个）

| 序号 | 改动点 | 原来 | 现在 |
|---|---|---|---|
| 1 | 下载文件名 | `main.js.enc` | **`main.br`**（见 `index.json` 的 `script.path`） |
| 2 | `packageName` 类型 | 字符串 | **数组**（正式版 + `.beta` 测试版共用一份清单） |
| 3 | 密钥 | 64 位 hex | **9 位数字**，经 SHA-256 派生出 AES 密钥 |
| 4 | 解压 | gzip / 无 | **Brotli**（需加 `org.brotli:dec` 依赖） |
| 5 | 校验 | 可能只有一种 | **密文 sha256 + 明文 sha256 两道** |
| 6 | 版本比对 | 时间戳 | **语义化版本** `v1.0.1`，字符串比对即可 |

---

## 二、index.json 字段说明

```json
{
  "schema": 1,
  "packageName": ["com.x.hongguotv", "com.x.hongguotv.beta"],
  "script": {
    "path": "output/main.br",
    "size": 188789,
    "cipherSha256": "a500206b...",
    "plainSha256": "b0eb02f0...",
    "version": "v1.0.1",
    "builtAt": "2026-11-29 18:46:12 +08:00",
    "encoding": "br+aes-256-cbc"
  }
}
```

| 字段 | 用途 |
|---|---|
| `packageName` | **数组**，判断自己包名是否在内，不在则不更新 |
| `path` | 加密文件相对路径，拼到下载地址后面 |
| `size` | **密文**字节数，下载后立即校验（防截断） |
| `cipherSha256` | **密文** sha256，下载后立即校验（防损坏/替换） |
| `plainSha256` | **明文** sha256，解密解压后校验（防密钥错误） |
| `version` | 语义化版本，本地比对决定是否更新 |
| `builtAt` | 北京时间（UTC+8），仅展示用 |

---

## 三、加密文件格式（main.br）

```
偏移  长度  内容
0     4     MAGIC = "HGJS" (ASCII)
4     1     FORMAT_VERSION = 1
5     16    IV（AES 随机向量，每次不同，从文件读，不写死）
21    ...   密文（AES-256-CBC 加密后的 Brotli 数据）
```

## 四、密钥派生

```
AES key = SHA-256( UTF-8("你的9位数字") )  → 32 字节
```

CI 和 App 用**同一个 9 位数字**（ GitHub Secrets 里的 `SCRIPT_KEY`）。App 端硬编码同一个值。

---

## 五、完整流程

```
1. 下载 index.json
2. 校验 packageName（数组包含自己包名）
3. 比对 version，相同则跳过
4. 拼接下载地址，下载 main.br
5. 校验 size + cipherSha256        ← 下载后立即验，早发现错误
6. AES-256-CBC 解密（key=SHA256(pin), iv=文件头第5~20字节）
7. Brotli 解压 → 明文 JS
8. 校验 plainSha256                 ← 解压后验，确认内容身份
9. 保存到本地，记录 version，加载脚本
```

任何一步校验失败：放弃本次更新，保留旧脚本，不加载。

---

## 六、下载地址

raw 直链（国内建议走 gh-proxy 或自建代理）：

```
https://raw.githubusercontent.com/<owner>/HongGuoAPI-CI/main/index.json
https://raw.githubusercontent.com/<owner>/HongGuoAPI-CI/main/output/main.br
```

⚠️ 两个文件要走**同一个代理**；地址后加 `?t=<时间戳>` 绕过 CDN 缓存；下载失败时切换 raw ↔ gh-proxy 重试 1-2 次。

---

## 七、Android 代码（Java）

### 1. 依赖

```gradle
implementation 'org.brotli:dec:0.1'   // 纯 Java Brotli 解码器，无需 native so
```

### 2. 解密 + 解压

```java
private static final String PIN = "123456789"; // 与 GitHub Secrets 的 SCRIPT_KEY 一致

static byte[] decrypt(byte[] blob) throws Exception {
    if (blob.length < 21) throw new IOException("文件过短");
    if (!"HGJS".equals(new String(blob, 0, 4, StandardCharsets.US_ASCII)))
        throw new IOException("magic 不匹配");
    if (blob[4] != 1) throw new IOException("格式版本不支持");

    byte[] iv  = Arrays.copyOfRange(blob, 5, 21);
    byte[] enc = Arrays.copyOfRange(blob, 21, blob.length);

    // key = SHA-256(pin)
    byte[] key = MessageDigest.getInstance("SHA-256")
                     .digest(PIN.getBytes(StandardCharsets.UTF_8));
    Cipher aes = Cipher.getInstance("AES/CBC/PKCS5Padding"); // 对应 Node 的 PKCS7
    aes.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new IvParameterSpec(iv));
    byte[] compressed = aes.doFinal(enc);

    // Brotli 解压
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    try (BrotliInputStream br = new BrotliInputStream(new ByteArrayInputStream(compressed))) {
        byte[] buf = new byte[8192];
        int n;
        while ((n = br.read(buf)) != -1) out.write(buf, 0, n);
    }
    return out.toByteArray(); // 明文 JS
}
```

### 3. sha256 工具

```java
static String sha256(byte[] b) throws Exception {
    byte[] h = MessageDigest.getInstance("SHA-256").digest(b);
    StringBuilder sb = new StringBuilder();
    for (byte x : h) sb.append(String.format("%02x", x));
    return sb.toString();
}
```

### 4. 完整调用（含两道校验）

```java
JSONObject s = new JSONObject(indexJson);

// packageName 现在是数组
JSONArray pkgs = s.getJSONArray("packageName");
boolean allowed = false;
for (int i = 0; i < pkgs.length(); i++) {
    if (getPackageName().equals(pkgs.getString(i))) { allowed = true; break; }
}
if (!allowed) return; // 不是给这个包用的

JSONObject script = s.getJSONObject("script");
String version = script.getString("version");
if (version.equals(localVersion)) return; // 无更新

byte[] blob = httpGet(base + script.getString("path") + "?t=" + System.currentTimeMillis());

// 第一道：密文校验
if (blob.length != script.getInt("size")) throw new IOException("size mismatch");
if (!sha256(blob).equals(script.getString("cipherSha256")))
    throw new IOException("cipher sha mismatch");

// 解密 + 解压
byte[] js = decrypt(blob);

// 第二道：明文校验
if (!sha256(js).equals(script.getString("plainSha256")))
    throw new IOException("plain sha mismatch");

saveScript(js);
localVersion = version;
loadScript(js);
```

---

## 八、易踩的坑

1. **填充方式**：Node 的 `aes-256-cbc` 默认 PKCS7，Java 写 `AES/CBC/PKCS5Padding`（Java 的叫法，实际就是 PKCS7）。写错会报 `BadPaddingException` 或解出乱码。
2. **key 是 SHA-256 后的 32 字节**，不是把 9 位数字 ASCII 直接当 key，也不够 32 字节。
3. **解密得到的是 Brotli 数据，不是明文**——必须再解压一次。
4. **`packageName` 是数组**，老代码若用 `getString("packageName")` 会抛异常，必须改成 `getJSONArray`。
5. **文件名已从 `main.js.enc` 改为 `main.br`**，写死的下载路径要改，或始终用 `index.json` 里的 `path`（推荐）。
6. **版本是字符串** `v1.0.1`，直接比较字符串是否相等即可，不要当数字解析。
7. **IV 每次不同**，从文件第 5~20 字节读，不要缓存或写死。

---

## 九、相关文件

| 文件 | 说明 |
|---|---|
| `.github/workflows/pack.yml` | 打包工作流（丢任意 `.js` 到 `input/` 自动打包、自检、清理输入） |
| `.github/workflows/decrypt.yml` | 还原工作流（手动触发，输出 `hongguo<日时分>.zip`，保留 1 天） |
| `index.json` | CI 生成的清单 |
| `output/main.br` | CI 生成的加密产物 |
