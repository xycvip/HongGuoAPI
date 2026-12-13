import fs from 'node:fs'; import vm from 'node:vm';
import {loadCode,makeSandbox,LOOKS,resolveTarget,readFirstPage,maxRepeat,sleep} from './lib.mjs';

// 「扫高发弹幕」工作流主脚本
// 参数：
//   RANK          —— 热播榜名次，1-based（默认1，可填 2/3/4）
//   USE_REGISTER  —— 'true'=走正常注册；否则(默认)=随机生成 iid/device_id（15~20位）
//   SCAN_COUNT    —— 台数：随机模式=生成台数，注册模式=注册台数（默认10）
//   SCAN_DELAY_MS —— 注册模式每台间隔（默认500，规避注册接口限流）；随机模式恒为0，不等待
//   REG_BACKOFF_MS —— 注册失败重试的递增退避基数（默认4000：4s/8s/12s）
// 流程（两阶段）：解析榜N名第1集 →
//   阶段1 批量注册 N 台身份（每台间隔 SCAN_DELAY_MS 防限流）→
//   阶段2 把身份注入新沙箱并发拉弹幕（Promise.all 全部同时跑；复用身份、不再注册、无需间隔）→
//   只保留跨度恰好30s（32s/64s/无数据都踢掉）→ 按 rep 降序排名（同 rep 再按首屏量降序）→ 输出 new_id.json（根目录）。
const KEEP_SPAN=Number(process.env.KEEP_SPAN||30);   // 只保留这个跨度档（默认30s）
const RANK=Math.max(1,Number(process.env.RANK||1));
process.env.RANK_INDEX=String(RANK-1);          // resolveTarget 用 0-based
const USE_REGISTER=String(process.env.USE_REGISTER||'')==='true'; // 勾选=注册，否则=随机生成
const TOTAL=Number(process.env.SCAN_COUNT||10);
// 间隔只用于阶段1注册（防注册接口限流）；随机模式与阶段2拉弹幕都不调注册接口，不等待。
const DELAY=USE_REGISTER?Number(process.env.SCAN_DELAY_MS||500):0;
const BACKOFF=Number(process.env.REG_BACKOFF_MS||4000);

// 随机数字串：15~20 位，首位非 0
function randDigits(){
  const len=15+Math.floor(Math.random()*6); // 15..20
  let s=String(1+Math.floor(Math.random()*9));
  for(let i=1;i<len;i++)s+=Math.floor(Math.random()*10);
  return s;
}
// 排名规则：rep 降序（焦点刷屏强度优先），同 rep 再按首屏量降序；无 rep 的历史记录沉底。
const rankByRep=(a,b)=>((b.rep??-1)-(a.rep??-1))||((b.row1??0)-(a.row1??0));
const code=loadCode();
const look=LOOKS[0];
fs.mkdirSync('data',{recursive:true});

// ---- 1) 目标：热播榜第 RANK 名第1集 ----
console.log(`解析目标: 热播榜第 ${RANK} 名 第1集 ...`);
let target;
try{
  target=await resolveTarget(code);
}catch(e){
  console.error(`目标解析失败: ${e.message}`);
  target={rank:RANK,sid:'',vid:'',title:`热播榜第${RANK}名`,epTitle:'第1集',error:e.message};
}
console.log(`目标: 热播榜第${target.rank}名《${target.title}》${target.epTitle}  sid=${target.sid} vid=${target.vid}`);
fs.writeFileSync('data/target.json',JSON.stringify({...target,resolvedAt:new Date().toISOString()},null,2));

if(!target.sid||!target.vid){
  console.error('未拿到有效 sid/vid，无法扫描');
  fs.writeFileSync('new_id.json','[]');
  process.exit(1);
}

// ---- 2) 两阶段：先批量拿 TOTAL 台身份，再批量拉弹幕 ----
const modeLabel=USE_REGISTER?'正常注册':'随机生成(15~20位)';
console.log(`\n规则（两阶段）: ${modeLabel} ${TOTAL} 台身份 → 阶段1批量拿身份 → 阶段2批量拉弹幕 → 只保留跨度=${KEEP_SPAN}s（其余踢掉）→ rep 降序排名（同 rep 再按首屏）\n`);

