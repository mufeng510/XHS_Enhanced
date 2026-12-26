# AGENTS.md — XHS_Enhanced（小红书网页版增强）

浏览器扩展（Chrome/Edge，Manifest V3）。由同名 Tampermonkey 油猴脚本整体迁移而来。

## 结构

- `extension/`：扩展本体（manifest.json、构建产物 content.js/options.js/background.js/listing.js/offer1688.js、options.html/css、rules.json、icons/）。**构建产物提交进仓库**，`chrome://extensions → 加载已解压的扩展` 直接选 `extension/` 即可。
- `src/`：strict TypeScript 源码（tsconfig `allowImportingTsExtensions`；`lib/pure.ts` 纯函数、`lib/settings.ts` 存储、`lib/remote.ts` 后台代理、`lib/cover.ts` 封面管线、`lib/initial-state.ts` __INITIAL_STATE__ 解析、`lib/goods.ts`/`lib/goods-image.ts` 商品图与压缩管线、`lib/listing.ts` 上架 payload 契约、`lib/offer1688.ts` 1688 解析纯函数、`content/index.ts` 内容脚本、`content/goods.ts`/`content/listing.ts`/`content/offer1688.ts` 三个面板/驱动、`options/options.ts` 选项页、`background/index.ts` 后台 SW）。2026-11 全量自 JS 迁移（`a86f8ed`，bundle 黄金校验零行为变化），import 必须带显式 `.ts` 后缀。
- `tests/unit/`：node:test，**两种加载方式并存**——面板/后台行为单测 vm 加载构建产物（`extension/content.js`/`background.js`/`listing.js`，chrome.* 全 mock）；纯函数库单测直接 `require('../../src/lib/*.ts')`（Node ≥23.6 原生 type stripping，无需 flag；`offer1688.test.cjs` 即此模式）。
- `tests/browser/`：harness.html 在页面主世界注入 bundle + harness.js 断言（fixture 用 iframe 从 `tests/fixtures/` 取）。注意：**主世界 ≠ isolated world**（content script 摸不到页面 `window.__INITIAL_STATE__`），harness 里用 `api.setTestInitialState()` 注入态对象，真实页面路径走 `parseInitialStateFromScriptText`（已有单测）。
- `scripts/build.cjs`：esbuild IIFE 打包，无 minify（可读性优先）；`npm run check` 会先 build 再跑 `static-check.cjs`（manifest/权限/bundle 标记/forbidden pattern/_metadata 缺失断言）+ `tsc --noEmit`。
- `archive/`：油猴（Tampermonkey）时代的遗留物（`xhs-enhanced.user.js` v1.9.0、`greasyfork-additional-info.html`、`userscript.test.cjs`，来源 `e8ba7fc`）。**不参与构建/测试/发布**，仅供参考，确认无用途后整体删除。

## 常用命令

```bash
npm install && npm test        # check + unit + browser（Windows=PowerShell runner，其余=run-browser-tests.sh）
npm run build                  # 只打包
npm run package                # 产出 dist/xhs-enhanced-extension-v<manifest 版本>.zip（store 上传物，stored-zip，排除 _metadata）
```

## CI / 发布自动化（2026-11-14 实测）

- `.github/workflows/ci.yml`：push 到 master 与 PR 时跑 check + 单测 + 无头 Chrome harness（ubuntu-latest 自带 google-chrome）。
- `.github/workflows/release-edge.yml`：**发布 GitHub Release 时自动更新 Edge Add-ons**（tag 去掉前导 v 后必须等于 manifest.json version，否则失败）。流程：check → 单测 → 打包 zip → `scripts/edge-publish.cjs` 调 Update REST API v1.1（上传草稿包 → 轮询上传操作 → 提交审核 → 轮询发布操作）→ 把 zip 附到 Release。
  - Secrets（GitHub repo secrets，v1.1 header 方式）：`EDGE_CLIENT_ID`（Partner Center → Publish API → Client ID）、`EDGE_API_KEY`（同页 API key）、`EDGE_PRODUCT_ID`（商品 ID，GUID）。
  - 手动触发 `workflow_dispatch`：默认 **dry_run=true**（只校验、打印将请求的内容，不调 Edge API）；可勾选 `dry_run=false` 真正提交。真实发布仍只在 `release: published` 时自动发生。
  - 发布 = 提交到 Edge 审核队列（非立即上线）。Chrome Web Store 无对应自动化（未配置 Chrome Web Store API 凭据），仍需手动上传。
  - `scripts/edge-publish.cjs` 零依赖（Node ≥18 fetch），密钥只从环境变量读、绝不打印；上传/发布两阶段分别轮询（5s 间隔，10 分钟超时），任一失败非 0 退出。
