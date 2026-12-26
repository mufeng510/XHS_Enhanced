'use strict';
// Unit tests for src/lib/offer1688.ts（1688 铺货资料 + 千帆上架 payload 纯逻辑）。
// 直接 require 源码 .ts（Node 24 原生类型剥离 + require(esm)，同 background.test.cjs）。
// 移植向量母本：1688-helper tests/download-images.test.ts（14 例，原语义不变）；
// extractOfferData 的 fixture 按 1688-helper docs/1688_PAGES.md §4 真机结构构造。
const test = require('node:test');
const assert = require('node:assert/strict');

const offer = require('../../src/lib/offer1688.ts');
const { isListingPayload } = require('../../src/lib/listing.ts');

const CDN = '//cbu01.alicdn.com/img/ibank/';

// --- 移植：toHighResUrl ------------------------------------------------------

test('toHighResUrl 去掉 alicdn 预览尺寸后缀，保留原图', () => {
  const base = 'https://cbu01.alicdn.com/img/ibank/O1CN01WTOw1P1hxbbxwaiHF_!!2218798724344-0-cib';
  assert.equal(offer.toHighResUrl(`${base}.220x220.jpg`), `${base}.jpg`);
  assert.equal(offer.toHighResUrl(`${base}.310x310.jpg`), `${base}.jpg`);
  assert.equal(offer.toHighResUrl(`${base}.search.jpg`), `${base}.jpg`);
  assert.equal(offer.toHighResUrl(`${base}.summ.jpg`), `${base}.jpg`);
  assert.equal(offer.toHighResUrl(`${base}_60x60q90.jpg`), `${base}.jpg`);
  assert.equal(offer.toHighResUrl(`${base}.jpg`), `${base}.jpg`);
});

test('toHighResUrl 协议相对 / 相对路径 / http 都规范为 https 原图', () => {
  assert.equal(offer.toHighResUrl('//cbu01.alicdn.com/img/ibank/a.jpg'),
    'https://cbu01.alicdn.com/img/ibank/a.jpg');
  assert.equal(offer.toHighResUrl('img/ibank/a.jpg'),
    'https://cbu01.alicdn.com/img/ibank/a.jpg');
  assert.equal(offer.toHighResUrl('http://cbu01.alicdn.com/img/ibank/a.jpg'),
    'https://cbu01.alicdn.com/img/ibank/a.jpg');
});

test('toHighResUrl 解码 &amp; 并剔除非法 URL', () => {
  assert.equal(offer.toHighResUrl('https://img.alicdn.com/a.jpg?x=1&amp;y=2'),
    'https://img.alicdn.com/a.jpg?x=1&y=2');
  assert.equal(offer.toHighResUrl('https://evil.example.com/a.jpg'), null);
  assert.ok(offer.toHighResUrl('https://cbu01.alicdn.com/a.webp?x=1').includes('a.webp?x=1'));
  assert.equal(offer.toHighResUrl('https://cbu01.alicdn.com/page.html'), null);
  assert.equal(offer.toHighResUrl('   '), null);
});

test('toHighResUrl 不改写合法原图名（宽的 small/thumb token 保留）', () => {
  assert.equal(offer.toHighResUrl('https://cbu01.alicdn.com/img/product-small.jpg'),
    'https://cbu01.alicdn.com/img/product-small.jpg');
  assert.equal(offer.toHighResUrl('https://cbu01.alicdn.com/img/a-800x800.jpg'),
    'https://cbu01.alicdn.com/img/a-800x800.jpg');
});

// --- 移植：parseDetailImages -------------------------------------------------

test('parseDetailImages 从 var offer_details JSON 的 content 提取高清详情图', () => {
  const text = 'var offer_details={"content":"<div><img src=\\"https://cbu01.alicdn.com/img/ibank/A.jpg\\" /><img class=\\"x\\" src=\\"https://cbu01.alicdn.com/img/ibank/B.220x220.jpg\\"></div>"};';
  assert.deepEqual(offer.parseDetailImages(text), [
    'https://cbu01.alicdn.com/img/ibank/A.jpg',
    'https://cbu01.alicdn.com/img/ibank/B.jpg',
  ]);
});

