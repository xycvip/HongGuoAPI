import fs from 'node:fs'; import vm from 'node:vm'; import crypto from 'node:crypto';

// 热播榜（红果官方）；动态目标 = 热播榜第 N 名 → 第1集
export const HOT_BOARD_ID='hongguo-app:all:ranklist_hot_play_sc';

// ===== 规则（2026-12-11 最终版）：跨度硬门槛 + 首屏量排名 =====
// 1) 跨度硬门槛：跨度>SPAN_MAX(64s档) → 踢掉。64s 只翻3页、覆盖不全,虽首屏配额高但实收低。
// 2) 剩下的(30/32s)每个身份在同一部剧同一集拉一遍，读取首屏条数 row1。
// 3) 按首屏量 row1 从大到小排名 —— 首屏量决定每页配额、决定实收、决定质量强弱。
// 不设首屏固定阈值、不用标杆均值、不按 rep。
// （row1 跟剧走，跨剧绝对值不可比，所以排名必须在同一部剧同一集下进行。）
export const SPAN_MAX=Number(process.env.SPAN_MAX||32);          // 跨度硬门槛：>32s(64s档)踢掉

// 固定设备指纹：Edge 浏览器 UA，os 保持 android（os 改成 windows 会被注册接口拒绝）
export const EDGE_LOOK={
  brand:'Redmi',model:'25053RT47C',dpi:'520',res:'1280*2772',osver:'16',api:36,
  ua:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
};
export const LOOKS=[EDGE_LOOK]; // 单一固定指纹，不再轮换

// 兼容旧字段：覆盖率判定保留但工作流不再调用（history 里老种子仍带 coverage）
export const PASS_RATIO=Number(process.env.PASS_RATIO||0.5);

// 原始线上脚本：用于首页 tab/v 检测（discoveryTab 四类校验不能被弹幕补丁改动）
export function loadRawCode(){return fs.readFileSync('main.js','utf8');}

export function loadCode(){
  return fs.readFileSync('main.js','utf8')
    .replace('let i=Math.min(e+3e4,t)','let i=t')
    .replace('count:90,cursor:String(i)','count:1000,cursor:String(i)')
    .replace('s.length>=90','s.length>=99999')
    .replace('if(pageMin>=i)break;','');
}

// 建沙箱。注入固定指纹到注册请求，并 hook 弹幕响应逐页记录 span/row。
export function makeSandbox(look){
  const kv={}; const realFetch=fetch;
  const meta={spans:[],rows:[],reg:null};   // 逐页记录：cursor 跨度(秒) + 返回条数；reg=注册接口真实返回
  const hooked=async(u,o)=>{
    const url=String((u&&u.url)||u||'');
    if(url.includes('device_register')){
      try{const b=JSON.parse(o.body);Object.assign(b.header,{device_brand:look.brand,device_model:look.model,device_manufacturer:look.brand,density_dpi:Number(look.dpi),resolution:look.res,os_version:look.osver,os_api:look.api});o.body=JSON.stringify(b);}catch(e){}
      if(look.ua){try{const h=o.headers||{};for(const k of Object.keys(h))if(k.toLowerCase()==='user-agent')h[k]=look.ua;o.headers=h;}catch(e){}}
      const resp=await realFetch(u,o);
      try{const j=await resp.clone().json();meta.reg={status:resp.status,code:j.code??null,message:j.message||j.msg||'',iid:j.install_id_str||j.install_id||'',did:j.device_id_str||j.device_id||''};}
      catch(e){meta.reg={status:resp.status,parseErr:String(e)};}
      return resp;
    }
    if(url.includes('commentapi/comment/list')){
      const resp=await realFetch(u,o);
      try{const j=await resp.clone().json();
        meta.rows.push((j.data?.data_list||[]).length);
        const info=j.data?.common_list_info||{};
        let cur={};try{cur=JSON.parse(info.cursor||'{}')}catch(e){}
        const span=(cur.start_offset_time!==undefined&&cur.end_offset_time!==undefined)?(cur.end_offset_time-cur.start_offset_time)/1000:null;
        meta.spans.push(span);
      }catch(e){}
      return resp;
    }
    return realFetch(u,o);
  };
  const sb={console,fetch:hooked,setTimeout,clearTimeout,TextEncoder,TextDecoder,URL,URLSearchParams,Buffer,
    crypto:{getRandomValues:a=>{crypto.randomFillSync(a);return a}},Date,Math,JSON,Promise,Set,Map,RegExp,Error,Object,Array,String,Number,Boolean,
    Int8Array,Uint8Array,Uint8ClampedArray,ArrayBuffer,DataView,module:{exports:{}},exports:{}};
  sb.globalThis=sb;
  sb.__dmMeta=meta;
  sb.host={cacheGet:k=>kv[k]??null,cacheSet:(k,v)=>{kv[k]=String(v);return null},
    utf8Encode:s=>Array.from(Buffer.from(String(s),'utf8')),utf8Decode:a=>Buffer.from(a).toString('utf8'),
    base64Encode:a=>Buffer.from(a).toString('base64'),base64Decode:s=>Array.from(Buffer.from(String(s),'base64')),
    randomBytes:n=>Array.from(crypto.randomBytes(n))};
  return sb;
}

