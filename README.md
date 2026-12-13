# 高发弹幕身份扫描工作流（GitHub Actions）

包含两条独立工作流：
1. **扫高发弹幕身份**：找出能稳定拿到"焦点弹幕"的高发身份，按 rep 排名（同 rep 再按首屏量）。
2. **首页检测异常排查（设备身份检测）**：逐台注入身份，只检测首页找剧分类是否齐全（复现线上 `discoveryTab()` 四类校验），揪出会导致首页「官方找剧分类暂不可用」的坏身份。实测坏身份只有首页异常，其余接口都正常，故只需首页判据。

## 规则（2026-12-12 最终版）

**只用跨度恰好 30s 的身份 → 每个身份在同一部剧同一集拉一遍 → 读 `rep`（同一句弹幕在 10 秒内的最大重复次数）→ 从大到小排名；rep 相同时再按首屏量 `row1` 从大到小排。**

- **跨度硬门槛 = 30s**：服务端给每个身份锁死一个窗口粒度，30s 档翻满 6 页覆盖全时间轴、下发最强。32s/64s/无数据档全部踢掉（64s 只翻 3 页、首屏虚高但实收低）。
- **`rep` 是排名主指标**：rep 反映焦点刷屏强度（同一句话 10 秒内反复刷的次数），能区分"刷屏型"和"长尾型"身份——刷屏型 rep 可达数百甚至上百，长尾型仅个位数。rep 越高越靠前。
- **首屏量 `row1` 是次级指标**：仅当 rep 相同时才用 row1 排先后（rep 是离散档位，并列多，用 row1 做次级区分）。row1 也是每个身份在同一部剧下服务端分配的每页配额。
- 不设固定阈值（不用 150/60/97）、不用标杆均值。
- **跨剧不可比**：rep 和 row1 都跟剧走（同一身份换剧数值完全不同），所以排名必须在同一部剧同一集下进行。换剧要重扫重排。
- `count` 只作记录展示，不参与排名。

## 核心流程（扫描工作流 scan_new.mjs）

```
1. 目标      热播榜第 rank 名第1集（手动输入，默认1）
2. 注册      注册 scan_count 台全新身份（默认10）
3. 逐台拉取  每台在该剧同一集各拉一遍
              记录：首屏 row1、跨度 span、实收 count、rep
4. 过滤      只保留跨度=30s（32s/64s/无数据都踢掉）
5. 排名      其余身份按 rep 从大到小排序（rep 相同再按 row1）
6. 输出      根目录 new_id.json + data/scan_new.json/.md
```

**关键设计**：
- **rep 需拉全页计算**：rep 是"同一句在 10 秒内最大重复次数"，需拉完所有页的弹幕才能算准，无法只读首屏——这是按 rep 排名与旧版按首屏排名的最大区别。
- **同剧同集是前提**：不同剧的 rep / `row1` 绝对值都不同，跨剧排名无意义。
- **固定指纹**：只用一套 Edge UA（`os:android`，改 `os:windows` 会被 `aid=8662` 注册接口拒绝）。

## 首页检测异常排查（第二条工作流）

**背景**：盒子轮换到某些坏身份后，首页报「官方找剧分类暂不可用，请重试」——根因是这些身份请求官方 `tab/v` 时返回 `code=0` 但四类分类全空，触发线上 JS `discoveryTab()` 的硬校验失败。

**实测结论（2026-12-13）**：用 5 台服务端注册身份 vs 5 台随机身份做 5v5 对照——
- **坏身份只有首页异常**：随机身份的首页/信息流/详情/弹幕/榜单全部正常，唯独 `search` 稳定空正文；坏身份同理只有首页四类空。其余接口对身份来源不敏感。
- **搜索只认服务端注册发放的身份**：`device_register` 请求不带 iid/device_id，服务端根据设备指纹 + cdid + openudid 返回配对的 `install_id_str`/`device_id_str`；随机拼出的 iid/device_id（哪怕位数格式正常）过不了 `search/tab/v`，且 iid/device_id 必须成对、不能交叉替换。
- 因此**扫描工作流一律走注册模式**（随机身份无法过搜索），**检测工作流只需首页判据**。

