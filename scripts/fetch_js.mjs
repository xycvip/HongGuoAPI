// 从 HongGuoAPI 仓库在线拉取加密脚本并按仓库 decrypt.yml 的方式解压，输出明文 main.js。
// 唯一真源：https://github.com/xycvip/HongGuoAPI 的 index.json + output/main.br
// 解压：HGJS 头 → AES-256-CBC 解密（key=SHA256(SCRIPT_KEY 9位数字)）→ Brotli 解压 → sha 校验。
// 解压算法与 HongGuoAPI/.github/workflows/decrypt.yml 完全一致。
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const MANIFEST_URL=process.env.JS_MANIFEST_URL||'https://raw.githubusercontent.com/xycvip/HongGuoAPI/main/index.json';
const OUT=process.env.JS_OUT||'main.js';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');

async function download(url){
  // file:// 仅用于本地测试；Actions 里走 https
  if(url.startsWith('file://'))return fs.readFileSync(new URL(url));
  const res=await fetch(url);
  if(!res.ok)throw new Error(`下载失败 HTTP ${res.status}: ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

console.log(`清单: ${MANIFEST_URL}`);
const manifestBytes=await download(MANIFEST_URL);
const manifest=JSON.parse(manifestBytes.toString('utf8'));
const script=manifest.script||{};
if(!script.path)throw new Error('index.json 缺少 script.path');

// 下载地址：优先清单里的 url，否则按 repo/branch/path 拼 raw 地址
let scriptUrl=script.url;
if(!scriptUrl){
  const repo=manifest.repo||'xycvip/HongGuoAPI';
  scriptUrl=`https://raw.githubusercontent.com/${repo}/main/${script.path}`;
}
console.log(`脚本: ${scriptUrl} (版本 ${script.version||'-'})`);
const blob=await download(scriptUrl);

// 密文完整性校验
if(sha(blob)!==script.cipherSha256)throw new Error('密文 sha 不匹配 index.json');

// HGJS 头：magic(4) + formatVersion(1) + iv(16) + encrypted
if(blob.subarray(0,4).toString('ascii')!=='HGJS')throw new Error('magic 不匹配（非 HGJS 格式）');
if(blob[4]!==1)throw new Error(`不支持的格式版本: ${blob[4]}`);

const pin=(process.env.SCRIPT_KEY||'').trim();
if(!/^\d{9}$/.test(pin))throw new Error('SCRIPT_KEY 必须是 9 位数字（HongGuoAPI 仓库的 secrets.SCRIPT_KEY）');
const key=crypto.createHash('sha256').update(pin,'utf8').digest();

const iv=blob.subarray(5,21);
const enc=blob.subarray(21);
const dec=crypto.createDecipheriv('aes-256-cbc',key,iv);
const compressed=Buffer.concat([dec.update(enc),dec.final()]);
const plain=zlib.brotliDecompressSync(compressed);

// 明文身份校验
if(sha(plain)!==script.plainSha256)throw new Error('明文 sha 不匹配 index.json（SCRIPT_KEY 可能错误）');
if(!plain.includes(Buffer.from('module.exports')))throw new Error('解压结果缺少 module.exports，不是有效脚本');

fs.writeFileSync(OUT,plain);
console.log(`已在线拉取并解压 → ${OUT} (${plain.length} 字节, 版本 ${script.version||'-'})`);
console.log(`密文/明文 sha 校验通过；解压方式对齐 HongGuoAPI/decrypt.yml`);