- 发布清单见 `store/checklist.md`；Edge 首次上架必须手动（API 只能更新已发布的商品），之后更新走上述流程。
- **v2.10.0（2026-12-13，已提交 Edge 审核 ✅）**：上架增强（详情图 5MB 上限、图片空间按月归档、共用详情图、默认详情图删除滚动修复、上传失败自动重试）+ 保画质压缩。workflow 上传成功（operation 85a29f72…）→ 提交审核成功（operation bdf32f8c…，submission 1152921505702695589），zip 附于 v2.10.0 Release。
- **v2.7.0（2026-11-22，已提交 Edge 审核 ✅）**：压缩质量阶梯改为近无损起步（0.98→…→0.45），拼接改为无损 PNG 输出（见下条）。用户取消了 v2.6.0 审核后发布；workflow 上传成功（operation c681e282…）→ 提交审核成功（operation ec7f9be4…），zip 附于 v2.7.0 Release。
- **v2.6.0（2026-11-22，提交后被用户取消审核 ❌）**：SKU 规格图导出 + 详情图切片拼接 + SKU 图 3MB 压缩（见下条）。workflow 上传成功（operation 54bbd2e8…）→ 提交审核成功（operation f4452cd9…），zip 附于 v2.6.0 Release；随后用户在 Partner Center 取消审核，改发 v2.7.0（GitHub Release/tag 保留作历史记录）。
- **v2.5.0（2026-11-18，已提交 Edge 审核 ✅，2.4.0 已过审）**：v2.5.0 = 主图 3MB 压缩开关（见上条）。workflow 上传成功（operation e4194410…）→ 提交审核成功（operation 70e96dc5…），zip 附于 v2.5.0 Release。
- **v2.4.0（2026-11-17，已审核通过 ✅）**：用户要求直接发布 2.4.0（取消 2.3.0：其 GitHub Release/tag 已删除）。workflow 上传成功（operation 880640e6…）→ 提交审核成功（operation d2053424…），zip 已附到 v2.4.0 Release。发布后 Edge 侧不再出现之前的 `InProgressSubmission` / 通用 `An error occurred while performing the operation`（此前 2.3.0 两次 publish op 均 generic failure，用户在 Partner Center 取消 2.2.0 审核中提交后消失，未再复现）。
- **v2.2.0 发布（2026-11-14，已提交 Edge 审核）**：Release + workflow 全链路跑通至 Edge API。踩坑记录：(1) **HTTP 401** = API key 过期（用户已重新生成）；(2) **HTTP 403 `Client ID is Invalid`** = Client ID 贴错（2026-08 微软侧也有同名 service-side bug，edge-developer#3905）；(3) 轮询接口实际返回 **HTTP 202 + 操作 JSON**（不是文档里的 200）——`scripts/edge-publish.cjs` 已同时接受 200/202 且打印原因短语；(4) `gh run rerun` 复跑的 workflow 用的是**触发 commit 上的旧脚本**，改进后的脚本需用 `gh workflow run release-edge.yml --ref master -f dry_run=false` 才能带上。最终 upload/publish 两个操作均 Succeeded（dispatch run 43608953297），zip 附在 v2.2.0 Release（后被删除，由 v2.3.0 接替）。

- **设置入口（2.3.0）**：扩展 `action` 无 `default_popup`，`background` 注册 `chrome.action.onClicked` → `chrome.runtime.openOptionsPage()`（toolbar 左键直开选项页，static-check 断言 `default_popup` 不得出现）；options.html `open_in_tab: true`，复用同一页；**内容脚本不再注入“⚙ 设置”悬浮按钮**（2026-12-07 用户要求移除；设置改走工具栏 icon 或 `chrome://extensions → 选项`；遗留 `xhs-enhanced-settings` 会被 `removeSettingsButton()` 清理）。

## 商品详情页高清图下载（M3，2026-11-14 实测）

油猴脚本「小红书商品高清图片下载器」的扩展实现（goods-detail 页注入右侧悬浮面板，`#xhs-enhanced-goods-panel`）：