function freshSandbox(){
  const kv={};
  const sb={console,fetch,setTimeout,clearTimeout,TextEncoder,TextDecoder,URL,URLSearchParams,Buffer,
    crypto:{getRandomValues:a=>{crypto.randomFillSync(a);return a}},Date,Math,JSON,Promise,Set,Map,RegExp,Error,Object,Array,String,Number,Boolean,
    Int8Array,Uint8Array,Uint8ClampedArray,ArrayBuffer,DataView,module:{exports:{}},exports:{}};
  sb.globalThis=sb;
  sb.host={cacheGet:k=>kv[k]??null,cacheSet:(k,v)=>{kv[k]=String(v);return null},
    utf8Encode:s=>Array.from(Buffer.from(String(s),'utf8')),utf8Decode:a=>Buffer.from(a).toString('utf8'),
    base64Encode:a=>Buffer.from(a).toString('base64'),base64Decode:s=>Array.from(Buffer.from(String(s),'base64')),
    randomBytes:n=>Array.from(crypto.randomBytes(n))};
  return sb;
}

// 动态目标：热播榜第 N 名 → 第1集
export async function resolveTarget(code){
  const rank=Number(process.env.RANK_INDEX||0);
  const sb=freshSandbox(); vm.createContext(sb);
  vm.runInContext(code,sb,{filename:'main.js'});
  const API=sb.HongguoAPI;
  const boards=await API.rankingBoards();
  const hot=boards.items.find(b=>b.id===HOT_BOARD_ID)||boards.items.find(b=>b.name==='热播榜');
  if(!hot) throw new Error('未找到热播榜');
  const page=await API.rankingPage(hot.id);
  const first=page.items[rank];
  if(!first) throw new Error(`热播榜第${rank+1}名不存在`);
  const sid=String(first.sourceId||String(first.id).replace('hongguo:',''));
  const d=await API.detail(sid);
  const c0=(d?.chapters||[])[0]||{};
  let vid=String(c0.vid||c0.video_id||'');
  if(!/^\d{10,}$/.test(vid)){const p=String(c0.id||'').split(':');vid=p[p.length-1];}
  if(!/^\d{10,}$/.test(vid)) throw new Error('第1集 vid 解析失败');
  return {rank:rank+1,sid,vid,title:first.title,epTitle:c0.title||'第1集',boardId:hot.id,boardName:hot.name,resolvedAt:new Date().toISOString()};
}

// rep = 同一句文案 10 秒内的最大重复次数（焦点刷屏信号）
export function maxRepeat(items){
  const by={};for(const it of items)(by[it.text]??=[]).push(it.timeMs);
  let mx=0;for(const ts of Object.values(by)){ts.sort((a,b)=>a-b);
    for(let i=0;i<ts.length;i++){let j=i;while(j<ts.length&&ts[j]-ts[i]<10000)j++;if(j-i>mx)mx=j-i;}}
  return mx;
}