**检测规则**（复现线上 `discoveryTab()`）：
- 调用 `catalogPage()` → `/reading/bookapi/bookmall/tab/v`（tab_type=8），hook 原始响应。
- 要求 cell 存在，且 `all / playlet / motion_comic / ai_playlet` 四类 item 齐全、`show_name` 非空；缺任一类 = 异常身份。
- 初判异常**复测 3 次**确认，任一轮恢复即判正常，排除偶发抖动。
- 坏身份典型特征：`tab/v` 返回 `code=0/SUCCESS`，但四类 `selector_items=[]`。

**搜索接口单独处理**：不纳入本检测工作流。身份来源已在扫描环节保证（只有注册身份能生成），检测只负责筛首页坏身份。字体/详情等其他接口实测对身份不敏感，无需逐个检测。

**运行参数**（两个输入，默认勾选=检测设备池）：

| 参数 | 默认 | 说明 |
|---|---|---|
| `use_device_pool`（勾选框） | **勾选** | 勾选=检测 `device_pool.json`（默认）；不勾选=检测 `new_id.json` |
| `rank_n`（排名框） | 空 | 只检测排名 ≤ N 的身份，后面的不检测。扫 `new_id.json` 时**必填**（不填不让运行）；扫 `device_pool.json`（默认）时可留空=全部 |

**流程**：
- 扫 `device_pool.json`（默认/定时）：只检测（填 N 则只测前 N）→ **发现的异常身份直接从 `device_pool.json` 删除**。定时触发不传输入，按此默认行为全量检测设备池。
- 扫 `new_id.json`（手动取消勾选）：必须填 N → 只检测前 N 名 → **合格的增量写入 `device_pool.json`**（按 iid 去重）→ **删除 `new_id.json`**。
- **两种扫描最后都会对 `device_pool.json` 全量去重**（主键 iid，缺失时回退 device_id）：扫 new_id 时也会顺带清掉设备池里历史残留的异常/重复身份。

自检能力保留在脚本里（`SELF_CHECK=1`），用此前删掉的2台已知坏身份验证脚本有效性，正常手动运行不启用。

## 触发方式

- **扫高发**：Actions 页 → 「扫高发弹幕身份」→ Run workflow → 填名次、台数（身份一律走正常注册，无随机模式）；每天北京时间 08:00 按默认参数自动跑。产物为根目录 `new_id.json`。
- **首页检测**：Actions 页 → 「首页检测异常排查」→ Run workflow（默认勾选=扫设备池全量；如需扫新身份则取消勾选并填排名 N）；每天北京时间 08:30 按默认行为自动检测设备池。
- 改自动时间改各自 yml 的 `cron`。

## 参数

**扫高发工作流**（`scan-high.yml`）运行时两个输入：

| 参数 | 默认 | 说明 |
|---|---|---|
| `rank` | 记住上次填的值（首次留空读序号=1） | 热播榜第几名（1-based，可填 2 / 3 / 4）。GitHub 输入框原生记住上次手动填的数字并预填；手动填的值还会写入 `rank_seq.json` 持久化。定时运行/留空时读取序号 |
| `scan_count` | 10 | 注册台数 |

身份一律走正常注册（`USE_REGISTER=true`）：实测随机生成的身份过不了 `search/tab/v` 接口，只有服务端 `device_register` 发放的 iid/device_id 配对才有效。

流程：**读取/记住排行榜序号**（`scripts/rank_seq.mjs`：手动填则写回 `rank_seq.json`，定时/留空则读取）→ 注册 `scan_count` 台身份 → 在「热播榜第 rank 名第1集」各拉一遍 → 只保留跨度=30s → **与已有 `new_id.json` 按 iid 去重增量合并** → **重新读取并按 rep 降序全局重排 rank（rep 相同按首屏 row1）** → 写回根目录 **`new_id.json`**（`[{iid,device_id,row1,count,rep,rank}, ...]`，可直接用于设备身份池，多余字段 App 忽略）。底层 `SCAN_DELAY_MS=3000`、`REG_BACKOFF_MS=4000`、`KEEP_SPAN=30` 写在 yml 里，不暴露为输入。注册失败会递增退避重试并记录接口返回，规避 Actions 出口 IP 限流。

> 序号存普通 JSON（`rank_seq.json`，含 `{rank}`），**不写 `.github/workflows/`**——`GITHUB_TOKEN` 无权改 workflow 文件，写会 403。输入框"记住上次值"由 GitHub 表单原生实现，序号文件负责定时运行读取与持久化。

**首页检测工作流参数**（`check-home.yml`，两个输入）：