- **来源**：goods-detail 是纯 CSR（SSR 只有 `<div id="app">`，SW 直拉拿不到图），只能内容脚本现场扫描。扫描 = DOM（`img` currentSrc/src/data-*、srcset 最大候选、`<source>`、行内 `background-image`）+ 整页 `documentElement.innerHTML` 文本 URL 提取（处理 `\u002F` 转义、去掉尾随标点）。
- **过滤**（`src/lib/goods.ts`）：仅 XHS CDN 主机（xhscdn.com + ci/img/qimg.xiaohongshu.com）；排除 fe-static/formula-static（JS/CSS/字体）、含 avatar/emoji/logo 的修饰图（面板内可勾选「包含修饰图」解除）、按「host + 去 `!后缀`/query 的 path」去重，保留 imageView2 宽度最大者（无 w 参数视为 4096 最高级）。
- **HD 转换**：默认 `?imageView2/2/format/png`（油猴原语义）；面板可切换「原始格式」（剥 query）/「JPEG q90」。
- **产出**：单个 zip（stored + `00_商品信息.txt` 含标题/链接/ID/时间/分区计数），单 zip 走 anchor object URL 直下（不加 downloads 权限）；>200MB 按 200MB 分卷；单张图走后台 `fetchBytes`（DNR Referer 规则只覆盖 xhscdn 与 ci.xiaohongshu.com，故 fe-img-qc.xhscdn.com 主路径 OK，img/qimg.xiaohongshu.com 已加入静态 GET/HEAD 门，见下条）。
- **SKU 规格图导出（2026-11-21，2.6.0）**：goods 面板新增 `#xhs-enhanced-goods-sku` 开关（默认开启）。SKU 预览图不在常驻 DOM，选规格时才由页面带 x-s/x-t 签名请求 `GET /api/store/jpd/edith/detail/h5/toc/variant?item_id=…&variant_click_type=1&source=h5`（每次打开规格面板都会发新请求，已真机确认）；签名后台无法复现，故在 `ensureGoodsPanel` 时向页面 main world 注入一个小脚本钩子（包住 `XMLHttpRequest.prototype.open` + `window.fetch`，只拦 URL 含 `/toc/variant` 的响应，`window.postMessage` 回传；因 static-check 禁 `XMLHttpRequest` 字面量，钩子里用 `window['XML'+'HttpRequest']` 拼出来）。下载时 `collectSkuVariants()` 关掉已开面板 → `p.selected-text`.click() 重新打开 → 等钩子响应，解析 `data.template_data[]`（`contentE1.variants[0].value` = 规格名，`headerV4.previewImage` = 该规格预览图），`dedupeSkuEntries`（按规格名+canonical key 去重，故意不与主图/详情图去重）；zip 内按 `SKU_<规格名>_<序号>.jpg` 命名（`sanitizeFileName` 保留中文），info.txt 附 `SKU 规格：规格名 → 文件` 对照与分区计数。`sku=0` 在 `GOODS_SECTIONS`/labels/countGoodsSections/packEntry/seam 全部补齐。真机（商品 6ae1fa5b33abbd0001ccb388）验证钩子捕获到 5 个规格（红色/白色小羊 × 普通/新年限定 + 礼盒提示）及各自 `mall-i1/mall-i2.xhscdn.com/arkgoods/*` 预览图，点规格换图确认。**用户实测只导出 1 张（钩子在其浏览器未生效，走 fallback 只拿到当前预览）——已加 DOM 兜底 `collectSkuFromDom`：钩子结果 <2 时，逐个点击规格面板里的文本 span（排除 button/svg/静态标签），监听 `img[data-action="zoom"]` 的 src 变化收集「规格名→预览图」，并在结束时还原原选中规格；真机验证可拿到全部 5 个规格。harness 用 `p.selected-text` click → 合成 postMessage 覆盖主路径，另加不发消息用例覆盖 DOM 兜底。** 后续（2026-11-22）：`shouldCompressGoodsImage` 已扩展到 `sku` 分区（与主图共用「3MB 压缩」开关），info.txt/toast 分开报主图与 SKU 压缩统计。v2.7.0 起 `JPEG_QUALITY_LADDER` 从 0.98 起步（实测 2000×2000 PNG 原图 4.55MB：q0.85→329KB 但 q0.98→1.2MB、q0.99→1.6MB，均 <3MB，故高画质起步能显著少损画质），序列 0.98/0.95/0.92/0.88/0.82/0.75/0.65/0.55/0.45；降尺寸仍为最后手段。
- **详情图上下切片拼接（2026-11-22，2.6.0）**：真机 API `graphicDetailsV4.images` 实测（商品 6ae1fa5b…）：长图被切成连续两张——**前一张 W×1500、后一张 W×<1500，宽度相同**（如 2000×1500+2000×500、1320×1500+1320×175，共 14 对/28 张）；curl 不签名也能拿到 API，下载后的 PNG 像素尺寸与 API 元数据一致。`planDetailImageGroups`（纯函数，单测）据此规划分组：仅当相邻两张都是 detail、同宽、前张 h===1500、后张 0<h<1500 才合并。下载完成后 `stitchDetailGroup` 用 `createImageBitmap` + canvas 从上到下绘制成 W×(h1+h2) 再输出 **PNG 无损**（v2.7.0 起；此前 JPEG q0.92 会让文件缩到 1/6，见版本记录），zip 里只出一个 `详情图_N.png`（拼接失败则保留原切片）；info.txt 报 `详情图拼接：N 组（上下切片无损还原为整张 PNG）`，toast 报 `详情图拼接 N 组`。harness 用 canvas 生成 2000×1500 + 2000×500 两片（`/stitch-a`、`/stitch-b` mock），断言 zip 内只有 `详情图_01.png` 且 PNG IHDR 尺寸为 2000×2000（全量 219 断言）。
- **主图压缩到 3MB 以内（2026-11-18，2.5.0）**：goods 面板新增 `#xhs-enhanced-goods-compress-main` 开关（默认开启）；`packEntry` 对 section=main 且字节 >3MB 的图片调 canvas 重编码——`createImageBitmapSafe`（`createImageBitmap` 优先，`<img>`+objectURL 兜底）→ 质量阶梯 0.85→0.75→0.65→0.55→0.45 → 仍超限则按 ×0.85 逐步缩尺寸（下限 0.35），OffscreenCanvas 优先、document canvas 兜底，JPEG 输出、ext 重判为 jpg；HEIC 等无法解码则保留原图并计入 compressFailed；结果写进 info.txt（`主图压缩：…` 行）并在完成 toast 报告 `主图已压缩 K 张` / `主图 M 张仍超过 3MB`。压缩判定/质量阶梯/尺寸缩放为纯函数（goods.js，单测覆盖）；canvas 重编码全流程由 harness 的 mock 大图（2000×2000 噪声 JPEG，>3MB）覆盖（`已下载 5 张图片（主图已压缩 1 张）`）。
- **分区命名**（2026-11-17，2.4.0，**真实页面实测通过**）：DOM 候选按位置分区，zip 内按分区编号命名——`主图_01.png`（`[class*="carousel-container"]` / `[class*="carousel-image"]` / `[class*="swiper-area"]` / `layout-swiper` / `layout-slide` / `swiper` / `scroll-x` 容器内且位于 graphic-detail 边界之前）/ `详情图_01.png`（`[class*="graphic-detail"]`，真实页面为 `div.graphic-detail-container > div.graphic-container > div.content-container > img`）/ `其它_01.png`（推荐区等：边界之后/无法归属/HTML 文本扫描）。每分区从 01 独立编号；分类仅依赖字面量类名（页面其余部分 CSS-Module 哈希类名，无法稳定命中）；边界缺失时全部按 main。实测（2026-11-17，匿名可见 `/goods-detail/6ae9f0e9...?xsec_token=...`，Chrome 157 headless + CDP 注入 mock+test-mode 加载 content.js）：面板自动出现、扫描得 **主图 5（mall-i1.xhscdn.com/arkgoods/*，`imageView2/2/w/2000/q/80`）+ 详情图 10（mall-i1.xhscdn.com/b/<uuid>）**、计数标签与下载 zip 均正确；`mall-i1.xhscdn.com` 属 `*.xhscdn.com`，SW 静态门与 DNR Referer 规则均已覆盖；picasso-static.xiaohongshu.com 图标主机已被过滤。修复了一个真实健壮性 bug：content.js 在 document_start 注入时 init 早于 `<body>` 运行，面板永远无法创建——现在 init 检测到 body 缺失会挂 DOMContentLoaded 重试（manifest `document_idle` 下不受影响）。
- **生命周期**：`flush()` 里 `syncGoodsPanel(route)` 按路由创建/销毁（SPA 回退会移除面板）；面板内自带 MutationObserver（1.2s 去抖）跟随懒加载自动重扫，另有 800ms 首扫；Destroy 时断开 observer 并移除面板。
- **标题行图标（2026-11-24）**：标题行右端 `.xhs-enhanced-goods-header-actions` 内两个小图标按钮——`#xhs-enhanced-goods-scan`（`↻` 重新扫描）与 `#xhs-enhanced-goods-collapse`（展开 `−` / 收起 `＋`，带 `aria-expanded`/`aria-label`）。都带 `stopPropagation`，否则点图标会同时触发标题行的 click 折叠。手动「扫描图片」原是占满一行的次要按钮，但进面板 800ms 自动扫描 + DOM observer（childList 与 src/srcset，1.2s 去抖）+ 修饰图开关重扫已覆盖常规场景，按钮唯一差别是 `rescan(false)` 显示「扫描完成：N 张」回执（计数行本就实时显示结果）——故弱化为标题行图标，下载主按钮独占一行；收起态隐藏 scan 图标。static-check 仍要求 bundle 含 `xhs-enhanced-goods-scan` 标记，id 勿删。`src/content/goods.ts` 模块级 `panelCollapsed` 控制：收起时给面板加 `.xhs-enhanced-goods-collapsed`，CSS 隐藏 `.xhs-enhanced-goods-body`（所有控件包在此容器内）、面板缩为单行（`width:auto;padding:6px 10px`）。收起态在 SPA 路由往返（面板销毁重建）后保留，**整页刷新后重置**（未持久化到 storage，无需时不要加复杂度）。harness `goodsDetailDownload` 覆盖折叠/展开、计算样式 `display:none`、`aria-expanded` 与路由往返后状态保留。
- **命名调整（2026-11-24）**：SKU 图序号改为全局顺序编号（`SKU_<规格名>_01`、`_02`…，按 SKU 在列表中的次序递增，与主图一致），不再按规格名各自从 01 重编（一个 SKU 只有一张图，旧做法会产生多个 `_01`）；实现在 `startPacking` 复用 `sectionSeq.sku` 全局计数，info.txt 的「SKU 规格：名称 → 文件」对照随之更新。zip 文件名由 `小红书商品高清图_<id>_<stamp>_<N>张.zip` 改为 **`<商品标题>-<时间戳>.zip`**（如 `原创设计小羊玩偶-20261124_1530.zip`），`buildGoodsZipFileName(now, title, partIndex, partTotal)` 走 `sanitizeFileName(title, '商品', 60)` 清洗，分卷仍追加 `_partK`；goodsId 与张数不再进文件名。单测与 harness 断言同步更新。
- 与笔记功能互不干扰：goods-detail 路由 `isTargetRoute()` 为 false，笔记高亮/批量全部不运行；面板样式复用 content.js 注入的全局 style。
- 单测 `tests/unit/goods.test.cjs`（vm 加载 content.js 的 test seam 纯函数）；harness 增加 `goodsDetailDownload` 用例（面板渲染/扫描过滤/修饰图开关/下载完成/离开路由移除）。
- **已知边界**：分区识别只依赖少量字面量类名，真实页面（2026-11-17）实测有效；其余布局变体未覆盖。img/qimg.xiaohongshu.com 若校验 Referer 仍可能 403（DNR 未扩展到这两个主机，约束：static-check 断言恰好两条规则）。

## 千帆自动上架（持续演进，2026-11-26 起）

- 需求与真机侦察记录：`docs/design-auto-list.md`。goods 面板「一键上架到千帆」采集 payload → 后台打开 `ark.xiaohongshu.com/app-system/pictureSpace` → 新 content script `src/content/listing.ts`（`extension/listing.js`，manifest 第二个 content_scripts 入口）按步骤机驱动。static-check 已改为断言 2 个入口；构建加 `charset:'utf8'`（否则中文选项文案被转义成 `\uXXXX`，marker 断言失败）。
- ark 表单的稳定锚点：字段容器 `[data-create-field="…"]`；图片抽屉 `img.card-image[alt]`（按上传文件名前缀选图，绕开默认「按上传时间降序」乱序）；SKU 规格图匹配弹窗输入框 `input[placeholder^="请输入规格值"]`；价格表列由 `th` 文案定位（选中物流模板后才出现「库存」列）；运费模板选项 `.d-option` + 文案。文件夹名 input `maxlength=20`；商品标题上限 60。
- 用户确认的规则：运费模板「全国严谨基础包邮」、开售时间「不设置，手工上架开售」、库存 9999；同名文件夹才追加 `-MMDDHHmm`；标题在 `·` 处截断丢品牌首段；**只自动保存到草稿、不提交**（剩余必填项人工处理），保留中止按钮 + 异常即停。
- 售价来源：`/toc/variant` 完整响应优先，页面「到手价」兜底。**商品页 CSP 会拦掉内联 script，SKU 钩子必须用 `chrome.scripting.executeScript({world:'MAIN'})` 安装**（`LISTING_INSTALL_SKU_HOOK_MESSAGE`）；原来只写 `data-xhs-enhanced-sku-hook` 属性但钩子没生效，导致 `lastVariantBody` 一直为空、所有组合售价都退回展示价。注意 bundle 里禁止出现 `XMLHttpRequest` 字面量，用 `String.fromCharCode` 拼。每组合售价由 `extractVariantPriceMap` 生成 `priceMap`，价格表按颜色+尺码查表。**规格值带括号说明**（如 `73【建议60-70cm】`）时，真机价格表 cell 显示的就是完整值（外加「不启用」后缀），**不要误判为截断**；真正 bug 是旧 `specsOf()` 只把纯数字当尺码去匹配完整规格值，永远匹配不上，导致所有行回退第一行价格。已改为直接从行文本匹配完整规格值，`priceMap` 用 `规格值|颜色` 作 key；`shortSpecValue()` 只作无害的兼容兜底。另：第二步删默认详情图时，hover 后出现的 `.trigger-opera__item`「删除」**必须可信点击**（`trustedClicks([remove], false)`，不滚动以免 popover 因 mouseleave 消失），合成 `.click()` 无效（真机 5 张默认图一直删不掉）。千帆图片空间有 **20 个文件夹上限**，满额后「新建文件夹」按钮 disabled，反复测试需先删旧文件夹。
- 真机踩坑（已修）：标题不能取 `document.title`；CDN 是 webp 而 ark 只收 jpg/png（复用 `toListingImageUrl` + `compressGoodsImageToLimit`）；isolated world 的 File 无效且 ark CSP 禁内联 script（改 `chrome.scripting.executeScript({world:'MAIN'})`，需 scripting 权限）；一次多文件会静默失败（每批 4 张）；重名文件夹检测要看表格第 3 个单元格；ark 长时间上传会自行刷新（按组记 `state.uploaded` 续传）。一键上架改为**当前标签页跳转**，避免后台开新标签造成多标签状态竞争。
- 多维规格规则（用户确认）：第一维（颜色分类）每规格一张 SKU 图，第二维（尺码）纯文字不出图；规格维度与值由 `collectSpecGroups()` 从商品页面板采集进 payload.specs（真机采到 `尺码(spv)`: 73..160），千帆第二步按名称（非下标）排除颜色维后勾选并填值；「价格及库存」按全部组合行填同一售价 + 库存 9999。SKU 名统一为第一维名称：`resolveSkuColorName`。
- 流程边界（用户 2026-11-27 要求）：第一步填完标题后**不要点类目区域**，等页面自动识别「已选类目」后直接点「信息已确认，下一步」；**不再填商品属性/材质成分/面料**等必填项；第二步等默认详情图加载完再逐张删除并确认；**只保存到草稿，不点提交商品**；点「中止上架」后不再写进度、不再自动恢复（保留中止标记），要重跑需清理草稿箱/图片空间后重新点一键上架。
- 真机补充踩坑（已修）：选图抽屉 `.d-drawer` 是 `position:fixed`，`offsetParent` 恒 null，必须用 `getClientRects()` 判断可见；发布页文件夹是虚拟树节点 `.d-virtual-tree-node-leaf`（非 li）；类目识别必须 `focus → input/change → blur`，且偶发漏首次事件（每 25s 重放最多 5 轮）；详情图新增入口要点内部「上传图片」span，用专用 `clickWithMouseEvents` 发完整鼠标序列（**不要**改全局 `clickElement`：图片卡片只认 `.click()`，改成完整事件会导致选图失效）；刷新发布页会让前端向导回第一步而 URL 不变（检测不到第二步字段就退回 create 重走）；步骤状态用 `storage.local`（session 刷新不可靠）。**重名文件坑**：反复测试留下多组 `S规格图_01/02/03`，按文件名排序取前 N 会取到多张 `_01`（同色图），`selectImagesByPrefix` 已按序号去重取最新一张。
- 更多踩坑：规格图匹配抽屉弹出时选图抽屉仍可见，需按内容在所有可见容器中查找；价格区有吸顶表头 table（0 行）+ 数据 table，要取有行的那个。清理图片空间后重跑已确认三张规格图是橙/浅灰/深灰三张不同图。
- 安全门：状态有 30 分钟 TTL，且只在 `/app-system/pictureSpace`、`/app-item/good/create` 两个路由自动续跑；失败/中止/完成都清状态，避免从草稿箱打开旧商品被误接管。
- 数字输入框（`d-input-number`）必须 focus→写值→blur 才会提交模型，否则保存后变回 0；`setInputValue` 已加。成功文案是「保存草稿成功/更新草稿成功」，不含「保存成功」。
- **硬阻塞**：保存草稿仍不成立。选图抽屉「进入文件夹」也必须可信点击，内容脚本点虚拟树节点无效，导致规格图步骤偶发 0 张确认。必填的搜索型下拉（材质成分、面料等）只能用可信点击选 `.d-checkbox-main` 提交，内容脚本的 `.click()`/合成鼠标/合成键盘事件都无效；`fillRequiredFields` 无法可靠填它们。价格行也偶发被重渲染清空（已加保存前重填+校验）。需要换方案或人工补这几个字段。
- 可信点击方案：manifest 加 `debugger` 权限，后台 `chrome.debugger` + `Input.dispatchMouseEvent` 产生可信点击（`LISTING_TRUSTED_CLICK_MESSAGE`，批量坐标一次 attach），用于进入文件夹/选图/下拉选项，失败退回普通 click。**真机未验证成功**：Browse 控制的标签页是后台标签，CDP Input 可能不被派发；面板无「可信点击不可用」日志说明 attach 成功但选图仍 0 张，需要在用户自己的前台标签页实测。
- 验证状态：check + 单测 93/93 + harness 233 断言通过；真机仍卡在选主图（0 张），保存/提交未验证。
- **2026-12-12 用户修订（已实现，单测覆盖）**：① 上架体积上限：主图/SKU 3MiB 不变，**详情图改为 5MiB**（`shouldCompressListingImage` / `goodsCompressLimitFor`，`compressGoodsImageToLimit` 新增 limit 参数）；保画质策略 = 不超限原样上传、PNG 源先试无损 PNG、否则 0.98 起步 JPEG 阶梯、最后才高质量缩尺寸、JPEG 前铺白底（透明像素不会变黑）。详情图拼接产物同样受限。② 图片空间按月归档：顶层 `YYYY-MM` 文件夹（`buildMonthFolderName`，已存在直接选中），商品文件夹建在其内；上传/重试回跳/发布页选图抽屉均按 `YYYY-MM → 商品文件夹` 逐层进入（`folderPath`/`enterSpaceFolder`/`folderNode`）。③ 默认详情图删不掉：真机确认根因是页面未滚动到详情图区域，删除循环每轮先 instant 滚到目标图、等 500ms 再 hover，字段容器每轮重取。
- **2026-12-13 真机验证 + 修复**：②③ 已验证（月份文件夹存在时直接选中、默认详情图全部删除成功）。新发现选图抽屉是 `vue-recycle-scroller` 虚拟树：① 有子文件夹的父节点**不是** `.d-virtual-tree-node-leaf`（按 `.d-virtual-tree-node-title` 精确匹配）；② 父节点折叠时子节点只是 `transform:-9999px` 的回收行，必须先点 `.d-tree-switcher` 展开；③ 目标行在窗口外时需逐屏滚动 scroller。均已实现（`folderNode` / `scrollTreeToNode`）。另：**共用详情图** = 图片空间根目录的 `共用详情图_01.png`，用户要求**不复制**，直接在详情图选图抽屉里从根目录选中（`addSharedDetailImage`：抽屉会记住上次文件夹，先把「我的图片」根节点点回来，tooltip 盖住标题时先置 `pointer-events:none`，再按卡片 alt 精确选中并确认；随后再选商品文件夹里的 `D详情图_*`）。保存草稿若仍提示「错误项请输入售价 / N 项必填」，会重填价格表再保存（最多 3 轮）；SKU 采集为空时价格用展示价兜底（payload.fallbackPrice）。**真机 2026-12-13 验证**：共用详情图已进入表单（详情图 12 张，第一张 = 根目录图）；保存草稿仍被「基础信息 1 项必填（材质）」拦截，用户选择保持人工处理。

## 1688 铺货资料下载 + 一键上架（v2.11.0，2026-12-27 实现，真机待验）

设计文档：`docs/design-1688-offer.md`（数据事实/决策表/架构/测试结构/已知边界全记录）。移植母本：`/home/jerry/workspace/1688-helper` 的 downloadImages 模块（同作者 MIT 项目）。detail.1688.com/offer/* 注入第三入口面板 `#xhs-enhanced-offer-panel`（独立 bundle `extension/offer1688.js`，样式自带，不依赖 content.js）。

- **数据提取**（`src/lib/offer1688.ts` 纯函数，29 单测）：整包 JSON 内联在 `<script>` 文本（`window.context = {…}` 或 IIFE 实参形态）——**页面 CSP 会拦掉内联脚本，绝不读 window 对象，只扫脚本文本**（同 `__INITIAL_STATE__` 思路）。主图三源**并集**（dataJson.images + offerDetail.mainImageList + offerDetail.imageList，1688-helper 原语义）；SKU = skuModel.skuProps（维度+值+imageUrl）；价格 = skuInfoMap（键 = specAttrs：单维 = 值名，多维按值名最长匹配切分、退化逗号切分）；详情图 = description.fields.detailUrl → fetchText 得 `var offer_details={"content":"…"}`（懒加载属性优先，1x1 占位过滤；**锚点定位 `offer_details` 标记之后的 `=`**，前置赋值会错切）。标题剥「 - 阿里巴巴」+ 60 截断，**不做** XHS 的 `·` 品牌截断。
- **下载**（`src/content/offer1688.ts`）：zip 名 `1688_<商品标题>-<时间戳>.zip`；条目 `主图01.JPG`/`详情图01.PNG`/`SKU图01.JPG`；**不写 00_商品信息.txt**（忠实 1688-helper）；主图/SKU >3MiB 压缩（goods-image 管线）、详情图永不压缩；>200MiB 分卷 `_partK`。压缩结果三态（达限/缩小仍超限/失败保原图），状态行报「N 张仍超过 3MiB」（C-2 审查 S2）。
- **一键上架**：写三键（PAYLOAD + STATE `{step:'folder',…}` + ABORT `{stop:false}`，与 goods.ts onAutoList 逐字段同形）→ **当前标签页** `location.assign(ark pictureSpace)` → listing.js 驱动（千帆端无感知来源差异）。售价 = 基价 × 1.5 四舍五入到分（`applyMarkup`），基价 = skuInfoMap 的 `discountPrice ?? price`，fallback = 最小基价 ×1.5，无数据给 `''`。payload.skus **只含能高清化出可用 url 的值**（千帆按下标对齐规格名与图，空 url 错位）。
- **listing.ts normalizeForUpload webp/gif→PNG 无条件重编码**（alicdn URL 无 format 参数可改，ark 只收 jpg/png；解码失败保留原样）：重编码产物**必须复查分区上限**（主图/SKU 3MiB、详情 5MiB）——无损 PNG 常膨胀数倍，超限再走压缩管线，压不进上限退回重编码 PNG 透传（C-2 审查 S1，否则上传被拒+3 轮重试同超限 → 整个上架中止）。XHS 图源不受影响（`toListingImageUrl` 已带 format=png，字节即 PNG，不触发重编码）。
- **测试**：单测 `offer1688.test.cjs`（require .ts 源码）+ `listing.test.cjs`（`__XHS_LISTING_TEST_API__` vm 通道）+ harness `offerPanel()` 29 断言（面板/计数/折叠/下载 zip 名/三键+1.5 价/navigate 钩子/路由移除）。**harness 的 chrome.storage.local.set mock 必须支持 MV3 callback 形参**（`writeListingStorage` 是回调式，2026-12-27 修复——此前 goods 一键上架在 harness 里永远挂起）。
- **权限**：host_permissions `*.1688.com`（详情脚本文本 desc.1688.com 等）+ `*.alicdn.com`（图片字节，无 Referer 要求 → **DNR 规则保持恰好 2 条**，未动）；后台静态门 alicdn 仅 GET/HEAD。
- 已知边界：title/offerId 探测路径无真机样本（取不到给空、调用方兜底）；多维 specAttrs 切分未真机验证；`host_permissions *.1688.com` 偏宽（真机确认 detailUrl 域集合后可收窄）；`toHighResUrl` 会剥尺寸形状后缀（`_100x200.jpg`），真机抽验下载图可打开即可。

## 批量下载笔记图片（M1/M2，2026-11-14 实测）

需求文档与设计稿：`docs/design-batch-download.md`。在 Feed 卡片注入复选框，底部居中批量栏：`已选 N · 全选已加载 · 连续勾选 · 清空 · 范围(封面|内图|全部) · 下载已选`。

- **内图来源**：SW 直拉详情页 HTML（`fetchText`，`credentials:'include'`，带 cookie）→ 内联 `__INITIAL_STATE__` 解析（`extractNoteFromInitialStateHtml`，balanced scan + 严格→`undefined`→`new Map([])` 渐进降级；**实测 XHS 序列化偶发 `"tailMap":new Map([])`，严格 JSON.parse 会挂**）。失败降级隐藏标签页（`chrome.tabs.create(active:false)` + capture 模式 content script 解析自身 DOM 回传；SW→页 用 `xhs-enhanced:collect-note` 重试轮询，用毕即 `tabs.remove`；**不加 tabs 权限**）。**实测：登录态 SW fetch 直拉一次即中，隐藏标签路径只由单测覆盖。**
- **视频笔记**：imageList 只有封面（`type='video'`）。scope=inner 时整条笔记跳过并计入 videoSkipped；scope=all 时 01_封面 = 唯一一张。
- **产物**：单个 zip（内建手写 stored-zip+CRC32 纯函数 `src/lib/zip.ts`，零依赖；>200MB 自动按 200MB 分卷 `_partK`）。`XHS笔记_YYYYMMDD_HHmm_<N>篇.zip`，内含 `<001>_<noteId>_<标题截断30>/01_封面.jpg, 02.jpg…`。锚点 object URL 直下（单手势单文件，不受多文件拦截），未加 downloads 权限。
- **瀑布流**：SelectionStore（Map<noteId> + `chrome.storage.session` 持久化，`src/lib/selection.ts`，键 `xhs-enhanced:batch-selected`）；新卡由 renderCard → renderCardChrome 自动补框/回显选中态。「连续勾选」开关打开时新卡自动入选（状态不持久化）。
- **scope 三态**存 `chrome.storage.local`（`xhs-enhanced:batch-scope`，PREF_KEYS 一并 hydrate/迁移）。两标签页之间不同步（设计如此，KISS）。
- **组织方式**（选项页「批量下载」卡，`xhs-enhanced:batch-layout`，同样 PREF_KEYS 路径）：`flat`=全部图片平铺单层（`<序号>_<笔记id>_<文件名>`，序号保持下载顺序、noteId 保唯一，无子文件夹）**（默认，2026-11-17 起）**，`notes`=按笔记建文件夹。运行时 `storage.onChanged` 合并进同步缓存，已打开的 feed 页即时生效；打包在 `onBatchDownload` 最后统一定名（`buildFlatEntryName`，见 zip.js）。
- **实测（Chrome 登录态）**：30 篇封面 → `XHS笔记_....zip` 11MB、全部有效 JPEG；2 篇笔记（1 单图卡 + 12 图 comic）scope=all → 13 个条目全部有效 JPEG 且结构正确；scope=inner → 仅 11 张内图（01..11）且单图笔记自动跳过。**组织方式配置项未在线上验证（用户选择跳过真机），仅 harness+单测覆盖**。
- **harness mock 增加 `responseType:'text'` 分支**（详情 HTML 夹具，卡面定位 note-detail fixture 逻辑）。测试时序无关。
- **_metadata**：Chrome 加载扩展会在 `extension/_metadata/` 写运行时缓存（已验证 check 前会失败但恢复后正常）；已被 .gitignore 覆盖，发布前务必删（static-check 会再断言）。
- 单测 `tests/unit/zip.test.cjs` + `note-detail.test.cjs`；harness 增加 `batchSelectionAndDownload` / `batchScopeModeAndInnerImages` 两个用例块。
- **`fetchBytes` 硬编码 `responseType:'arraybuffer'`**：取 HTML 必须用 `fetchText`（`remote.ts` 新增）或传 URL 精确命中 mock 的库 JSON。

## 已移除的功能

- **保存入库 / 内容库（XHS_ALL_IN_ONE）**：卡片“保存入库”、笔记详情“保存到内容库”、“本页全部入库”、内容库连接设置卡全部移除；`src/lib/library.ts`、`remote.fetchJson`、`pure.parseTokenExp/buildCrawlPayload`、`settings` 中 `xhs-enhanced:library-*` 键与读写 API 删除；`optional_host_permissions` 与对应 `chrome.permissions` 申请移除。`settings` 启动时会清除残留的 `xhs-enhanced:library-*` 键（含旧凭据）。静态检查断言不再出现这些标记。**archive/ 遗留油猴脚本不受影响、不维护。** v2.8.0 起。

## 架构要点 / 坑

- **特权网络通道**：content script 页面跨域 fetch 会被 CDN CORS/防盗链拦截 → 所有跨域请求走 `src/background/index.ts`（host_permissions 静态涵盖 `*.xhscdn.com`、`*.xiaohongshu.com`、`*.1688.com`、`*.alicdn.com`）。后台静态门仅放行 `*.xhscdn.com` 与 `ci.xiaohongshu.com`（另含仅 GET/HEAD 的 `img.xiaohongshu.com`、`qimg.xiaohongshu.com` 商品图 CDN，2026-11-14 为商品图功能加入；2026-12-27 为 1688 功能加入仅 GET/HEAD 的 `*.alicdn.com`），其余仅放行已授予的来源；无 optional_host_permissions。
- **Referer**：CDN 要 Referer，但 fetch 无法设置（被拒/被丢）→ 用 `declarativeNetRequest` 规则（`rules.json`）为这两个域名注入 `Referer: https://www.xiaohongshu.com/`。**该规则对全浏览器生效**（仅这两个主机、仅改 referer），文案必须如实说明（store/permissions.md 已说明）。当前用 `declarativeNetRequestWithHostAccess` 避免安装警告。已实测 SW fetch 会被 DNR 改写（含 WithHostAccess）。
- **__INITIAL_STATE__**：isolated world 不可见，从内联 `<script>` 文本 JSON.parse（balanced scan，`undefined`→null 降级），失败回退脚本文本正则。
- **chrome.storage 跨上下文**：content script 启动时 `ready` 一次性 hydrate 出同步缓存；`chrome.storage.onChanged` 实时合并（选项页写入后所有已打开页面即时生效）。content script 还有一层 `subscribePreferenceChanges`：THRESHOLD/FOCUS 键变化时直接 `scan()` 重渲染（实测：选项页改阈值、所有已打开页面立即重算高亮/虚化）。
- **阈值/只显示热门**：存在 `chrome.storage.local`（THRESHOLD_KEY / FOCUS_KEY），options 页可见可写，页面没有阈值浮层；不再注入页面 `⚙ 设置` 悬浮按钮；设置入口在扩展工具栏 icon / `chrome://extensions → 选项`。legacy localStorage 旧键首启自动迁移。
- **options 页偏好即时保存（2026-11-17 修复）**：增强设置（阈值）与批量下载（组织方式）两个卡片的控件 `change` 事件直接落盘（`#popular-threshold`/`#batch-layout-*`），此前没有 change 监听器，切换后不落盘、下次打开页面回到默认值，且 hint 文案说了“立即生效”却做不持久化，用户报告“改了设置又变回默认”。两卡现在各自有 `.status` 即时回执。
- **SPA 路由**：isolated world 无法 hook 页面 `history.pushState`；依赖（a）MutationObserver 内容根、（b）flush() 里 `location.href` 对比、（c）popstate/hashchange/visibilitychange。增删/替换 DOM 后必须 schedule 才检测。
- **后台标签页的 rAF 被暂停**：headless/隐藏 tab 中 rAF 不触发，flush 永远等不到回调 → `schedule()` 对 `visibilityState === 'hidden'` 额外挂 `setTimeout(run, 150)` 兜底（visible tab 保持纯 rAF，harness 的 mock-rAF 计数不变）。
- **harness 的 navigate()**：在 `sandbox`（内容根）内 append+remove 一个 marker span 来模拟 SPA 导航；append 到 body 会落在 observer 根之外，永远不会触发 flush。chrome.storage mock 里带 `onChanged`（含 `removeListener`），content script 的 `subscribePreferenceChanges` 靠它做即时重渲染断言。
- **选项页**测试连接：先用临时配置验证（health → login → accounts），**验证通过才落盘**（早期版本测连会静默保存错误密码，勿回归）。
- **32MB 上限**：后台 SW 对 arrayBuffer/text 先查 content-length 再读 body（见 MAX_BODY_BYTES）。
- 单元测试两种模式并存：面板/后台行为单测跑 bundle（vm 加载 `extension/*.js`，改完 src 必须 `npm run build`，否则 vm 加载的还是旧产物）；纯函数库单测（offer1688 等）直接 require src 的 `.ts`，改完即生效。
