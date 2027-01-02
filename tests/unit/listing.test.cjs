'use strict';
// Unit tests for the 千帆 auto-listing pure helpers. Loads the built bundle so
// the tested code is exactly what ships (same seam as goods.test.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load() {
  const context = {
    console,
    location: { pathname: '/goods-detail/x', href: 'https://www.xiaohongshu.com/goods-detail/x' },
    __XHS_ENHANCED_TEST_MODE__: true,
    atob: value => Buffer.from(String(value), 'base64').toString('binary'),
    btoa: value => Buffer.from(String(value), 'binary').toString('base64'),
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    URL,
    URLSearchParams
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync('extension/content.js', 'utf8'), context);
  return context.__XHS_ENHANCED_TEST_API__;
}

test('toListingImageUrl rewrites only the format segment and keeps signed query params', () => {
  const api = load();
  const webp = 'https://mall-i1.xhscdn.com/arkgoods/abc?x-s=sign&imageView2/2/w/1080/format/webp/q/80';
  const png = api.toListingImageUrl(webp);
  assert.ok(png.includes('format/png'));
  assert.ok(png.includes('x-s=sign'));
  assert.ok(!/format\/webp/.test(png));
  assert.equal(api.toListingImageUrl('https://x.test/a.jpg'), 'https://x.test/a.jpg?imageView2/2/format/png');
});

test('extractVariantPriceMap collects per-combination prices', () => {
  const api = load();
  const body = JSON.stringify({
    data: {
      skuList: [
        { specs: [{ value: '橙色-南瓜卫裤' }, { value: '73' }], price: '39.9' },
        { specs: [{ value: '橙色-南瓜卫裤' }, { value: '80' }], price: '41.5' }
      ]
    }
  });
  const map = api.extractVariantPriceMap(body);
  assert.equal(map['73|橙色-南瓜卫裤'], '39.9');
  assert.equal(map['80|橙色-南瓜卫裤'], '41.5');
  assert.equal(Object.keys(api.extractVariantPriceMap('not json')).length, 0);
});

test('extractVariantPriceMap reads real template_data combinations and dealPrice', () => {
  const api = load();
  const body = JSON.stringify({ data: { template_data: [
    { contentE1: { variants: [{ value: '橙色-南瓜卫裤' }, { value: '73' }] }, headerV4: { dealPrice: '29.9', priceText: '39.9' } },
    { contentE1: { variants: [{ value: '橙色-南瓜卫裤' }, { value: '80' }] }, headerV4: { dealPrice: '34.9', priceText: '44.9' } }
  ] } });
  const map = api.extractVariantPriceMap(body);
  assert.equal(map['73|橙色-南瓜卫裤'], '39.9');
  assert.equal(map['80|橙色-南瓜卫裤'], '44.9');
});

test('extractVariantPriceMap indexes short spec values without bracket notes', () => {
  const api = load();
  const body = JSON.stringify({ data: { template_data: [
    { contentE1: { variants: [
      { value: '橙色-南瓜卫衣' }, { value: '73【建议60-70cm】' }
    ] }, headerV4: { priceText: '50' } }
  ] } });
  const map = api.extractVariantPriceMap(body);
  assert.equal(map['73【建议60-70cm】|橙色-南瓜卫衣'], '50');
  assert.equal(map['73|橙色-南瓜卫衣'], '50');
});

test('resolveSkuColorName drops the second spec dimension from the selected label', () => {
  const api = load();
  const chips = ['橙色-南瓜卫裤', '花灰色-南瓜卫裤', '深炭灰-南瓜卫裤', '73', '80'];
  assert.equal(api.resolveSkuColorName('橙色-南瓜卫裤 73', chips), '橙色-南瓜卫裤');
  assert.equal(api.resolveSkuColorName('花灰色-南瓜卫裤', chips), '花灰色-南瓜卫裤');
  assert.equal(api.resolveSkuColorName(' 未知规格 90 ', chips), '未知规格 90');
  assert.equal(api.resolveSkuColorName('', chips), '');
});

test('extractProductTitle reads the product title, not document.title', () => {
  const api = load();
  const label = { textContent: '商品名称', parentElement: { querySelector: () => ({ textContent: 'MagicdollCraft·原创·可爱生肖羊挂件' }) } };
  const doc = { querySelectorAll: () => [label] };
  assert.equal(api.extractProductTitle(doc), 'MagicdollCraft·原创·可爱生肖羊挂件');
  assert.equal(api.extractProductTitle({ querySelectorAll: () => [] }), '');
});