test('parseDetailImages 优先懒加载属性并过滤 1x1 占位图', () => {
  const html = '<img src="https://cbu01.alicdn.com/img/ibank/1x1.gif" data-src="https://cbu01.alicdn.com/img/ibank/real.jpg" />'
    + '<img data-lazy-src="https://cbu01.alicdn.com/img/ibank/lazy.jpg" />';
  assert.deepEqual(offer.parseDetailImages(html), [
    'https://cbu01.alicdn.com/img/ibank/real.jpg',
    'https://cbu01.alicdn.com/img/ibank/lazy.jpg',
  ]);
});

test('parseDetailImages 字符串含 } 不提前截断；非法 JSON 退回原文扫描；空文本', () => {
  const text = 'var offer_details={"content":"<img src=\\"https://cbu01.alicdn.com/img/ibank/C.jpg\\"> { oops }"};';
  assert.ok(offer.parseDetailImages(text).includes('https://cbu01.alicdn.com/img/ibank/C.jpg'));
  // JS 字面量（未加引号的 key）JSON.parse 失败 → 退回整段文本扫 <img>，不伪造
  const broken = 'var offer_details={oops:<img src="https://cbu01.alicdn.com/img/ibank/E.jpg">}';
  assert.deepEqual(offer.parseDetailImages(broken), ['https://cbu01.alicdn.com/img/ibank/E.jpg']);
  assert.deepEqual(offer.parseDetailImages('<img src="https://cbu01.alicdn.com/img/ibank/D.jpg">'),
    ['https://cbu01.alicdn.com/img/ibank/D.jpg']);
  assert.deepEqual(offer.parseDetailImages(''), []);
});

test('parseDetailImages 前置赋值不干扰：锚定 offer_details 之后的对象切分', () => {
  // 真实脚本前面可能有别的赋值；旧实现取全文第一个 '=' 会错切 window.x 的对象，
  // JSON 无 content 退回原文扫描，而原文 img 是 JSON 转义引号（src=\"…\"）提不到图
  const text = 'window.x={"a":"b"};var offer_details={"content":"<img data-src=\\"//cbu01.alicdn.com/img/ibank/F1.jpg\\"><img src=\\"//cbu01.alicdn.com/img/ibank/F2.jpg\\">"};';
  assert.deepEqual(offer.parseDetailImages(text), [
    'https://cbu01.alicdn.com/img/ibank/F1.jpg',
    'https://cbu01.alicdn.com/img/ibank/F2.jpg',
  ]);
});

// --- 移植：buildOfferItems / 压缩判定 / 小工具 -------------------------------

test('buildOfferItems 三类命名 类名+序号+大写扩展名，保序去重', () => {
  const items = offer.buildOfferItems({
    main: [
      '//cbu01.alicdn.com/img/ibank/m1.220x220.jpg',
      'https://cbu01.alicdn.com/img/ibank/m1.jpg',
      'https://cbu01.alicdn.com/img/ibank/m2.png',
    ],
    sku: ['img/ibank/s1.jpg', 'https://cbu01.alicdn.com/img/ibank/s1.jpg'],
    detailText: 'var offer_details={"content":"<img src=\\"https://cbu01.alicdn.com/img/ibank/d1.jpg\\">"};',
  });
  assert.deepEqual(items.map(i => i.name), [
    '主图01.JPG',
    '主图02.PNG',
    '详情图01.JPG',
    'SKU图01.JPG',
  ]);
  assert.deepEqual(items.map(i => i.index), [1, 2, 1, 1]);
  assert.deepEqual(items.map(i => i.category), ['main', 'main', 'detail', 'sku']);
  assert.ok(items.every(i => i.url.startsWith('https://')));
});

test('buildOfferItems 空输入返回空清单', () => {
  assert.deepEqual(offer.buildOfferItems({}), []);
  assert.deepEqual(offer.buildOfferItems(null), []);
});

