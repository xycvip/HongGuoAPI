import fs from 'node:fs';

// 统一收尾：按首页检测结果删除 device_pool.json 中的异常身份，并对整个设备池去重。
// 两种扫描流程（扫 new_id.json / 扫 device_pool.json）都会调用本脚本。
//   异常 = home_check.json 中 ok=false（初判异常且复测未恢复）的身份
//   去重主键 = iid（iid 缺失时回退 device_id），保留首次出现的记录
const HOME_OUT = process.env.HOME_OUT || 'data/home_check.json';
const POOL = process.env.POOL_FILE || 'device_pool.json';
const REMOVE_BAD = process.env.REMOVE_BAD !== '0'; // 默认开启删除异常；设 0 可只去重

let home;
try { home = JSON.parse(fs.readFileSync(HOME_OUT, 'utf8')); }
catch (e) { throw new Error(`读取检测结果失败: ${HOME_OUT} (${e.message})`); }

const results = Array.isArray(home.results) ? home.results : [];
const badKeys = new Set(results.filter(x => x.ok === false)
  .map(x => String(x.iid ?? x.device_id ?? '')).filter(Boolean));
console.log(`检测结果 ${results.length} 台，其中异常 ${badKeys.size} 台（将从设备池删除）`);

let pool;
try { pool = JSON.parse(fs.readFileSync(POOL, 'utf8')); }
catch (e) { throw new Error(`读取 ${POOL} 失败: (${e.message})`); }
if (!Array.isArray(pool)) throw new Error(`${POOL} 顶层必须是数组`);

const before = pool.length;
const seen = new Set();
const kept = [];
const deletedIids = [];
const dupIids = [];
for (const row of pool) {
  const key = String(row.iid ?? row.device_id ?? '');
  if (REMOVE_BAD && badKeys.has(key)) { deletedIids.push(key || '(空)'); continue; }
  if (seen.has(key)) { dupIids.push(key || '(空)'); continue; }
  seen.add(key);
  kept.push(row);
}

fs.writeFileSync(POOL, JSON.stringify(kept, null, 2) + '\n');
console.log(`${POOL}: 原有 ${before} 台 → 删除异常 ${deletedIids.length} 台，去重 ${dupIids.length} 台 → 现有 ${kept.length} 台`);
if (deletedIids.length) console.log(`删除的异常iid: ${deletedIids.join(', ')}`);
if (dupIids.length) console.log(`去掉的重复iid: ${dupIids.join(', ')}`);
