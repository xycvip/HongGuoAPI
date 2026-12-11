import fs from 'node:fs';

// 排行榜名次序号：存到普通 JSON（rank_seq.json），不碰 .github/workflows/（GITHUB_TOKEN 无权改 workflow 文件）。
// 手动触发填了 rank → 写回序号（记住）；定时触发 / 没填 → 读取序号。
// 输出本次生效的 rank 到 stdout，供 workflow 捕获为步骤输出。
const SEQ_FILE=process.env.RANK_SEQ_FILE||'rank_seq.json';
const raw=(process.env.CALL_RANK||'').trim();   // 手动输入；定时为空
const manual=Number.isInteger(Number(raw))&&Number(raw)>=1?Number(raw):null;

let seq=1;
try{const j=JSON.parse(fs.readFileSync(SEQ_FILE,'utf8'));const n=Number(j.rank);if(Number.isInteger(n)&&n>=1)seq=n;}catch(e){}

let rank;
if(manual!==null){
  rank=manual;
  fs.writeFileSync(SEQ_FILE,JSON.stringify({rank,updatedAt:new Date().toISOString()},null,2)+'\n');
  console.log(`手动指定 rank=${rank} → 已记住到 ${SEQ_FILE}`);
}else{
  rank=seq;
  console.log(`未指定（定时/留空）→ 读取序号 ${SEQ_FILE} 得 rank=${rank}`);
}
// 供 workflow 用 steps.<id>.outputs.rank 捕获
if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,`rank=${rank}\n`);
console.log(`RANK=${rank}`);
