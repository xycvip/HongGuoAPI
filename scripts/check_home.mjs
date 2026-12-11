import fs from 'node:fs';
import {loadRawCode,checkHomeDevice,DISCOVERY_GENRES,sleep} from './lib.mjs';

// 首页检测异常排查：逐台身份复现 discoveryTab() 四类校验。
// 坏身份 = tab/v 返回 code=0 但四类分类全空 → 抛「官方找剧分类暂不可用」→ 首页探针判红。
const CHECK_FILE=process.env.CHECK_FILE||'new_id.json';           // 待检测身份清单（默认扫 new_id.json）
const RANK_N=Number(process.env.RANK_N||0);                       // 只检测排名≤N的身份（0=全部）
const RETRY=Number(process.env.HOME_RETRY||3);                     // 初判异常的复测次数
const DELAY=Number(process.env.HOME_DELAY_MS||180);               // 每台间隔(ms)，避限流
const SELF_CHECK=process.env.SELF_CHECK==='1';                    // 自检模式：验证脚本能揪出已知坏身份
const OUT=process.env.HOME_OUT||'data/home_check.json';           // 结果输出

fs.mkdirSync('data',{recursive:true});
const code=loadRawCode(); // 原始线上脚本：discoveryTab 四类校验不能被 loadCode 的弹幕补丁改动

// 已知坏身份（此前从设备池删除的2台），用于自检脚本有效性
const KNOWN_BAD=[{iid:'173042956775771',device_id:'173042956771675'},{iid:'3867402028733962',device_id:'3867402028729866'}];
let devs;
if(SELF_CHECK){
  devs=[...KNOWN_BAD,{iid:'894322488646240',device_id:'894322488642144'}]; // 坏×2 + 正常×1
  console.log('【自检模式】2台已知坏身份 + 1台正常身份，验证脚本能正确区分');
}else{
  try{devs=JSON.parse(fs.readFileSync(CHECK_FILE,'utf8'));}catch(e){throw new Error(`读取身份清单失败: ${CHECK_FILE}`);}
  console.log(`清单共 ${devs.length} 个身份（来源 ${CHECK_FILE}）`);
  if(RANK_N>0){
    // 只取排名 ≤ N 的身份检测；new_id.json 已按首屏降序、rank 从1连续，前 N 个即排名前 N
    const top=devs.slice(0,RANK_N);
    console.log(`已指定排名 N=${RANK_N} → 只检测前 ${top.length} 名，后面的不检测`);
    devs=top;
  }
}
console.log(`判定：tab/v 四类 ${DISCOVERY_GENRES.join('/')} 必须齐全且非空；缺失即异常，异常复测 ${RETRY} 次确认\n`);

const results=[];
let badCount=0,recoveredCount=0;
for(let i=0;i<devs.length;i++){
  const d=devs[i];
  let r=await checkHomeDevice(code,d);
  let recovered=false,reps=null;
  if(!r.ok){
    // 复测确认，排除偶发抖动：任一轮恢复即判正常
    reps=[];
    for(let k=0;k<RETRY;k++){await sleep(DELAY);reps.push(await checkHomeDevice(code,d));}
    if(reps.some(x=>x.ok)){recovered=true;r=reps.find(x=>x.ok);}
  }
  const tag=SELF_CHECK&&KNOWN_BAD.some(b=>b.iid===d.iid)?'[已知坏] ':'';
  const got=JSON.stringify(r.got||[]),missing=JSON.stringify(r.missing||[]);
  if(!r.ok&&!recovered)badCount++;
  if(recovered)recoveredCount++;
  const verdict=r.ok?(recovered?'✅正常(复测恢复)':'✅正常'):'❌异常';
  console.log(`${String(i+1).padStart(3)} ${tag}${d.iid} => ${verdict} code=${r.code} 四类=${got} 缺=${missing}${r.err?' err='+r.err:''}`);
  results.push({rank:d.rank??(i+1),iid:d.iid,device_id:d.device_id,ok:r.ok,recovered,code:r.code,got:r.got,missing:r.missing,err:r.err,
    ...(reps?{reps:reps.map(x=>({ok:x.ok,got:x.got,code:x.code,err:x.err}))}:{})});
  await sleep(DELAY);
}

const summary={total:devs.length,badCount,recoveredCount,okCount:devs.length-badCount,
  genres:DISCOVERY_GENRES,source:SELF_CHECK?'self_check':CHECK_FILE,checkedAt:new Date().toISOString(),results};
fs.writeFileSync(OUT,JSON.stringify(summary,null,2));
console.log(`\n=== 汇总: ${devs.length}台，异常 ${badCount} 台，复测恢复 ${recoveredCount} 台 ===`);
if(badCount){
  console.log('异常清单:');
  results.filter(x=>!x.ok).forEach(x=>console.log(`  ${x.iid} code=${x.code} 四类=${JSON.stringify(x.got)} 缺=${JSON.stringify(x.missing)}`));
}
console.log(`结果已写入 ${OUT}`);