test('buildListingTitle cuts brand prefix/suffix at the middle dot and caps at 60', () => {
  const api = load();
  assert.equal(api.buildListingTitle('MagicdollCraft·原创·可爱生肖羊挂件'), '原创·可爱生肖羊挂件');
  assert.equal(
    api.buildListingTitle('白色卷毛小羊公仔圣诞帽围巾玩偶挂件可爱礼物小羊毛绒玩具 · 奶'),
    '白色卷毛小羊公仔圣诞帽围巾玩偶挂件可爱礼物小羊毛绒玩具'
  );
  assert.equal(
    api.buildListingTitle('2027羊年黄金挂件新款卡通吊坠钥匙扣手机挂件 · 一个装（含金有'),
    '2027羊年黄金挂件新款卡通吊坠钥匙扣手机挂件'
  );
  assert.equal(api.buildListingTitle('无中间点的标题'), '无中间点的标题');
  assert.equal(Array.from(api.buildListingTitle('长'.repeat(80))).length, 60);
  assert.equal(api.buildListingTitle(''), '');
});

test('buildFolderName respects the 20-char limit and adds a timestamp only on collision', () => {
  const api = load();
  const now = new Date(2026, 10, 26, 13, 45);
  assert.equal(api.buildFolderName('原创可爱生肖羊挂件', false, now), '原创可爱生肖羊挂件');
  const long = api.buildFolderName('长'.repeat(40), false, now);
  assert.equal(Array.from(long).length, 20);
  const dup = api.buildFolderName('原创可爱生肖羊挂件', true, now);
  assert.equal(dup, '原创可爱生肖羊挂件-11261345');
  assert.ok(Array.from(dup).length <= 20);
});

test('buildYearFolderName and buildMonthFolderName render the YYYY / MM archive names', () => {
  const api = load();
  // 归档结构：根目录 YYYY，年份内 MM（用户 2026-12-30 定的层级）。
  assert.equal(api.buildYearFolderName(new Date(2026, 11, 10)), '2026');
  assert.equal(api.buildMonthFolderName(new Date(2026, 11, 10)), '12');
  assert.equal(api.buildMonthFolderName(new Date(2026, 0, 1)), '01');
  assert.equal(api.buildMonthFolderName(new Date(2027, 8, 30)), '09');
  assert.equal(api.buildYearFolderName(new Date(2027, 0, 1)), '2027');
  // 非法输入退回当前时间，不抛异常
  assert.equal(api.buildMonthFolderName(null).length, 2);
  assert.equal(api.buildYearFolderName(undefined).length, 4);
});

test('buildFolderPath walks YYYY/MM/product and splits legacy YYYY-MM states', () => {
  const api = loadListingBundle();
  assert.ok(typeof api.buildFolderPath === 'function', 'listing seam must expose buildFolderPath');
  const path = (st) => Array.from(api.buildFolderPath('小羊-1230', st));
  // 新结构：年 + 月 → 三层路径
  assert.deepEqual(path({ yearFolderName: '2026', monthFolderName: '12' }), ['2026', '12', '小羊-1230']);
  // 旧状态（单层 YYYY-MM）拆成年/月两层
  assert.deepEqual(path({ monthFolderName: '2026-12' }), ['2026', '12', '小羊-1230']);
  // 更老的没有月份：单层兜底
  assert.deepEqual(path(null), ['小羊-1230']);
  assert.deepEqual(path({}), ['小羊-1230']);
  // 只有月份没有年份（半途状态）：两层兜底
  assert.deepEqual(path({ monthFolderName: '12' }), ['12', '小羊-1230']);
});

test('listingStamp renders YYYYMMDD_HHmm', () => {
  const api = load();
  assert.equal(api.listingStamp(new Date(2026, 10, 26, 9, 5)), '20261126_0905');
});

test('extractDisplayedPrice prefers the deal price over the list price', () => {
  const api = load();
  assert.equal(api.extractDisplayedPrice('¥59.9\n到手价\n¥38.8'), '38.8');
  assert.equal(api.extractDisplayedPrice('¥59.9 已售397'), '59.9');
  assert.equal(api.extractDisplayedPrice(''), '');
});

test('extractSkuPrices tolerates missing fields and reads nested price keys', () => {
  const api = load();
  const body = JSON.stringify({
    data: {
      template_data: [
        { contentE1: { variants: [{ value: '红色' }] }, headerV4: { previewImage: 'u1', price: '38.8' } },
        { contentE1: { variants: [{ value: '白色' }] }, headerV4: { previewImage: 'u2' }, salePrice: 42.5 },
        { contentE1: { variants: [{ value: '礼盒' }] }, headerV4: { previewImage: 'u3' } }
      ]
    }
  });
  assert.equal(JSON.stringify(api.extractSkuPrices(body)), JSON.stringify(['38.8', '42.5', null]));
  assert.equal(JSON.stringify(api.extractSkuPrices('not json')), '[]');
});

