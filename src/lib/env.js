// 兼容 shim：remote.ts 保留 `from './env.js'` 后缀（Node 的 require(esm)
// 链路——tests/unit/background.test.cjs → remote.js → remote.ts——需要
// 显式 .js 扩展名才能解析到本文件），本文件 re-export env.ts 的真实导出。
// esbuild 打包与 tsc 检查均直接解析到 env.ts，不经过本文件。
export * from './env.ts';