test('needsCompression 主图/SKU 严格 >3MiB 才压缩，详情图永不压缩', () => {
  assert.equal(offer.needsCompression(offer.MAX_IMAGE_BYTES, 'main'), false);
  assert.equal(offer.needsCompression(offer.MAX_IMAGE_BYTES + 1, 'main'), true);
  assert.equal(offer.needsCompression(offer.MAX_IMAGE_BYTES + 1, 'sku'), true);
  assert.equal(offer.needsCompression(offer.MAX_IMAGE_BYTES * 5, 'detail'), false);
});

test('dedupeUrls 保序去重与 extOf 扩展名提取', () => {
  assert.deepEqual(offer.dedupeUrls(['a', 'b', 'a', 'c']), ['a', 'b', 'c']);
  assert.equal(offer.extOf('https://cbu01.alicdn.com/a.jpeg'), '.JPG');
  assert.equal(offer.extOf('https://cbu01.alicdn.com/a.webp?x=1'), '.WEBP');
  assert.equal(offer.extOf('https://cbu01.alicdn.com/a'), '.JPG');
});

test('safeSegment 路径段清洗', () => {
  assert.equal(offer.safeSegment('../bad\\name', 'fallback'), '..badname');
  assert.equal(offer.safeSegment('   ', 'fallback'), 'fallback');
});

test('countDroppedUrls 统计被丢弃的非法图片 URL', () => {
  assert.equal(offer.countDroppedUrls({
    main: ['https://cbu01.alicdn.com/a.jpg', 'https://evil.example.com/a.jpg', '  '],
    sku: ['https://img.alicdn.com/b.png'],
  }), 1);
});

// --- 新增：extractOfferData（1688_PAGES.md §4 真机结构 fixture）-------------

// 主样本：window.context 赋值包裹 + dataJson.images/skuModel + description.detailUrl
function mainContextScript() {
  const context = {
    result: {
      data: {
        Root: { fields: { dataJson: {
          images: [
            { fullPathImageURI: CDN + 'm1.jpg', size220x220ImageURI: CDN + 'm1.220x220.jpg', searchImageURI: CDN + 'm1.search.jpg' },
            { fullPathImageURI: CDN + 'm2.png' },
          ],
          skuModel: {
            skuProps: [{ fid: 404, prop: '颜色', value: [
              { name: '红色', imageUrl: CDN + 'red.jpg' },
              { name: '白色', imageUrl: CDN + 'white.220x220.jpg' },
            ] }],
            skuInfoMap: {
              红色: { specId: 's1', skuId: 1001, specAttrs: '红色', price: '3.5', discountPrice: '2.98', canBookCount: 99165, isPromotionSku: true },
              白色: { specId: 's2', skuId: 1002, specAttrs: '白色', price: 3.6, canBookCount: 30 },
            },
          },
        } } },
        description: { fields: { detailUrl: 'https://desc.1688.com/offer/1099316833368.js' } },
      },
      global: { globalData: { model: { offerDetail: { title: '强磁塑胶引磁片磁吸贴片' } } } },
    },
  };
  return `window.context = ${JSON.stringify(context)};`;
}

test('extractOfferData 解析 window.context 赋值脚本（主图/SKU/价格/详情接口）', () => {
  const out = offer.extractOfferData([mainContextScript()]);
  assert.equal(out.title, '强磁塑胶引磁片磁吸贴片');
  assert.deepEqual(out.main, [CDN + 'm1.jpg', CDN + 'm2.png']);
  assert.equal(out.skuProps.length, 1);
  assert.equal(out.skuProps[0].prop, '颜色');
  assert.deepEqual(out.skuProps[0].value, [
    { name: '红色', imageUrl: CDN + 'red.jpg' },
    { name: '白色', imageUrl: CDN + 'white.220x220.jpg' },
  ]);
  assert.deepEqual(out.skuInfoMap, {
    红色: { price: '3.5', discountPrice: '2.98', canBookCount: 99165 },
    白色: { price: 3.6, canBookCount: 30 },
  });
  assert.equal(out.detailUrl, 'https://desc.1688.com/offer/1099316833368.js');
  assert.equal(out.droppedCount, 0);
  assert.equal(out.offerId, undefined); // 内联 JSON 探不到就留空，绝不伪造
});

