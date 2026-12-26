# 权限说明（Chrome Web Store / Edge Add-ons 审核用）

逐项说明扩展申请的每个权限及原因。扩展**不使用** `<all_urls>`、`tabs`、`webRequest`、`cookies`、`downloads`、`offscreen`、`nativeMessaging`，也不加载任何远程代码（全部逻辑打包在扩展内）。

## permissions

### `storage`
保存扩展自身的本地偏好：笔记“热门阈值”、“只显示热门”开关、批量下载的范围（封面/内图/全部）与组织方式（按笔记文件夹/平铺单层）。全部写入 `chrome.storage.local`，仅存于用户本机，不与 Google/Microsoft 账号同步，网页脚本无法读取；与油猴版本一致的旧版 localStorage 键会自动迁移到扩展本地存储；批量勾选列表只保存在浏览器会话级 `chrome.storage.session` 中，关闭浏览器即清空；**不含任何账号或凭据**。

### `declarativeNetRequestWithHostAccess`
为发往小红书图片 CDN（`*.xhscdn.com`、`ci.xiaohongshu.com`）的请求设置 `Referer: https://www.xiaohongshu.com/`。小红书 CDN 会对无 Referer 的请求拒绝出图；扩展后台服务无法可靠地通过 fetch 设置 Referer，因此使用声明式规则。
**如实说明规则的作用范围**：`declarativeNetRequest` 规则在整个浏览器内生效，不仅限于本扩展发起的请求——用户在任意页面（含其它扩展）访问 `*.xhscdn.com` / `ci.xiaohongshu.com` 时，Referer 也会被改写为 `https://www.xiaohongshu.com/`（仅替换这两个主机下的 Referer，不拦截、不修改也不重定向请求内容，不影响其它任何网站）。只选择不暴露任何信息的固定 origin 值，因为 CDN 只校验 Referer 域。规则恰为 2 条，可在扩展包内 `rules.json` 核对。

### `scripting`
仅用于「千帆自动上架」功能（用户在小红书商品页主动点“一键上架到千帆”后，扩展在**用户自己打开的** `ark.xiaohongshu.com` 页面上执行 `chrome.scripting.executeScript`）：
1. 在页面主世界（`world: 'MAIN'`）注入一段读取自身上传组件所需的小脚本，把扩展已下载的图片文件对象写入图片空间/发布表单的上传输入框——千帆页面的 CSP 禁止注入 `<script>` 标签，而扩展隔离环境创建的 File 对象赋给页面 input 会静默失败，必须由页面世界自己创建；
2. 安装商品页 SKU 价格钩子（包裹 fetch/XHR 只读取规格/价格响应）。
不读取页面表单之外的任何数据，不注入任何第三方网站。

### `debugger`
仅用于「千帆自动上架」在 `ark.xiaohongshu.com` 表单里的**可信点击**：千帆的虚拟树节点（图片空间文件夹、选图抽屉、自定义下拉）只响应浏览器派发的真实鼠标事件，合成 `.click()` 无效。扩展按“批量坐标一次 attach → `Input.dispatchMouseEvent` → 立即 detach”的方式产生点击，失败时退回普通点击。**不采集任何调试信息、不读取页面内容**，attach 只发生在用户主动触发上架流程期间的千帆标签页上，流程结束立即断开。若用户从不使用“一键上架”功能，该权限不会被使用。

## host_permissions（静态）

### `https://xhscdn.com/*` 与 `https://*.xhscdn.com/*`
读取无水印笔记封面的图像字节（sns-webpic-qc / sns-img-qc / sns-img-hw / sns-avatar-qc 等 CDN 主机），以及商品详情页高清商品图（fe-img-qc / mall-i1 等）。页面内 `fetch` 会被 CDN 的跨域与防盗链策略拦截，必须由扩展后台服务读取后再交给页面（用于复制到剪贴板、下载到本地、打包进 zip）。后台仅对这些主机、且仅针对 GET/HEAD 放行；其余一律拒绝。

### `https://*.xiaohongshu.com/*`
封面**原图对象**存储在 `ci.xiaohongshu.com`（与 CDN 不同域），无水印原图必须从这里读取；商品详情页图片还可能落在 `img.xiaohongshu.com`、`qimg.xiaohongshu.com`（小红书自有图片 CDN，与本 host 权限同一来源）。后台静态放行仅限 `ci.xiaohongshu.com`、`img.xiaohongshu.com`、`qimg.xiaohongshu.com` 这三个主机且仅 GET/HEAD。批量下载笔记内图时，所需的内图来自笔记的服务端渲染详情页（`/explore/<id>`）：后台服务**带浏览器 cookie** 读取该 HTML 中的内联 `__INITIAL_STATE__`（直拉失败时降级为后台隐藏标签页复核）；同一笔记不引用其它账号数据。千帆后台 `ark.xiaohongshu.com` 也在本域下，是“一键上架到千帆”功能的目标站点。扩展不读取小红书任何账号数据、Cookie 内容或请求正文，也不发起 POST/PUT 等变更请求。

### `https://*.1688.com/*`
仅在用户打开 `detail.1688.com/offer/<id>.html`（1688 商品页）并使用“下载铺货资料 / 一键上架”时：由后台服务读取该商品详情图脚本文本（通常在 `desc.1688.com`）供解析图片清单。商品主数据（标题/主图/SKU/价格）全部来自页面上已有的内联 `<script>` 文本，不发起额外请求、不读取账号数据、不带 Cookie 发起变更请求；后台放行仅 GET。

### `https://*.alicdn.com/*`
读取 1688 商品图片字节（`cbu01.alicdn.com` 等 1688 图片 CDN），供“下载铺货资料”打包 zip 与“一键上架到千帆”上传图片。该 CDN 不校验 Referer，扩展未对它设置任何改写规则；后台仅对 `*.alicdn.com` 放行 GET/HEAD，其余一律拒绝。图片字节只在本机内存中处理（压缩/打包），不发送到任何第三方。

## content_scripts

### `https://www.xiaohongshu.com/search_result*` / `user/profile/*` / `explore*` / `discovery/item/*` / `goods-detail/*`
只在小红书网页版生效：高亮热门笔记、插入复制/下载按钮、跳转控件、批量勾选复选框、底部批量下载栏；在商品详情页注入“商品高清图下载”悬浮面板。不在任何其他站点注入。批量下载不申请任何新增权限（不使用 `downloads`）：zip 在用户本机生成（stored 条目 + CRC32，纯 JS 实现，无压缩），通过浏览器的单次下载手势保存到本地。

### `https://ark.xiaohongshu.com/*`
仅当用户主动使用“一键上架到千帆”后，驱动用户自己打开的千帆商品发布页表单（建文件夹、上传图片、填规格/价格/运费、保存草稿）。见上文 `scripting`/`debugger` 说明。

### `https://detail.1688.com/offer*`
只注入 1688 商品详情页：右侧悬浮面板（“下载铺货资料”与“一键上架到千帆”）。数据全部来自页面已加载的内联脚本文本与图片 URL，不读取用户的 1688 账号数据；面板只在该路径出现，1688 其它页面（首页/搜索/店铺页）不注入任何内容。

## 不申请的权限

不使用 `cookies`、`tabs`、`webRequest`、`downloads`、`offscreen`、`nativeMessaging`、`<all_urls>`，不申请运行时授予的 optional host permissions，也不使用后台远程代码加载。所有网络请求（读图、读详情脚本）都由扩展后台服务发起且仅限 GET/HEAD，URL 由用户正在浏览的商品/笔记页面决定。
