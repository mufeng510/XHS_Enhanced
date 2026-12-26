// Shared environment accessors. Kept in one module so every other module reads
// the globals the same way (the vm-based unit tests substitute these).

declare global {
  // 测试通道全局：harness / 测试模式下的 content script 写入。
  // 仅类型声明，无任何运行时影响（esbuild 全部擦除）。
  var __XHS_ENHANCED_TEST_MODE__: boolean | undefined;
  var __XHS_ENHANCED_TEST_API__: unknown;
  // offer 面板（offer1688.js 独立 bundle）的测试 seam 全局，同上仅类型声明。
  var __XHS_OFFER_TEST_API__: unknown;
  // 测试模式下 navigate 钩子记录的跳转目标（不真导航 harness 页面），断言用。
  var __XHSE_LAST_NAVIGATION__: string | undefined;
  // background 的 SKU 钩子经 scripting.executeScript({world:'MAIN'}) 注入页面后，
  // 写在页面 window 上的安装标记。同样仅类型声明，无运行时影响。
  var __xhsSkuHookInstalled: boolean | undefined;
}

// getRoot() 的返回类型：内容脚本宿主就是 globalThis（页面 window 与单测的
// vm 上下文都是）。直接别名 typeof globalThis，document / location /
// MutationObserver / getComputedStyle / localStorage 等 DOM 全局与上面声明
// 的测试全局都自然可用；代码里的防御性运行时检查（try/catch、typeof 探测）
// 原样保留，类型描述不影响它们。
export type ContentRoot = typeof globalThis;

export function getRoot(): ContentRoot {
  return globalThis;
}

export function isTestMode(): boolean {
  return globalThis.__XHS_ENHANCED_TEST_MODE__ === true;
}

export function getChrome(): typeof chrome | null {
  try {
    const candidate = globalThis.chrome;
    if (candidate && typeof candidate === 'object') return candidate;
  } catch (_) {}
  return null;
}

export function getLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage || null;
  } catch (_) {
    return null;
  }
}