test('extractOfferData 解析 IIFE 实参包裹的真机脚本（skuModel 变体路径）', () => {
  // 1688-helper tests/sku-model.test.ts 的真机样本形状：
  // window.context=(function(b,d){return d})(window.contextPath,{…})
  const script = 'window.contextPath="/default";window.context=(function(b,d){return d})(window.contextPath,{"result":{"data":{"skuModel":{"skuProps":[{"fid":404,"prop":"颜色","value":[{"name":"黑色"},{"name":"白色"}]}],"skuInfoMap":{"黑色":{"specId":"s1","skuId":1001,"specAttrs":"黑色","price":"3.60","canBookCount":100,"isPromotionSku":false},"白色":{"specId":"s2","skuId":1002,"specAttrs":"白色","price":"3.60","canBookCount":0}}}}}});';
  const out = offer.extractOfferData([script]);
  assert.equal(out.skuProps.length, 1);
  assert.equal(out.skuProps[0].prop, '颜色');
  assert.deepEqual(out.skuProps[0].value.map(v => v.name), ['黑色', '白色']);
  assert.equal(out.skuProps[0].value[0].imageUrl, '');
  assert.equal(out.skuInfoMap['黑色'].price, '3.60');
  assert.equal(out.skuInfoMap['黑色'].canBookCount, 100);
  assert.deepEqual(out.main, []);
  assert.equal(out.detailUrl, undefined);
  assert.equal(out.title, '');
});

test('extractOfferData 乱序/非法 JSON/非字符串脚本不抛错，缺什么给空', () => {
  const out = offer.extractOfferData([
    '',
    'var broken = {oops',
    'window.context = {"skuModel":"not-an-object"};',
    'no markers here',
    null,
    42,
  ]);
  assert.equal(out.title, '');
  assert.deepEqual(out.main, []);
  assert.deepEqual(out.skuProps, []);
  assert.deepEqual(out.skuInfoMap, {});
  assert.equal(out.droppedCount, 0);
  assert.equal(out.offerId, undefined);
  assert.equal(out.detailUrl, undefined);
  // null / undefined 输入同样安全
  assert.deepEqual(offer.extractOfferData(null).main, []);
  assert.equal(offer.extractOfferData(undefined).title, '');
});

test('extractOfferData 数据分布在多段脚本时按字段合并（首见优先）', () => {
  const imagesOnly = `window.context = ${JSON.stringify({
    result: { data: {
      Root: { fields: { dataJson: { images: [{ fullPathImageURI: CDN + 'a.jpg' }] } } },
      description: { fields: { detailUrl: 'https://desc.1688.com/x.js' } },
    } },
  })};`;
  const skuOnly = `window.skuData = ${JSON.stringify({
    skuModel: {
      skuProps: [{ prop: '颜色', value: [{ name: '红色', imageUrl: CDN + 'red.jpg' }] }],
      skuInfoMap: { 红色: { price: '2' } },
    },
  })};`;
  const out = offer.extractOfferData(['unrelated noise', imagesOnly, skuOnly]);
  assert.deepEqual(out.main, [CDN + 'a.jpg']);
  assert.equal(out.detailUrl, 'https://desc.1688.com/x.js');
  assert.equal(out.skuProps.length, 1);
  assert.equal(out.skuProps[0].value[0].name, '红色');
  assert.equal(out.skuInfoMap['红色'].price, '2');
  assert.equal(out.title, '');
});

test('extractOfferData 主图三源拼接：images + mainImageList + imageList 全收（相对路径保留原样）', () => {
  // 1688-helper 注入端原语义 = 三源拼接去重（真机 E2E 验证），主源有图不能忽略其余源
  const script = `window.context = ${JSON.stringify({
    result: {
      data: { Root: { fields: { dataJson: { images: [{ fullPathImageURI: CDN + 'a.jpg' }] } } } },
      global: { globalData: { model: { offerDetail: {
        mainImageList: [{ imageURI: 'img/ibank/f1.jpg' }],
        imageList: [{ fullPathImageURI: CDN + 'f2.jpg' }],
      } } } },
    },
  })};`;
  const out = offer.extractOfferData([script]);
  assert.deepEqual(out.main, [CDN + 'a.jpg', 'img/ibank/f1.jpg', CDN + 'f2.jpg']);
});