// 阶段1：批量拿身份。注册模式现场注册（间隔防限流）；随机模式直接生成。
const devices=[];
let consecFail=0; // 连续注册失败数：用于累积退避（限流越重等越久）
if(USE_REGISTER){
  console.log(`--- 阶段1/2：批量注册 ${TOTAL} 台（间隔 ${DELAY}ms 防限流）---`);
  for(let n=0;n<TOTAL;n++){
    let dev=null,reg=null;
    for(let a=0;a<4;a++){
      if(a>0)await sleep(BACKOFF*(consecFail+1)*a);
      const s=makeSandbox(look); vm.createContext(s);
      try{vm.runInContext(code,s,{filename:'main.js'});}catch(e){continue;}
      // 用 catalogPage 触发注册（比 danmaku 轻，只拿身份不拉弹幕）
      try{await s.HongguoAPI.catalogPage(1,'all');}catch(e){}
      dev=s.__hongguoCachedDevice||null;
      reg=s.__dmMeta?.reg||null;
      if(dev?.iid&&reg?.status===200)break;
    }
    if(!dev?.iid){
      consecFail++;
      console.log(`  [注册 ${n+1}/${TOTAL}] 失败跳过；返回=${JSON.stringify(reg)}；连续失败${consecFail}`);
      await sleep(BACKOFF*(consecFail+1));
      continue;
    }
    consecFail=0;
    devices.push({iid:dev.iid,device_id:dev.device_id});
    console.log(`  [注册 ${String(n+1).padStart(3)}/${TOTAL}] ${dev.iid} OK`);
    if(DELAY)await sleep(DELAY);
  }
}else{
  console.log(`--- 阶段1/2：随机生成 ${TOTAL} 台身份（不调注册接口）---`);
  for(let n=0;n<TOTAL;n++)devices.push({iid:randDigits(),device_id:randDigits()});
  console.log(`  已生成 ${devices.length} 台随机身份`);
}
console.log(`\n阶段1完成：拿到 ${devices.length} 台身份。\n--- 阶段2/2：并发拉弹幕（Promise.all 全部同时跑；复用身份，不再注册）---`);

// 阶段2：把身份注入新沙箱，直接拉弹幕。身份已缓存 → Ot() 跳过注册，无需间隔。
// 纯读接口，实测 16 路并发无二次注册、无限流；每个沙箱独立 context，互不干扰。
async function pullAndScore(dev,n){
  const sb=makeSandbox(look); vm.createContext(sb);
  sb.__hongguoCachedDevice={...dev,
    version_name:'7.3.9.32',version_code:'73932',os_version:'16',os_api:'36',
    device_type:look.model,device_brand:look.brand,dpi:look.dpi,resolution:look.res,
    channel:'update_64',app_name:'novelread',aid:'8662'};
  try{vm.runInContext(code,sb,{filename:'main.js'});}catch(e){}
  let items=[];try{items=(await sb.HongguoAPI.danmaku(target.sid,target.vid,0,180000)).items||[];}catch(e){}
  if(!items.length)return {n,row:null};
  const fp=readFirstPage(sb.__dmMeta);
  const rep=maxRepeat(items);
  return {n,row:{iid:dev.iid,device_id:dev.device_id,span:fp.span,row1:fp.row1,
    count:items.length,rep,
    targetSid:target.sid,targetTitle:target.title,scannedAt:new Date().toISOString()},
    fp,rep,count:items.length};
}
const tPull=Date.now();
const results=await Promise.all(devices.map((dev,n)=>pullAndScore(dev,n)));
const rows=[];
for(const res of results){
  if(!res.row){
    console.log(`  [弹幕 ${String(res.n+1).padStart(3)}/${devices.length}] ${devices[res.n].iid} 无弹幕数据，跳过`);
    continue;
  }
  rows.push(res.row);
  const r=res.row;
  console.log(`  [弹幕 ${String(res.n+1).padStart(3)}/${devices.length}] ${r.iid} 跨度${String(r.span).padStart(4)}s 首屏${String(r.row1).padStart(4)} 实收${String(r.count).padStart(4)} rep${String(r.rep).padStart(4)}`);
}
console.log(`  并发拉弹幕耗时 ${Date.now()-tPull}ms（${devices.length} 台同时）`);


// ---- 3) 只保留跨度=KEEP_SPANs，其余按 rep 降序（同 rep 再按首屏）排名 ----
const dropped=rows.filter(r=>r.span!==KEEP_SPAN);
const valid=rows.filter(r=>r.span===KEEP_SPAN);
valid.sort(rankByRep);
valid.forEach((r,i)=>r.rank=i+1);
const dropDist=dropped.reduce((m,r)=>{const k=r.span??'无';m[k]=(m[k]||0)+1;return m;},{});
console.log(`\n测完 ${rows.length} 台 → 只保留跨度=${KEEP_SPAN}s，踢掉 ${dropped.length} 台，保留 ${valid.length} 台按 rep 降序排名（同 rep 再按首屏）`);
if(dropped.length)console.log(`踢掉跨度分布: ${JSON.stringify(dropDist)}`);

