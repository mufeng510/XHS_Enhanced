// 兼容 shim：tests/unit/background.test.cjs 直接 require('src/lib/remote.js')
// （测试文件不可改动）。真相在 remote.ts；Node require(esm) 加载本文件后经
// re-export 链到 remote.ts（Node 24 原生剥离 TS 类型注解）。构建与类型检查
// 都不经过本文件——esbuild/tsc 对 './remote' 的解析优先命中 remote.ts。
export * from './remote.ts';