test('extractOfferData 统计非 alicdn 主图/SKU 图为 droppedCount', () => {
  const script = `window.context = ${JSON.stringify({
    result: { data: { Root: { fields: { dataJson: {
      images: [
        { fullPathImageURI: 'https://evil.example.com/bad.jpg' },
        { fullPathImageURI: CDN + 'ok.jpg' },
      ],
      skuModel: {
        skuProps: [{ prop: '颜色', value: [{ name: '红', imageUrl: 'https://evil.example.com/s.jpg' }] }],
      },
    } } } } },
  })};`;
  const out = offer.extractOfferData([script]);
  assert.equal(out.droppedCount, 2);
});

// --- 新增：applyMarkup / buildOfferPriceMap ----------------------------------

test('applyMarkup 基价×1.5 四舍五入到分；解析不了返回空串', () => {
  assert.equal(offer.LISTING_MARKUP_FACTOR, 1.5);
  assert.equal(offer.applyMarkup('3.5'), '5.25');
  assert.equal(offer.applyMarkup(2.98), '4.47');
  assert.equal(offer.applyMarkup('¥2.98'), '4.47');
  assert.equal(offer.applyMarkup('¥9'), '13.5');
  assert.equal(offer.applyMarkup(''), '');
  assert.equal(offer.applyMarkup('面议'), '');
  assert.equal(offer.applyMarkup(0), '');
  assert.equal(offer.applyMarkup(null), '');
  assert.equal(offer.applyMarkup('10', 2), '20');
});

test('buildOfferPriceMap 单维：键即规格值名，discountPrice 优先于 price', () => {
  const map = offer.buildOfferPriceMap(
    { 红色: { price: '3.5', discountPrice: '2.98' }, 白色: { price: '3.6' } },
    [{ prop: '颜色', value: [{ name: '红色', imageUrl: '' }, { name: '白色', imageUrl: '' }] }]
  );
  assert.equal(map['红色'], '4.47');
  assert.equal(map['白色'], '5.4');
});

test('buildOfferPriceMap 多维：按已知规格值精确切分，四种键形式都放且首个命中不覆盖', () => {
  const skuProps = [
    { prop: '颜色', value: [{ name: '红色', imageUrl: 'u' }, { name: '蓝色', imageUrl: 'u' }] },
    { prop: '尺码', value: [{ name: 'S', imageUrl: '' }, { name: 'M', imageUrl: '' }] },
  ];
  const info = {
    '红色,S': { price: '10', discountPrice: '8' },
    '红色,M': { price: '10.1' },
    '蓝色,S': { price: '20' },
    '蓝色,M': { price: '20.2' },
  };
  const map = offer.buildOfferPriceMap(info, skuProps);
  // '红色,S' → 基价 8 → 12：排序键 / 原序键 / 两个单值键（键内用 | 连接，同 extractVariantPriceMap）
  assert.equal(map['S|红色'], '12');
  assert.equal(map['红色|S'], '12');
  assert.equal(map['红色'], '12');
  assert.equal(map['S'], '12');
  // '红色,M' → 10.1×1.5 = 15.15；红色 已有值不覆盖，M 单值键
  assert.equal(map['M|红色'], '15.15');
  assert.equal(map['红色|M'], '15.15');
  assert.equal(map['M'], '15.15');
  assert.equal(map['红色'], '12');
  assert.equal(map['S'], '12');
  // '蓝色,*'
  assert.equal(map['S|蓝色'], '30');
  assert.equal(map['蓝色'], '30');
  assert.equal(map['M|蓝色'], '30.3');
});