test('buildListingPayload normalizes skus and falls back to the displayed price', () => {
  const api = load();
  const payload = api.buildListingPayload({
    title: 'MagicdollCraft·原创·可爱生肖羊挂件',
    goodsId: 'abc',
    pageUrl: 'https://www.xiaohongshu.com/goods-detail/abc',
    images: { main: ['m1', 'm2'], detail: ['d1'] },
    skus: [{ name: '红色', url: 'u1', price: '' }, { name: '白色', url: 'u2', price: '42' }],
    fallbackPrice: '38.8'
  });
  assert.equal(payload.title, '原创·可爱生肖羊挂件');
  assert.deepEqual(payload.images.main, ['m1', 'm2']);
  assert.equal(payload.skus[0].price, '38.8');
  assert.equal(payload.skus[1].price, '42');
  assert.equal(payload.fallbackPrice, '38.8', 'payload keeps the displayed price as a last-resort fallback');
  assert.equal(api.isListingPayload(payload), true);
  assert.equal(api.isListingPayload({ title: 'x' }), false);
});

test('nextStep walks the listing step machine once', () => {
  const api = load();
  assert.equal(api.nextStep('folder'), 'upload');
  assert.equal(api.nextStep('upload'), 'create');
  assert.equal(api.nextStep('submit'), 'done');
  assert.equal(api.nextStep('done'), 'done');
});

test('matchArkSpecType maps the product-page spec name to the ark spec-type enum', () => {
  const api = load();
  const options = ['颜色分类', '参考身高', '包装数量', '套装明细', '款式', '适用年龄', '尺码(spv)', '裤长'];
  // 真机商品页维度名是「规格/尺寸」，千帆枚举里叫「尺码(spv)」。
  assert.equal(api.matchArkSpecType('规格/尺寸', options), '尺码(spv)');
  assert.equal(api.matchArkSpecType('尺码', options), '尺码(spv)');
  assert.equal(api.matchArkSpecType('尺码(spv)', options), '尺码(spv)');
  assert.equal(api.matchArkSpecType('颜色分类', options), '颜色分类');
  assert.equal(api.matchArkSpecType('尺寸', options), '尺码(spv)');
  assert.equal(api.matchArkSpecType('参考身高', options), '参考身高');
  assert.equal(api.matchArkSpecType('裤长', options), '裤长');
  // 无可对应项时不乱猜
  assert.equal(api.matchArkSpecType('适用季节', options), null);
  assert.equal(api.matchArkSpecType('', options), null);
  assert.equal(api.matchArkSpecType('尺码', []), null);
});

test('uploadFileStatus reads each file row and ignores the batch summary', () => {
  const api = load();
  const names = ['D详情图_01.png', 'D详情图_02.png'];
  const texts = [
    '本次共成功上传1个文件，1个文件上传失败',
    'D详情图_01.png 892.88K 获取上传文件[D详情图_01]信息失败',
    'D详情图_02.png 1007.36K 上传成功'
  ];
  assert.equal(api.uploadFileStatus(texts, names[0], names), 'failed');
  assert.equal(api.uploadFileStatus(texts, names[1], names), 'ok');
  assert.equal(api.uploadFileStatus(texts, 'D详情图_03.png', names), null);
});

test('uploadFileStatus prefers the new success row over a stale failure after retry', () => {
  const api = load();
  const names = ['D详情图_01.png'];
  const texts = [
    'D详情图_01.png 892.88K 获取上传文件[D详情图_01]信息失败',
    'D详情图_01.png 892.88K 上传成功'
  ];
  assert.equal(api.uploadFileStatus(texts, names[0], names), 'ok');
});

test('uploadFileStatus ignores container text that mentions several files', () => {
  const api = load();
  const names = ['A_01.png', 'A_02.png'];
  assert.equal(api.uploadFileStatus(['A_01.png 上传成功 A_02.png 上传失败'], names[0], names), null);
  assert.equal(api.uploadFileStatus(['A_02.png 上传失败'], names[1], names), 'failed');
});

// ---------------------------------------------------------------------------
// normalizeForUpload 的 webp/gif → PNG 兜底（src/content/listing.ts 专属逻辑，
// 不在 content.js 里）——加载 listing.js bundle 本身，经 isTestMode() 挂载的
// __XHS_LISTING_TEST_API__ 拿内部函数；与 load()（content.js 的 API）是两个通道。
// ---------------------------------------------------------------------------