// ===== 从沙箱 meta 读首屏量（纯排名用）=====
export function readFirstPage(meta){
  const spans=meta?.spans||[],rows=meta?.rows||[];
  return {span:spans[0]??null,row1:rows[0]??null};
}

// 注入固定身份跑一轮（sid/vid 不传则从 data/target.json 读）
export async function runWithDevice(code,dev,sid,vid){
  if(!sid||!vid){try{const t=JSON.parse(fs.readFileSync('data/target.json','utf8'));sid=t.sid;vid=t.vid;}catch(e){}}
  const sb=freshSandbox(); vm.createContext(sb);
  sb.__hongguoCachedDevice={...dev,
    version_name:'7.3.9.32',version_code:'73932',os_version:'16',os_api:'36',
    device_type:EDGE_LOOK.model,device_brand:EDGE_LOOK.brand,dpi:EDGE_LOOK.dpi,resolution:EDGE_LOOK.res,
    channel:'update_64',app_name:'novelread',aid:'8662'};
  vm.runInContext(code,sb,{filename:'main.js'});
  let items=[];try{items=(await sb.HongguoAPI.danmaku(sid,vid,0,180000)).items||[];}catch(e){}
  return {count:items.length,rep:maxRepeat(items)};
}

// 拉取原始弹幕数据：从 common_list_info.cursor 读服务端报告的 danmaku_count（仅作参考展示，不参与判定）
export async function probeBaseline(code,target){
  const realFetch=fetch; let rawCount=0; let win=null;
  const hooked=async(u,o)=>{
    const url=String((u&&u.url)||u||'');
    if(url.includes('commentapi/comment/list')){
      const resp=await realFetch(u,o);
      try{const j=await resp.clone().json();
        const info=j.data?.common_list_info||{};
        let cur={};try{cur=JSON.parse(info.cursor||'{}')}catch(e){}
        if(cur.danmaku_count)rawCount=Number(cur.danmaku_count);
        if(cur.danmaku_window_count)win=cur.danmaku_window_count;
      }catch(e){}
      return resp;
    }
    return realFetch(u,o);
  };
  const kv={};
  const sb={console,fetch:hooked,setTimeout,clearTimeout,TextEncoder,TextDecoder,URL,URLSearchParams,Buffer,
    crypto:{getRandomValues:a=>{crypto.randomFillSync(a);return a}},Date,Math,JSON,Promise,Set,Map,RegExp,Error,Object,Array,String,Number,Boolean,
    Int8Array,Uint8Array,Uint8ClampedArray,ArrayBuffer,DataView,module:{exports:{}},exports:{}};
  sb.globalThis=sb;
  sb.host={cacheGet:k=>kv[k]??null,cacheSet:(k,v)=>{kv[k]=String(v);return null},
    utf8Encode:s=>Array.from(Buffer.from(String(s),'utf8')),utf8Decode:a=>Buffer.from(a).toString('utf8'),
    base64Encode:a=>Buffer.from(a).toString('base64'),base64Decode:s=>Array.from(Buffer.from(String(s),'base64')),
    randomBytes:n=>Array.from(crypto.randomBytes(n))};
  vm.createContext(sb); vm.runInContext(code,sb,{filename:'main.js'});
  try{await sb.HongguoAPI.danmaku(target.sid,target.vid,0,180000);}catch(e){}
  if(!rawCount) throw new Error('未能从原始弹幕数据读到 danmaku_count 基准');
  return {count:rawCount,window:win,source:'danmaku_count(原始弹幕接口服务端报告)'};
}