test('buildOfferPriceMap 匹配不出已知值名时退化按逗号切分；中文逗号/无分隔连写也按值名切出', () => {
  const skuProps = [{ prop: '颜色', value: [{ name: '红色', imageUrl: '' }, { name: '白色', imageUrl: '' }] }];
  // 键里是未知值名 → 退化切分
  const degraded = offer.buildOfferPriceMap({ '红,蓝': { price: '2' } }, skuProps);
  assert.equal(degraded['红|蓝'], '3');
  assert.equal(degraded['红'], '3');
  assert.equal(degraded['蓝'], '3');
  // 键里的值名全部已知：中文逗号分隔 / 无分隔连写都能精确切出
  const joined = offer.buildOfferPriceMap({
    '红色，白色': { price: '2' },
    红色S: { price: '4' },
  }, skuProps.concat([{ prop: '尺码', value: [{ name: 'S', imageUrl: '' }] }]));
  assert.equal(joined['白色|红色'], '3');
  assert.equal(joined['红色'], '3');
  assert.equal(joined['白色'], '3');
  assert.equal(joined['S|红色'], '6');
  assert.equal(joined['红色|S'], '6');
  assert.equal(joined['S'], '6');
});

// --- 新增：buildOfferListingPayload / buildOfferZipFileName ------------------

test('buildOfferListingPayload 组装同形 payload：结构、加价精确、过 isListingPayload', () => {
  const extract = offer.extractOfferData([mainContextScript()]);
  const payload = offer.buildOfferListingPayload({
    extract,
    detailText: 'var offer_details={"content":"<img data-src=\\"//cbu01.alicdn.com/img/ibank/d1.jpg\\">"};',
    offerId: '1099316833368',
    pageUrl: 'https://detail.1688.com/offer/1099316833368.html',
    title: '强磁塑胶引磁片磁吸贴片magsafe无线充电宝伴侣手机壳磁吸引磁环 - 阿里巴巴',
  });
  assert.equal(isListingPayload(payload), true);
  // 标题：去「 - 阿里巴巴」尾缀（不做 XHS 的「·」品牌截断）
  assert.equal(payload.title, '强磁塑胶引磁片磁吸贴片magsafe无线充电宝伴侣手机壳磁吸引磁环');
  assert.equal(payload.goodsId, '1099316833368');
  assert.equal(payload.pageUrl, 'https://detail.1688.com/offer/1099316833368.html');
  assert.ok(Number.isFinite(payload.capturedAt) && payload.capturedAt > 0);
  assert.deepEqual(payload.images.main, [
    'https://cbu01.alicdn.com/img/ibank/m1.jpg',
    'https://cbu01.alicdn.com/img/ibank/m2.png',
  ]);
  assert.deepEqual(payload.images.detail, ['https://cbu01.alicdn.com/img/ibank/d1.jpg']);
  // skus：第一维（有 imageUrl 的那维）；售价 = 基价×1.5 保留 2 位（组合价优先）
  assert.deepEqual(payload.skus, [
    { name: '红色', url: 'https://cbu01.alicdn.com/img/ibank/red.jpg', price: '4.47' },
    { name: '白色', url: 'https://cbu01.alicdn.com/img/ibank/white.jpg', price: '5.4' },
  ]);
  assert.equal(payload.skus[0].price, offer.applyMarkup(2.98));
  // fallbackPrice = skuInfoMap 最小基价 ×1.5；priceMap 同源
  assert.equal(payload.fallbackPrice, '4.47');
  assert.equal(payload.priceMap['红色'], '4.47');
  assert.equal(payload.priceMap['白色'], '5.4');
  assert.equal(payload.variantBody, '');
  assert.deepEqual(payload.specs, [{ name: '颜色', values: ['红色', '白色'] }]);
});

test('buildOfferListingPayload 标题按 60 字截断（先去尾缀再截断）', () => {
  const extract = offer.extractOfferData([mainContextScript()]);
  const long = '商品'.repeat(35) + ' - 阿里巴巴';
  const payload = offer.buildOfferListingPayload({
    extract, detailText: '', offerId: 'x', pageUrl: 'u', title: long,
  });
  assert.equal(payload.title, '商品'.repeat(30));
  assert.equal(Array.from(payload.title).length, 60);
  // 短标题不动
  const short = offer.buildOfferListingPayload({
    extract, detailText: '', offerId: 'x', pageUrl: 'u', title: '小商品',
  });
  assert.equal(short.title, '小商品');
});