// ---- 4) 增量写入 new_id.json（根目录）—— 用户要的最终产物 ----
// 4a) 读已有 new_id.json，与本次合格身份按 iid 去重合并（本次结果覆盖同 iid 旧记录）
const NEW_ID='new_id.json';
let existing=[];
try{existing=JSON.parse(fs.readFileSync(NEW_ID,'utf8'));if(!Array.isArray(existing))existing=[];}catch(e){existing=[];}
const byIid=new Map();
for(const x of existing){const k=String(x.iid||'');if(k)byIid.set(k,{iid:x.iid,device_id:x.device_id,row1:x.row1,count:x.count,rep:x.rep??null});}
for(const r of valid){const k=String(r.iid||'');if(k)byIid.set(k,{iid:r.iid,device_id:r.device_id,row1:r.row1,count:r.count,rep:r.rep??null});}
const merged=[...byIid.values()];
console.log(`增量合并: 原有 ${existing.length} 台 + 本次合格 ${valid.length} 台 → 去重后 ${merged.length} 台`);
fs.writeFileSync(NEW_ID,JSON.stringify(merged,null,2));

// 4b) 重新读取 new_id.json，按 rep 全局重排 rank（1..N），写回
const reloaded=JSON.parse(fs.readFileSync(NEW_ID,'utf8'));
reloaded.sort(rankByRep);
reloaded.forEach((r,i)=>r.rank=i+1);
const newIds=reloaded;
fs.writeFileSync(NEW_ID,JSON.stringify(newIds,null,2));
console.log(`已按 rep 重新排名 → new_id.json 共 ${newIds.length} 台（rank 1..${newIds.length}）`);

// 明细数据（含跨度/rep/目标剧），便于溯源
fs.writeFileSync('data/scan_new.json',JSON.stringify({
  target,rank:RANK,scanCount:TOTAL,mode:modeLabel,
  scannedAt:new Date().toISOString(),
  kept:valid,dropped
},null,2));
// 兼容旧文件名 + rep 排名文件
fs.writeFileSync('data/rank_by_row1.json',JSON.stringify(valid,null,2));
fs.writeFileSync('data/rank_by_rep.json',JSON.stringify(valid,null,2));

// 人类可读报告
const pad=(v,n)=>String(v).padStart(n);
let md=`# 扫高发弹幕结果（热播榜第 ${RANK} 名《${target.title}》${target.epTitle}）\n\n`;
md+=`- 目标剧：${target.title} ${target.epTitle}（sid=${target.sid} vid=${target.vid}）\n`;
md+=`- ${modeLabel} ${TOTAL} 台身份，成功 ${rows.length} 台；只保留跨度=${KEEP_SPAN}s，踢掉 ${dropped.length} 台，保留 ${valid.length} 台\n`;
md+=`- 规则：只保留跨度=${KEEP_SPAN}s（32s/64s/无数据都踢掉）→ 按 rep 从大到小排名（同 rep 再按首屏量 row1，同一部剧同一集）\n`;
md+=`- 生成于 ${new Date().toISOString()}\n\n`;
md+=`## 全局排名（new_id.json 同源，增量合并后按 rep 降序，共 ${newIds.length} 台）\n\n`;
md+=`| 排名 | iid | device_id | rep | 首屏 | 实收 |\n|---|---|---|---|---|---|\n`;
newIds.forEach(r=>{md+=`| ${r.rank} | ${r.iid} | ${r.device_id} | ${r.rep??'-'} | ${r.row1??'-'} | ${r.count??'-'} |\n`;});
if(dropped.length){
  md+=`\n## 踢掉（跨度≠${KEEP_SPAN}s）\n\n| iid | 跨度 | 首屏 | 实收 |\n|---|---|---|---|\n`;
  dropped.forEach(r=>{md+=`| ${r.iid} | ${r.span??'无'}s | ${r.row1??'-'} | ${r.count} |\n`;});
}
fs.writeFileSync('data/scan_new.md',md);

console.log(`\n产物: new_id.json（${newIds.length} 台，按 rep 降序）、data/scan_new.json、data/scan_new.md`);
console.log('\n=== TOP20（按 rep 降序）===');
console.log(pad('#',3)+' '+pad('iid',18)+' '+pad('rep',4)+' '+pad('首屏',5)+' '+pad('跨度',5)+' '+pad('实收',5));
valid.slice(0,20).forEach(r=>console.log(pad(r.rank,3)+' '+pad(r.iid,18)+' '+pad(r.rep,4)+' '+pad(r.row1,5)+' '+pad(r.span+'s',5)+' '+pad(r.count,5)));