export function passLine(baseline,ratio=PASS_RATIO){return Math.max(1,Math.round((baseline?.count||0)*ratio));}
export function isQualified(run,baseline,ratio=PASS_RATIO){const need=passLine(baseline,ratio);return {ok:(run?.count||0)>=need,need};}
export function median(nums){const a=nums.slice().sort((x,y)=>x-y);const m=a.length>>1;return a.length%2?a[m]:Math.round((a[m-1]+a[m])/2);}
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// ===== 首页检测异常排查（tab/v 四类分类校验）=====
// 完全复现线上 JS 的 discoveryTab()：请求 /reading/bookapi/bookmall/tab/v (tab_type=8)，
// 要求 cell 存在，且 all/playlet/motion_comic/ai_playlet 四类 item 都在、show_name 非空。
// 缺任一类 → 抛「官方找剧分类暂不可用」→ 首页探针判红（盒子端表现）。
// 坏身份特征：tab/v 返回 code=0/SUCCESS 但四类全空（selector_items=[]）。
export const DISCOVERY_GENRES=['all','playlet','motion_comic','ai_playlet'];

// 建沙箱：注入身份，hook tab/v 原始响应用于解析四类；不改动脚本本身。
export function makeHomeSandbox(dev,capture){
  const kv={}; const realFetch=fetch;
  const hooked=async(u,o)=>{
    const url=String((u&&u.url)||u||'');
    const res=await realFetch(u,o);
    if(url.includes('/bookmall/tab/v')){try{capture.tabv=await res.clone().json();}catch(e){capture.tabvErr=String(e);}}
    return res;
  };
  const sb={console,fetch:hooked,setTimeout,clearTimeout,TextEncoder,TextDecoder,URL,URLSearchParams,Buffer,
    crypto:{getRandomValues:a=>{crypto.randomFillSync(a);return a}},Date,Math,JSON,Promise,Set,Map,RegExp,Error,Object,Array,String,Number,Boolean,
    Int8Array,Uint8Array,Uint8ClampedArray,ArrayBuffer,DataView,module:{exports:{}},exports:{}};
  sb.globalThis=sb;
  sb.__hongguoCachedDevice={...dev,
    version_name:'7.3.9.32',version_code:'73932',os_version:'16',os_api:'36',
    device_type:EDGE_LOOK.model,device_brand:EDGE_LOOK.brand,dpi:EDGE_LOOK.dpi,resolution:EDGE_LOOK.res,
    channel:'update_64',app_name:'novelread',aid:'8662'};
  sb.host={cacheGet:k=>kv[k]??null,cacheSet:(k,v)=>{kv[k]=String(v);return null},
    utf8Encode:s=>Array.from(Buffer.from(String(s),'utf8')),utf8Decode:a=>Buffer.from(a).toString('utf8'),
    base64Encode:a=>Buffer.from(a).toString('base64'),base64Decode:s=>Array.from(Buffer.from(String(s),'base64')),
    randomBytes:n=>Array.from(crypto.randomBytes(n))};
  return sb;
}

// 单台探测：catalogPage() 内部走 discoveryTab → tab/v。返回是否四类齐全。
export async function checkHomeDevice(code,dev){
  const capture={};
  const sb=makeHomeSandbox(dev,capture);
  vm.createContext(sb);
  try{vm.runInContext(code,sb,{filename:'main.js'});}catch(e){return {ok:false,reason:'load:'+String(e),code:null,got:[],missing:DISCOVERY_GENRES.slice(),err:String(e)};}
  let err=null;
  try{await sb.HongguoAPI.catalogPage(1,'short_play');}catch(e){err=(e&&e.message)||String(e);}
  let got=[],codeVal=null,cellOk=false;
  try{
    const tab=(capture.tabv?.data?.tab_item||[]).find(x=>Number(x.tab_type)===8);
    codeVal=capture.tabv?.code??null;
    const cell=Array.isArray(tab?.cell_data)?tab.cell_data[0]:null;
    cellOk=!!cell;
    const items=cell?.cell_selector?.outer_row?.items||[];
    got=items.filter(i=>DISCOVERY_GENRES.includes(i.selector_item_id)&&String(i.show_name||'').trim()).map(i=>i.selector_item_id);
  }catch(e){}
  const missing=DISCOVERY_GENRES.filter(g=>!got.includes(g));
  const ok=got.length===DISCOVERY_GENRES.length&&missing.length===0&&!err;
  return {ok,code:codeVal,cellOk,got,missing,err};
}