| 参数 | 默认 | 说明 |
|---|---|---|
| `use_device_pool`（勾选框） | **勾选** | 勾选=检测 `device_pool.json`（默认）；不勾选=检测 `new_id.json` |
| `rank_n`（排名框） | 空 | 只检测排名≤N；扫 new_id 时必填（不填终止），扫 device_pool（默认）可空 |

底层参数写在 yml 里，不暴露为输入：`HOME_RETRY=3`（异常复测次数）、`HOME_DELAY_MS=180`（每台间隔）、`HOME_OUT=data/home_check.json`。

`HOME_OUT` 字段：`badCount`=异常台数、`recoveredCount`=复测恢复台数、`results[].ok`=是否通过、`results[].rank`=排名、`results[].got`=四类齐全情况、`results[].missing`=缺失分类；下游 merge/finalize 只读 `results[].ok`，字段完全兼容。

## JS 来源（唯一真源）

脚本不入库、不手动维护。**两条工作流运行时都从 HongGuoAPI 仓库在线拉取并解压**：

- 清单：[HongGuoAPI/index.json](https://github.com/xycvip/HongGuoAPI/blob/main/index.json)（`script.path` / `cipherSha256` / `plainSha256` / `version`）
- 密文：`output/main.br`（HGJS 格式 = magic `HGJS` + 版本 + IV16 + AES-256-CBC 密文）
- 解压算法：与仓库 `.github/workflows/decrypt.yml` 完全一致 —— `key=SHA256(SCRIPT_KEY 9位数字)` → AES-256-CBC 解密 → Brotli 解压 → 双重 sha 校验。
- 实现：`scripts/fetch_js.mjs`，输出明文 `main.js` 供 `scan_new.mjs` / `check_home.mjs` 使用。

好处：仓库脚本一更新（重新 pack），工作流下次运行自动用最新版本，不用再手动同步本地 main.js。

## 配置

1. 把本目录推到你的 GitHub 仓库。
2. Settings → Secrets and variables → Actions → 新增 secret `SCRIPT_KEY`，值为 **9 位数字脚本密钥**（与 HongGuoAPI 仓库 `decrypt.yml` 用的是同一个）。两条工作流共用这一个 secret。
3. Actions 页手动跑一次验证：会先打印拉取到的脚本版本和大小，再进入扫描/检测。

## 文件结构

```
.github/workflows/scan-high.yml   # 扫高发：定时+手动触发，输入(rank/scan_count)，一律走注册模式
.github/workflows/check-home.yml  # 首页检测：定时+手动触发，两个输入(use_device_pool/rank_n)，跑 check_home.mjs
scripts/lib.mjs                   # 公共库：目标解析、指纹注入、首屏读取、rep、首页四类校验
scripts/fetch_js.mjs              # 从 HongGuoAPI 仓库在线拉取 main.br → 解压为 main.js（对齐 decrypt.yml）
scripts/scan_new.mjs              # 扫高发主脚本：注册N台→只留30s→按rep降序(相同按首屏)→生成 new_id.json
new_id.json                       # 扫高发产物（根目录）：[{iid,device_id,row1,count,rep,rank}, ...] 按rep降序
data/scan_new.json/.md            # 扫高发明细数据 + 可读报告（含 data/rank_by_rep.json）
scripts/scan.mjs / merge.mjs      # 旧版：扫已有清单排名（保留备查，工作流已改用 scan_new.mjs）
scripts/check_home.mjs            # 首页检测主脚本：复现 discoveryTab 四类校验→揪坏身份，支持只测前N名
scripts/check_all.mjs             # 旧版全接口检测（保留备查，工作流已改用 check_home.mjs）
scripts/merge_to_device_pool.mjs  # 仅扫 new_id：合格身份增量写入 device_pool.json（去重）+ 删除 new_id.json
scripts/finalize_device_pool.mjs  # 两种扫描都执行：按检测结果删除异常身份 + device_pool.json 全量去重
device_pool.json                  # 正式设备池（App 读取）：勾选扫它，或 new_id 合格身份写入目标
data/home_check.json              # 首页检测结果（异常台数+逐台明细）
data/target.json                  # 运行时生成（目标剧集）
```

两条工作流共用同一个 secret `SCRIPT_KEY`（9位数字，运行时在线拉取解密 main.js）。首页检测用原始 main.js（不套用弹幕分页补丁），保证 discoveryTab 校验与线上一致。
