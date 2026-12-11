import fs from 'node:fs';

// 把首页检测合格的身份增量写入 device_pool.json（按 iid 去重追加），完成后删除 new_id.json。
// 仅在「扫描 new_id.json」流程中调用；勾选扫 device_pool.json 时不调用本脚本。
const HOME_OUT=process.env.HOME_OUT||'data/home_check.json';
const POOL='device_pool.json';
const NEW_ID='new_id.json';

// ---- 1) 读检测结果，取合格的（含复测恢复）----
let home;
try{home=JSON.parse(fs.readFileSync(HOME_OUT,'utf8'));}catch(e){throw new Error(`读取检测结果失败: ${HOME_OUT}`);}
const good=(home.results||[]).filter(x=>x.ok); // ok=true：初判正常或复测恢复
console.log(`检测结果 ${home.results?.length||0} 台，合格 ${good.length} 台，异常 ${(home.results||[]).length-good.length} 台`);

// ---- 2) 读现有 device_pool.json，按 iid 去重增量追加 ----
let pool=[];
try{pool=JSON.parse(fs.readFileSync(POOL,'utf8'));}catch(e){console.warn(`读取 ${POOL} 失败，按空池处理: ${e.message}`);}
const exist=new Set(pool.map(x=>String(x.iid)));
const addedIids=[];
let dup=0;
for(const g of good){
  const iid=String(g.iid||'');
  if(!iid||exist.has(iid)){dup++;continue;}
  const row={iid:g.iid};
  if(g.device_id)row.device_id=g.device_id;
  pool.push(row);
  exist.add(iid);
  addedIids.push(iid);
}
fs.writeFileSync(POOL,JSON.stringify(pool,null,2));
console.log(`device_pool.json: 原有 ${pool.length-addedIids.length} 台 → 新增 ${addedIids.length} 台（跳过重复 ${dup} 台）→ 现有 ${pool.length} 台`);
if(addedIids.length)console.log(`新增iid: ${addedIids.join(', ')}`);

// ---- 3) 写入完成后删除 new_id.json ----
if(fs.existsSync(NEW_ID)){
  fs.unlinkSync(NEW_ID);
  console.log(`已删除 ${NEW_ID}`);
}else{
  console.log(`${NEW_ID} 不存在，跳过删除`);
}
