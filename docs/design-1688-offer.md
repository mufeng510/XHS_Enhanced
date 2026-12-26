# 1688 铺货资料下载 + 一键上架 — 设计文档

> 状态：**已实现**（B1 `c94c5a2` / B2 `86e4d5c` / harness `3411e5e`），真机验证待阶段 D。
> 日期：2026-12-27。移植母本：同作者 1688-helper（MIT）的 downloadImages 模块。

## 1. 目标

在 `detail.1688.com/offer/<id>.html` 商品页注入悬浮面板（`#xhs-enhanced-offer-panel`），提供：

- **下载铺货资料**：主图 + 详情图 + SKU 规格图打包为单个 zip（stored，>200MiB 分卷）。
- **一键上架到千帆**：采集商品数据 → 写 `xhs-enhanced:listing-*` 三键 → 当前标签页跳千帆，由既有 listing.js 驱动上架到草稿。

## 2. 用户拍板的决策（2026-12-26/27）

| 议题 | 决定 |
|------|------|
| 售价 | 基价 × **1.5**，四舍五入到分（`LISTING_MARKUP_FACTOR`）；基价 = skuInfoMap 的 `discountPrice ?? price`，fallback = 最小基价 ×1.5，无数据给 `''` 绝不伪造 |
| zip 名 | `1688_<商品标题>-<时间戳>.zip`（时间戳 = listingStamp YYYYMMDD_HHmm） |
| 条目名 | `主图01.JPG` / `详情图01.PNG` / `SKU图01.JPG`（1688-helper 原语义；**不写** 00_商品信息.txt） |
| 压缩 | 主图/SKU >3MiB 压缩（goods-image 管线），详情图永不压缩 |
| 千帆规则 | 全部沿用 XHS 上架：共用详情图第一张、YYYY-MM 月度文件夹、TEST_UNIQUE_FOLDER 时间戳、只存草稿、库存 9999、运费「全国严谨基础包邮」 |
| 技术栈 | 新代码 TypeScript（本项目已全量迁移） |

## 3. 页面数据事实（1688-helper 真机核实，B1 按此实现）

- 整包商品 JSON 内联在 `<script>` 文本里：`window.context = {…}` 或 `window.context=(function(b,d){return d})(window.contextPath,{…})`（IIFE 实参）。**页面 CSP 会让内联脚本有时不执行 → 绝不读 window 对象，只扫脚本文本**（同本项目 `__INITIAL_STATE__` 的解析思路）。
- 主图：`result.data.Root.fields.dataJson.images[].fullPathImageURI`（同对象 size220x220/searchImageURI 等是预览图禁用）；**三源并集**：dataJson.images + offerDetail.mainImageList + offerDetail.imageList（1688-helper 原语义，真机 E2E 验证轮播图分散多源）。
- SKU 规格：`dataJson.skuModel.skuProps[].value[]`（`prop` 维度名 + `value[].name/imageUrl`）；真机变体另有 `result.data.skuModel` 路径。
- SKU 价格：`skuModel.skuInfoMap`（键 = specAttrs：单维 = 值名，多维按已知值名最长匹配切分、退化逗号切分；条目 `price/discountPrice: string|number`）。
- 详情图：`result.data.description.fields.detailUrl` → fetch 得 `var offer_details={"content":"<img data-src=…>"}`（懒加载属性优先，1x1 占位过滤）。锚点定位 `offer_details` 标记**之后**的 `=`（前置赋值会错切对象）。
- 标题：`document.title`（形如「商品名 - 阿里巴巴」），payload/zip 名剥 ` - 阿里巴巴` 尾缀 + 60 字截断；**不做** XHS 的 `·` 品牌截断（小红书专属规则）。
- alicdn 图片无需 Referer 伪造（DNR 规则保持恰好 2 条，只服务 xhscdn/xiaohongshu）。

## 4. 架构

```
detail.1688.com/offer/*（manifest 第 3 个 content_scripts 入口，独立 bundle offer1688.js）
   │  collectInlineScripts() → extractOfferData（lib/offer1688.ts 纯函数）
   │  详情：fetchText(detailUrl) 经后台（1688 域走 originPattern 门）
   ▼
面板（下载 / 一键上架）
   ├─ 下载：buildOfferItems → fetchBytes(并发3) → >3MiB 压缩 → buildZip/splitZipEntries → anchor 直下
   └─ 上架：buildOfferListingPayload(×1.5) → 三键写 storage → location.assign(ark pictureSpace)
                                                    │
                                                    ▼
                              ark 页 listing.js（与 XHS 上架完全同链路，无感知来源）
```

- 后台静态门：`*.alicdn.com` GET/HEAD 放行（isStaticCdn 正则，同 xhscdn 家族写法）；`*.1688.com` 经 host_permissions 的 originPattern 路径覆盖（详情脚本 desc.1688.com 等非图片请求）。
- 千帆端 payload 与 `buildListingPayload` 同形（过 `isListingPayload`）：skus 只含**能高清化出可用 url** 的值（千帆规格图按下标对齐，空 url 会错位）；specs 保留全部维度值（纯文字规格勾选）。
- listing.ts `normalizeForUpload`：webp/gif **无条件**重编码 PNG（alicdn URL 无 format 参数可改，ark 只收 jpg/png）；解码失败保留原样（宁可被拒收不静默丢图）。

## 5. 测试结构（复用既有纪律：对构建产物断言）

- 单测 `tests/unit/offer1688.test.cjs`：29 例（1688-helper 移植向量 + 加价/价格表/payload/zip 名/解析容错）。
- `tests/unit/listing.test.cjs`：+2 例（gif 重编码 / webp 解码失败透传），经 `__XHS_LISTING_TEST_API__`（isTestMode 守卫）。
- harness `offerPanel()`：29 条断言（面板出现/计数/折叠/下载 zip 名/三键 payload+1.5 价/navigate 钩子/路由移除/清理），总断言 213 → 242。
- 测试 seam：`__XHS_OFFER_TEST_API__`（setTestRoute/rescan/navigate 记录不真跳），仿 content.js 的 TEST_MODE 模式。

## 6. 已知边界

- extractOfferData 的 title/offerId 探测路径无真机样本佐证（取不到给空，调用方 DOM/URL 兜底，不影响正确性）。
- 多维 specAttrs 切分策略（值名最长匹配 + 逗号退化）未在真实多维商品页验证，阶段 D 真机确认。
- 分区识别不适用（1688 数据来自 JSON 而非 DOM 扫描）。
- 上架仍受千帆「材质」必填拦截（与 XHS 同，人工处理，用户确认保持）。

## 7. 阶段 D 待办（真机验证 → 发版 v2.11.0）

1. 真实商品页：面板出现、计数、下载 zip（主图/详情图/SKU 计数、>3MiB 压缩生效、zip 名格式）。
2. 一键上架：三键写入 → 千帆续跑 → 月度文件夹 → 图片上传（webp 重编码生效）→ 保存草稿（材质必填仍人工）。
3. store/permissions.md 重写（新增 1688/alicdn host 权限说明；修正既有 scripting/debugger 描述缺失）。
4. manifest/package 版本 2.11.0，商店描述加 1688 能力，Edge 走 release workflow。
