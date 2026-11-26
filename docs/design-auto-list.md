# 千帆自动上架 — 需求整理与开发规划

> 状态：**规划阶段，未开始开发**。本文件只做需求整理与方案设计。
> 日期：2026-11-24

## 1. 目标

在 `www.xiaohongshu.com/goods-detail/*` 商品详情页采集商品数据（标题 / 主图 / 详情图 / SKU 规格图 / SKU 名 / SKU 售价），然后在 goods 面板点「一键上架」，由扩展自动打开千帆后台 `ark.xiaohongshu.com` 并驱动完整的商品创建流程，最终**全自动提交商品**（用户明确选择：不设确认闸门）。

## 2. 手工流程整理（已与用户确认）

| # | 页面 | 动作 |
|---|------|------|
| 1 | `ark.xiaohongshu.com/app-system/pictureSpace` | 新建文件夹，名称 = 商品标题；**若同名文件夹已存在，才追加时间戳区分**。 |
| 2 | `ark.xiaohongshu.com/app-item/good/create` | 上传图片 → 选择刚建的文件夹 → **按顺序**选主图并确认。填入商品标题，等待系统自动生成商品类目，进入下一页。 |
| 3 | 同一流程的下一步 | 删除已有详情图 → 点上传图片 → 选文件夹 → **按顺序**选详情图。 |
| 4 | 同页「商品规格」区 | 「批量设置规格图」选 SKU 图片，确认后列表显示 SKU；把与每张图对应的 SKU 名称填入。 |
| 5 | 同页「价格及库存」区 | 每个 SKU 售价 = **当前采集商品页**同 SKU 的售价；库存统一 `9999`。 |
| 6 | 同页下方 | 运费模板选 **「全国严谨基础包邮」**；开售时间选 **「不设置，手工上架开售」**。 |
| 7 | 同页底部 | 点「保存草稿」，再点「提交商品」。 |

节奏要求：**全程保持正常操作速度**（动作之间加人类量级延迟，不追求快）。

## 3. 已确认的关键决策

| 议题 | 决定 |
|------|------|
| 上传图片字节来源 | **重新抓取 CDN**：用商品页扫描时记录的图片 URL，后台重取后注入上传控件（复用现有 xhscdn Referer 规则）。 |
| 启动入口 | **goods 面板新增「一键上架」按钮**：采集数据后自动打开 ark 新标签页并驱动。 |
| 售价来源（「对标商品」） | **当前采集的商品页**：需新增 SKU 售价抓取能力。 |
| 最终提交 | **全自动直到提交**，无确认闸门；但运行期需有可见进度 + 中止按钮，异常即停。 |
| 文件夹重名 | 仅当同名文件夹已存在时，新文件夹名 = `标题 + 时间戳`；否则用纯标题。 |
| 运费模板 | `全国严谨基础包邮`（原「盐井」为笔误）。 |
| 开售时间 | `不设置，手工上架开售`（原文为「手工」）。 |

## 4. 现状差距（代码事实）

- 已具备：标题、goodsId、主图/详情图 URL、SKU 名 + 预览图 URL（`/toc/variant` 钩子 + DOM 兜底）、后台 `fetchBytes` + DNR Referer。
- **缺失**：**SKU 售价未采集**。`parseSkuVariantResponse()` 当前只取 `contentE1.variants[0].value`（规格名）与 `headerV4.previewImage`（预览图）。钩子转发的是完整响应体，价格字段若在响应里可直接扩展解析；否则需从页面 DOM / `__INITIAL_STATE__` 内联脚本补抓（与笔记详情同思路，isolated world 看不到页面 window）。
- manifest 当前只有一个 content_scripts 入口（仅 `www.xiaohongshu.com` 五个路由），static-check 断言其 matches 精确匹配且入口数 = 1；ark 页面需要新入口，**须同步改 static-check**。
- host_permissions 已含 `https://*.xiaohongshu.com/*`，覆盖 `ark.xiaohongshu.com`，**无需新增域权限**；不需要 `tabs` 权限（`chrome.tabs.create` 可不依赖它，由后台调用）。

## 5. 架构方案

### 5.1 组件与数据流

```
goods 面板「一键上架」
   │  captureListingData()：标题 + 分区图片 URL + SKU[{name, previewUrl, price}]
   ▼
chrome.runtime.sendMessage → background
   │  写入 chrome.storage.local['xhs-enhanced:listing-payload']
   │  chrome.tabs.create('https://ark.xiaohongshu.com/app-item/good/create')
   ▼
ark 页 content script（新 bundle：extension/listing.js）
   │  从 storage 读 payload + 步骤状态（storage.session）
   │  逐步驱动：建文件夹 → 传图 → 填表 → 规格 → 价格 → 运费/时间 → 保存 → 提交
   │  每步 wait-for-condition + 超时失败即停；注入浮动进度面板 + 中止按钮
   ▼
图片字节：listing.js → background.fetchBytes(CDN URL) → File + DataTransfer → input[type=file]
```