function loadListingBundle({ createImageBitmap, OffscreenCanvas } = {}) {
  const context = {
    console,
    __XHS_ENHANCED_TEST_MODE__: true,
    atob: value => Buffer.from(String(value), 'base64').toString('binary'),
    btoa: value => Buffer.from(String(value), 'binary').toString('base64'),
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    URL,
    URLSearchParams,
    Blob,
    createImageBitmap,
    OffscreenCanvas,
    // readyState 'loading'：bundle 底部的 run() 派发挂到 DOMContentLoaded 上，
    // mock 永不触发 —— vm 加载只为拿测试 API，不驱动上架流程。
    document: { readyState: 'loading', addEventListener() {} }
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync('extension/listing.js', 'utf8'), context);
  return context.__XHS_LISTING_TEST_API__;
}

test('normalizeForUpload re-encodes gif to PNG even when below the size limit', async () => {
  // 重编码产物（FakeCanvas.convertToBlob 的返回字节）：真实 PNG 魔数开头。
  const reencoded = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  class FakeCanvas {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() { return { drawImage() {} }; }
    convertToBlob(options) {
      return Promise.resolve(new Blob([reencoded], { type: (options && options.type) || 'image/png' }));
    }
  }
  const api = loadListingBundle({
    createImageBitmap: () => Promise.resolve({ width: 640, height: 480, close() {} }),
    OffscreenCanvas: FakeCanvas
  });
  assert.ok(api && typeof api.normalizeForUpload === 'function', 'listing test seam must expose normalizeForUpload');
  // GIF89a 魔数 + 少量填充（sniffImageMimeFromBytes 只看前 4 字节）。
  const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9]);
  const out = await api.normalizeForUpload(gif, 'image/gif', 'https://cbu01.alicdn.com/img/ibank/a.gif', 'main');
  assert.ok(out, 're-encode must produce an upload entry');
  assert.equal(out.ext, 'png');
  assert.equal(out.type, 'image/png');
  assert.deepEqual(Buffer.from(out.bytes), Buffer.from(reencoded));
});

test('normalizeForUpload keeps the original webp when decode fails', async () => {
  class FakeCanvas {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() { return { drawImage() {} }; }
    convertToBlob() { return Promise.resolve(new Blob([new Uint8Array(4)], { type: 'image/png' })); }
  }
  // 解码失败路径：createImageBitmap 返回 null（createImageBitmapSafe 同款降级）。
  const api = loadListingBundle({
    createImageBitmap: () => Promise.resolve(null),
    OffscreenCanvas: FakeCanvas
  });
  // RIFF....WEBP 魔数（sniff 要求 ≥12 字节，VP8 块在 offset 8）。
  const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 9, 9, 9, 9]);
  const out = await api.normalizeForUpload(webp, 'image/webp', 'https://cbu01.alicdn.com/img/ibank/a.webp', 'sku');
  assert.ok(out, 'fallback must still produce an upload entry');
  assert.equal(out.ext, 'webp');
  assert.equal(out.type, 'image/webp');
  assert.equal(out.bytes, webp, 'original bytes must pass through untouched');
});

test('normalizeForUpload re-checks the section limit after re-encoding (oversize PNG gets compressed)', async () => {
  // C-2 审查 S1：webp→无损 PNG 常膨胀数倍；一张低于上限的 webp 重编码出
  // 超限 PNG 时必须再走压缩管线，否则上传被拒且 3 轮重试同样超限 → 流程中止。
  const LIMIT = 3 * 1024 * 1024;
  const bigPng = new Uint8Array(LIMIT + 64);
  bigPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); // PNG 魔数（压缩走无损优先分支）
  const small = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  let convertCalls = 0;
  class FakeCanvas {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() { return { drawImage() {}, fillRect() {}, imageSmoothingEnabled: true }; }
    convertToBlob(options) {
      convertCalls += 1;
      // 第 1 次 = reencodeAsPng（超限大 PNG）；之后 = 压缩管线（小图）。
      const payload = convertCalls === 1 ? bigPng : small;
      return Promise.resolve(new Blob([payload], { type: (options && options.type) || 'image/png' }));
    }
  }
  const api = loadListingBundle({
    createImageBitmap: () => Promise.resolve({ width: 640, height: 480, close() {} }),
    OffscreenCanvas: FakeCanvas
  });
  const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 9, 9, 9, 9]);
  const out = await api.normalizeForUpload(webp, 'image/webp', 'https://cbu01.alicdn.com/img/ibank/a.webp', 'main');
  assert.ok(out, 'must produce an upload entry');
  assert.ok(out.bytes.length <= LIMIT, 'result respects the main-section limit', `len=${out.bytes.length}`);
  assert.deepEqual(Buffer.from(out.bytes), Buffer.from(small), 'final bytes come from the compression pass, not the oversized first encode');
  assert.ok(convertCalls >= 2, 'the re-encoded product must go through the compression pipeline');
});