test('buildOfferListingPayload 无任何维带 SKU 图时 skus 为空，fallbackPrice 用最小基价', () => {
  const script = `window.context = ${JSON.stringify({
    result: { data: { Root: { fields: { dataJson: {
      skuModel: {
        skuProps: [{ prop: '颜色', value: [{ name: '红色' }, { name: '白色' }] }],
        skuInfoMap: { 红色: { price: '2' }, 白色: { price: '4' } },
      },
    } } } } },
  })};`;
  const extract = offer.extractOfferData([script]);
  const payload = offer.buildOfferListingPayload({
    extract, detailText: '', offerId: '123', pageUrl: 'https://detail.1688.com/offer/123.html', title: '无图SKU商品',
  });
  assert.deepEqual(payload.skus, []);
  assert.equal(isListingPayload(payload), true);
  assert.equal(payload.fallbackPrice, '3');
  assert.equal(payload.priceMap['红色'], '3');
  assert.equal(payload.priceMap['白色'], '6');
  assert.deepEqual(payload.specs, [{ name: '颜色', values: ['红色', '白色'] }]);
});

test('buildOfferListingPayload 带图维度中无图值被剔除：skus 与上传图按下标对齐', () => {
  // 千帆端 stepSpecs 用 payload.skus.length 选图、按下标填规格名；上传侧对空
  // url 会跳过——payload 必须只含能上传的条目，否则选图数与规格名错位
  const script = `window.context = ${JSON.stringify({
    result: { data: { Root: { fields: { dataJson: {
      skuModel: {
        skuProps: [{ prop: '颜色', value: [
          { name: '红色', imageUrl: CDN + 'red.jpg' },
          { name: '无图色', imageUrl: '' },
          { name: '白色', imageUrl: CDN + 'white.jpg' },
          { name: '坏图色', imageUrl: 'https://evil.example.com/x.jpg' },
        ] }],
        skuInfoMap: { 红色: { price: '2' }, 白色: { price: '4' } },
      },
    } } } } },
  })};`;
  const extract = offer.extractOfferData([script]);
  const payload = offer.buildOfferListingPayload({
    extract, detailText: '', offerId: '123', pageUrl: 'https://detail.1688.com/offer/123.html', title: '混图SKU商品',
  });
  assert.deepEqual(payload.skus, [
    { name: '红色', url: 'https://cbu01.alicdn.com/img/ibank/red.jpg', price: '3' },
    { name: '白色', url: 'https://cbu01.alicdn.com/img/ibank/white.jpg', price: '6' },
  ]);
  // specs 保留全部值（含无图值）：千帆端仍要勾选纯文字规格、价格表仍查得到
  assert.deepEqual(payload.specs, [{ name: '颜色', values: ['红色', '无图色', '白色', '坏图色'] }]);
  assert.equal(payload.priceMap['无图色'], undefined);
  assert.equal(isListingPayload(payload), true);
});

test('buildOfferZipFileName 清洗标题并复用 listingStamp 时间戳', () => {
  assert.equal(offer.buildOfferZipFileName(new Date(2026, 11, 27, 15, 30), '原创设计小羊玩偶'),
    '1688_原创设计小羊玩偶-20261227_1530.zip');
  assert.equal(offer.buildOfferZipFileName(new Date(2026, 11, 27, 9, 5), 'a/b:c*'),
    '1688_a b c-20261227_0905.zip');
  assert.equal(offer.buildOfferZipFileName(new Date(2026, 11, 27, 15, 30), ''),
    '1688_商品-20261227_1530.zip');
  assert.equal(offer.buildOfferZipFileName(new Date(2026, 11, 27, 15, 30), '长'.repeat(80)),
    `1688_${'长'.repeat(60)}-20261227_1530.zip`);
});