### 5.2 关键实现点

- **独立 bundle**：新增 `src/content/listing.js` → `extension/listing.js`，作为 manifest 的**第二个 content_scripts 入口**（`https://ark.xiaohongshu.com/*`，`run_at: document_idle`）。不污染现有 `content.js`，避免其误在 ark 页运行。static-check 相应放宽为 2 个入口并校验各自 matches。
- **步骤状态机**：步骤编号存 `chrome.storage.session`，跨页面跳转可续跑；每步有 `waitFor(selector|text, timeout)`、重试上限、失败即停并保留现场。
- **文件上传**：后台取字节 → `new File([bytes], name, {type})` → `DataTransfer` 赋值 `input.files` → 派发 `change`。需真机侦察确认页面上传组件（React/Antd 等）是否响应此方式；若其只认点击事件，则改为驱动其上传弹窗的文件选择回调。
- **列表顺序**：主图/详情图/SKU 图按采集顺序上传（顺序是业务要求）。
- **进度与中止**：注入一个悬浮面板显示「当前步骤 / 已处理数 / 日志」+「中止」按钮；全自动提交但任何异常状态全县停，绝不猜测继续。

### 5.3 数据模型（payload）

```js
{
  title, goodsId, pageUrl, capturedAt,
  images: { main: [url], detail: [url] },
  skus: [{ name, previewUrl, price }],   // price 为新增采集
  folderName,                            // 运行时按重名规则确定
}
```

## 6. 开发阶段（按依赖顺序）

1. **价格采集与 payload 构造**（goods 页）：侦察 `/toc/variant` 响应与页面 DOM 中的 SKU 价格字段；扩展 `parseSkuVariantResponse` 或新增 DOM 抓取；实现 `captureListingData()` + 单测；面板加「一键上架」按钮并存 payload。
2. **ark 页面侦察**（真机登录态，只读不改数据）：用真实浏览器逐页记录每一步的 DOM 选择器、按钮文案、上传控件类型、类目自动生成等待条件、规格批量设置入口、价格输入框结构、保存/提交按钮。产出选择器清单，更新本文件。
3. **上传与文件夹模块**：实现建文件夹（含重名加时间戳规则）、CDN 重取字节、文件注入上传控件；单测 + mock DOM harness。
4. **表单填写模块**：标题/类目等待、详情图删除与上传、SKU 规格图批量设置与名称回填、价格与库存、运费模板 `全国严谨基础包邮`、开售时间 `不设置，手工上架开售`。
5. **编排与进度面板**：状态机、human-like 延迟、wait/retry、进度面板与中止按钮、失败即停。
6. **测试与联调**：单测（纯函数）+ ark harness（mock 各步 DOM）+ 真机联调。**开发期真机联调只允许跑到「保存草稿」，绝不提交真实商品**。
7. **发布准备**：版本号 minor 升级；manifest + static-check 更新；store/checklist.md 与权限说明补充 ark 页面；AGENTS.md 沉淀；打包走现有 Edge 发布流程。

## 7. 风险与缓解

| 风险 | 缓解 |
|------|------|
| 全自动提交是高影响操作 | 显著的中止按钮 + 全量步骤日志 + 异常即停；开发联调禁止提交；由用户点击「一键上架」作为授权起点。 |
| ark 是 React SPA，类名可能哈希 | 优先用文案 / aria / data-testid 等稳定锚点；侦察阶段固化选择器清单，失败即停而非猜测。 |
| 上传控件可能不响应 `input.files` 注入 | 侦察阶段确认组件类型；准备点击驱动其原生上传弹窗的备选路径。 |
| 价格字段不确定在哪个接口/DOM | 阶段 1 侦察优先；若只有价格区间，则需逐个点规格读价（纳入阶段 1 调研结论）。 |
| 类目自动生成是异步等待 | wait-for 条件 + 超时保护，超时即停并报告。 |
| 重名文件夹判定需查列表 | 建文件夹前先检索同名；命中才加时间戳，名称规则已确认。 |
| static-check 固定单入口 | 显式更新断言为 2 入口 + 精确 matches，避免悄悄放宽。 |

## 8. 测试策略

- 单测：payload 构造、SKU 价格解析、文件夹名生成、步骤规划等纯函数。
- 浏览器 harness：新增 ark 页 mock（`docs` 之外的测试夹具），覆盖各步 DOM 驱动、重名加时间戳、中止、失败即停；不触发真实提交。
- 真机：登录态侦察 + 联调，联调止步于「保存草稿」。

## 9. 非目标（本次不做）

- 不做批量多商品排队上架（一次一个商品）。
- 不上传压缩/拼接后的图片（用采集到的原始 CDN URL 重取）。
- 不新增域权限、不加 `tabs` 权限、不改动 DNR 规则（仍 2 条）。
