import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import vm from 'node:vm';

const EDITIONS = [
  {name: 'review', dir: new URL('./dist/', import.meta.url), isReview: true},
  {name: 'public', dir: new URL('../jincheng-inscriptions-public/dist/', import.meta.url), isReview: false},
];

const JINCHENG_COUNTIES = new Set(['城区', '泽州县', '高平市', '阳城县', '陵川县', '沁水县']);
const decisions = JSON.parse(readFileSync(new URL('map_same_place_decisions_20261128.json', import.meta.url)));

function runEdition({name, dir, isReview}) {
  const app = readFileSync(new URL('app.js', dir), 'utf8');
  const source = app.slice(0, app.indexOf('\nconst fetchJson='));
  assert(source.length < app.length, `[${name}] Could not isolate the app bootstrap`);
  const context = vm.createContext({document: {getElementById: () => null}, URLSearchParams, console});
  vm.runInContext(readFileSync(new URL('vendor/opencc/characters.js', dir), 'utf8'), context);
  vm.runInContext(source, context);
  const seats = JSON.parse(readFileSync(new URL('admin_seats.json', dir)));
  context.__seats = seats;
  vm.runInContext('adminSeats = __seats', context);
  const data = JSON.parse(readFileSync(new URL('data.json', dir)));
  const items = data.parts
    ? data.parts.flatMap(part =>
        JSON.parse(part.endsWith('.gz') ? gunzipSync(readFileSync(new URL(part, dir))) : readFileSync(new URL(part, dir)))
      )
    : data.items;
  const byId = new Map(items.map(item => [item.id, item]));
  const placeName = item => (item.temple || item.site || '').trim();

  function descriptor(item, stage = 'village') {
    context.__item = item;
    context.__stage = stage;
    return vm.runInContext('groupDescriptor(__item,__stage)', context);
  }
  function label(groupItems) {
    context.__group = {items: groupItems, label: 'test'};
    return vm.runInContext('villageGroupLabel(__group)', context);
  }

  // -------------------------------------------------------------------------
  // 1. 全库通用地理不变式（覆盖全部 7,539 / 7,538 条记录）
  // -------------------------------------------------------------------------
  let locatedCount = 0;
  for (const item of items) {
    assert(JINCHENG_COUNTIES.has(item.county), `[${name}] ${item.id} unexpected county: ${item.county}`);
    assert(item.town !== '原城关' && item.town !== '东沟镇', `[${name}] ${item.id} historic township alias leaked: ${item.town}`);
    const hasLon = item.lon !== null && item.lon !== undefined;
    const hasLat = item.lat !== null && item.lat !== undefined;
    assert.equal(hasLon, hasLat, `[${name}] ${item.id} half-null coordinates`);
    if (item.precisionLevel === '未定位') {
      assert(!item.mapLon && !item.mapLat, `[${name}] ${item.id} unlocated item must not carry mapLon/mapLat`);
    } else {
      assert(hasLon && hasLat, `[${name}] ${item.id} located (${item.precisionLevel}) missing lon/lat`);
      assert(item.lon >= 111.9 && item.lon <= 113.7, `[${name}] ${item.id} lon out of Jincheng bounds: ${item.lon}`);
      assert(item.lat >= 35.1 && item.lat <= 36.1, `[${name}] ${item.id} lat out of Jincheng bounds: ${item.lat}`);
      // Verify map grouping descriptor succeeds cleanly for every located item at every stage
      for (const st of ['county', 'town', 'village', 'point']) {
        const d = descriptor(item, st);
        assert(d && typeof d.key === 'string' && d.key.length > 0, `[${name}] ${item.id} invalid ${st} descriptor`);
      }
      locatedCount += 1;
    }
    if (item.site && item.temple) {
      assert.notEqual(item.site.trim(), item.temple.trim(), `[${name}] ${item.id} duplicated site and temple`);
    }
  }
  assert(locatedCount >= 7100, `[${name}] Unexpectedly low located count: ${locatedCount}`);

  // -------------------------------------------------------------------------
  // 2. 历史乡镇别名与博物馆归属
  // -------------------------------------------------------------------------
  if (isReview) {
    assert.equal(byId.get('JC-00003').originalTown, '原城关');
  }
  assert.equal(byId.get('JC-00003').town, '钟家庄街道');
  assert.equal(byId.get('JC-00003').site, '晋城博物馆');

  // -------------------------------------------------------------------------
  // 3. 村名归并、后缀规范与共用参考点标签
  // -------------------------------------------------------------------------
  const north = ['JC-00715', 'JC-00915', 'JC-01277'].map(id => byId.get(id));
  assert(north.every(Boolean));
  assert.equal(new Set(north.map(item => descriptor(item).key)).size, 1);
  assert(north.every(item => item.town === '大东沟镇'));
  assert.equal(label(north), '北村');
  assert.equal(descriptor(north[1], 'town').level, 'town');

  // 北石店村：4 条显圣寺/普圣寺升级至建筑参考点，余 5 条村级参考共享北石店村点
  const northShidian = items.filter(
    item => item.county === '城区' && item.precisionLevel === '村级参考' && item.lon === 112.89361 && item.lat === 35.54778
  );
  assert.equal(northShidian.length, 5);
  assert.equal(new Set(northShidian.map(item => descriptor(item).key)).size, 1);
  assert.equal(label(northShidian), '北石店村');
  assert.equal(context.__group.sharedReference, false);
  const northShidianExact = items.filter(
    item => item.county === '城区' && item.village === '北石店村' && item.precisionLevel === '具体地点'
  );
  assert.equal(northShidianExact.length, 5);
  assert.equal(new Set(northShidianExact.map(item => descriptor(item, 'point').key)).size, 1);

  for (const [id, expected] of [
    ['JC-00558', '周村'],
    ['JC-00070', '牛山村'],
  ]) {
    const key = descriptor(byId.get(id)).key;
    const group = items.filter(item => item.precisionLevel === '村级参考' && descriptor(item).key === key);
    assert.equal(label(group), expected, `[${name}] ${id} redundant 村 suffix`);
    assert.equal(context.__group.sharedReference, false);
  }

  // A shared approximate coordinate across distinct village names renders as one marker labeled 共用参考点.
  const shared = items.filter(
    item => item.county === '高平市' && item.lon === 112.771632 && item.lat === 35.75365 && item.precisionLevel === '村级参考'
  );
  assert(shared.length > 1);
  assert.equal(new Set(shared.map(item => descriptor(item).key)).size, 1);
  assert.equal(label(shared), '共用参考点');
  assert.equal(context.__group.sharedReference, true);

  // -------------------------------------------------------------------------
  // 4. 远距同名核定记录（2026-11-28 决策及后续 SQLite 建筑级坐标升级）
  // -------------------------------------------------------------------------
  for (const id of Object.keys(decisions.merge)) {
    const item = byId.get(id);
    assert(item, `[${name}] Missing adjudicated item ${id}`);
    assert(item.lon !== null && item.lat !== null, `[${name}] Adjudicated item ${id} missing coords`);
  }
  // JC-00620 已并入府城玉皇庙建筑参考点（与 JC-00504 同点）
  assert.equal(byId.get('JC-00620').temple, '府城玉皇庙');
  assert.equal(byId.get('JC-00620').precisionLevel, '具体地点');
  assert.equal(descriptor(byId.get('JC-00620'), 'point').key, descriptor(byId.get('JC-00504'), 'point').key);
  // JC-01022 / JC-01138 共用天井关村村级参考点；JC-00584 独立升级至天井关玉皇庙建筑参考点
  assert.equal(descriptor(byId.get('JC-01022')).key, descriptor(byId.get('JC-01138')).key);
  assert.equal(byId.get('JC-00584').precisionLevel, '具体地点');
  assert.equal(byId.get('JC-00584').temple, '天井关玉皇庙');
  // JC-01999 / JC-02000 共用金村玄碧宫建筑参考点；JC-00369 落白水玉皇庙建筑参考点
  assert.equal(descriptor(byId.get('JC-01999'), 'point').key, descriptor(byId.get('JC-02000'), 'point').key);
  assert.equal(byId.get('JC-00369').temple, '白水玉皇庙');
  assert.equal(byId.get('JC-00369').precisionLevel, '具体地点');
  // The explicit exception stays separate from the Zhangcun village point.
  assert.notEqual(descriptor(byId.get('JC-04611')).key, descriptor(byId.get('JC-04805')).key);

  // Book-place corrections should use the corresponding village reference.
  assert.equal(descriptor(byId.get('JC-00083')).key, descriptor(byId.get('JC-00081')).key);
  assert.equal(descriptor(byId.get('JC-05371')).key, descriptor(byId.get('JC-05192')).key);

  // -------------------------------------------------------------------------
  // 5. 重点寺观与聚落聚合回归
  // -------------------------------------------------------------------------
  const hedi = ['JC-00517', 'JC-00570', 'JC-00653', 'JC-00856', 'JC-01289', 'JC-01290'].map(id => byId.get(id));
  assert(hedi.every(Boolean));
  assert.equal(new Set(hedi.map(item => descriptor(item, 'point').key)).size, 1);
  assert(hedi.every(item => item.temple === '河底汤帝庙' && item.town === '大东沟镇' && item.village === '河底村'));

  for (const id of ['JC-04545', 'JC-02549', 'JC-02691', 'JC-02982', 'JC-00332']) {
    const item = byId.get(id);
    assert(item && item.precisionLevel === '村级参考' && item.town, `[${name}] ${id} should have a village reference and current town`);
  }
  assert.equal(byId.get('JC-04866').precisionLevel, '具体地点');
  assert.equal(byId.get('JC-04866').temple, '崔府君庙');
  assert.equal(byId.get('JC-00332').village, '时家岭村');

  const bichun = ['JC-00056', 'JC-00058', 'JC-00169', 'JC-00345', 'JC-00347', 'JC-00358'].map(id => byId.get(id));
  assert(bichun.every(item => item && item.town === '南街街道' && item.temple === '碧春园土地庙' && item.precisionLevel === '村级参考'));
  assert.equal(new Set(bichun.map(item => descriptor(item, 'point').key)).size, 1);

  assert.equal(byId.get('JC-00169').town, '南街街道');
  assert.equal(byId.get('JC-03606').town, '米山镇');
  assert.equal(byId.get('JC-03606').precisionLevel, '村级参考');
  assert.equal(descriptor(byId.get('JC-00298'), 'point').key, descriptor(byId.get('JC-00285'), 'point').key);
  assert.equal(byId.get('JC-00361').town, '北石店镇');
  assert.equal(byId.get('JC-05674').town, '北留镇');
  assert.equal(byId.get('JC-04999').lon, byId.get('JC-04929').lon);
  for (const id of ['JC-04770', 'JC-04771', 'JC-04774']) assert.equal(byId.get(id).precisionLevel, '村级参考');
  assert.equal(descriptor(byId.get('JC-00392')).key, descriptor(byId.get('JC-00444')).key);
  assert.equal(byId.get('JC-00447').precisionLevel, '具体地点');
  assert.equal(byId.get('JC-00446').county, '泽州县');
  assert.equal(byId.get('JC-00446').town, '南村镇');
  assert.equal(byId.get('JC-00446').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-01562').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-01562').lon, 112.62575);
  for (const id of ['JC-04856', 'JC-04857', 'JC-04865']) assert.equal(byId.get(id).town, '龙港镇');

  const zhaoshuli = ['JC-04909', 'JC-04910'].map(id => byId.get(id));
  assert(zhaoshuli.every(item => item.site === '赵树理陵' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(zhaoshuli.map(item => descriptor(item, 'point').key)).size, 1);

  assert.equal(byId.get('JC-02121').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-02121').lon, byId.get('JC-00947').lon);

  const wangzhuang = ['JC-04674', 'JC-04778', 'JC-04851'].map(id => byId.get(id));
  assert(wangzhuang.every(item => item.temple === '马邑沟王庄龙王庙' && item.precisionLevel === '村级参考'));
  assert.equal(new Set(wangzhuang.map(item => descriptor(item, 'point').key)).size, 1);

  assert.equal(byId.get('JC-06467').precisionLevel, '未定位');
  assert.equal(byId.get('JC-06467').town, '');
  assert.equal(byId.get('JC-00301').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-00301').lon, byId.get('JC-00306').lon);

  // JC-03766: 建宁乡建南村不应误挂高平县城“县文庙”
  assert.equal(byId.get('JC-03766').town, '建宁乡');
  assert.equal(byId.get('JC-03766').village, '建南村');
  assert.equal(byId.get('JC-03766').temple, '');
  assert.equal(byId.get('JC-03766').precisionLevel, '村级参考');

  assert.equal(byId.get('JC-05444').town, '河北镇');
  assert.equal(byId.get('JC-05444').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-05444').lon, byId.get('JC-05281').lon);

  const sangai = ['JC-04004', 'JC-04012', 'JC-04084', 'JC-04097', 'JC-04131'].map(id => byId.get(id));
  assert(sangai.every(item => item.town === '寺庄镇' && item.temple === '伞盖村仙翁庙' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(sangai.map(item => descriptor(item, 'point').key)).size, 1);
  assert.notEqual(descriptor(byId.get('JC-04004'), 'point').key, descriptor(byId.get('JC-03227'), 'point').key);

  const songlin = Array.from({length: 8}, (_, index) => byId.get(`JC-${String(1673 + index).padStart(5, '0')}`));
  assert(songlin.every(item => item.temple === '松林寺（灵岩寺、法轮禅院）' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(songlin.map(item => descriptor(item, 'point').key)).size, 1);

  const danhe = ['JC-01117', 'JC-01118'].map(id => byId.get(id));
  assert(danhe.every(item => item.town === '金村镇' && item.site === '晋焦高速丹河特大石拱桥' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(danhe.map(item => descriptor(item, 'point').key)).size, 1);

  assert.equal(byId.get('JC-00131').town, '东街街道');
  assert.equal(byId.get('JC-00131').precisionLevel, '具体地点');

  const xinbi = ['JC-00546', 'JC-00569', 'JC-00606', 'JC-00662', 'JC-00706', 'JC-00820', 'JC-00827', 'JC-00912', 'JC-00953', 'JC-01020', 'JC-01070'].map(id => byId.get(id));
  assert(xinbi.every(item => item.temple === '辛壁汤帝庙' && item.town === '大东沟镇' && item.village === '辛壁村' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(xinbi.map(item => descriptor(item, 'point').key)).size, 1);
  const taiping = ['JC-00562', 'JC-00864', 'JC-01308', 'JC-01309', 'JC-01312', 'JC-01318', 'JC-01319'].map(id => byId.get(id));
  assert(taiping.every(item => item.temple === '辛壁太平观' && item.precisionLevel === '具体地点'));
  assert.equal(new Set([...xinbi, ...taiping].map(item => descriptor(item, 'point').key)).size, 1);
  assert.equal(new Set([...xinbi, ...taiping].map(item => item.referencePlace)).size, 1);

  for (const [anchorId, ids] of [
    ['JC-00551', ['JC-00975']],
    ['JC-00493', ['JC-00523', 'JC-00788']],
    ['JC-05337', ['JC-05112', 'JC-05307', 'JC-05336', 'JC-05492']],
    ['JC-05820', ['JC-05818', 'JC-05819']],
    ['JC-05894', ['JC-05895']],
    ['JC-00699', ['JC-00899']],
    ['JC-04699', ['JC-04729']],
  ]) {
    const group = [anchorId, ...ids].map(id => byId.get(id));
    assert(group.every(item => item.temple === group[0].temple && item.precisionLevel === '具体地点'));
    assert.equal(new Set(group.map(item => descriptor(item, 'point').key)).size, 1);
  }
  assert.equal(byId.get('JC-01131').village, '西黄石村');
  assert.equal(byId.get('JC-01131').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-01131').lon, byId.get('JC-00839').lon);
  assert.equal(byId.get('JC-01131').lat, byId.get('JC-00839').lat);
  assert.notEqual(descriptor(byId.get('JC-01131'), 'point').key, descriptor(byId.get('JC-00493'), 'point').key);
  for (const id of ['JC-00699', 'JC-00899']) {
    assert.equal(byId.get(id).temple, '史村东岳庙');
    assert.equal(placeName(byId.get(id)), '史村东岳庙');
  }

  for (const [site, anchorId, ids] of [
    ['崇寿寺', 'JC-00491', ['JC-00737', 'JC-00738', 'JC-00968']],
    ['碧落寺', 'JC-00496', ['JC-02448']],
    ['定林寺', 'JC-03129', ['JC-03485', 'JC-03486', 'JC-04013']],
    ['开化寺', 'JC-03126', ['JC-03139', 'JC-03165', 'JC-03202', 'JC-03660', 'JC-03754', 'JC-04025', 'JC-04047', 'JC-04048']],
  ]) {
    const group = [anchorId, ...ids].map(id => byId.get(id));
    assert(
      group.every(item => item.temple === site && item.precisionLevel === '具体地点' && item.referencePlace === group[0].referencePlace),
      `[${name}] ${site} should share its temple reference`
    );
    assert.equal(new Set(group.map(item => descriptor(item, 'point').key)).size, 1, `[${name}] ${site} map cluster`);
  }

  assert.equal(descriptor(byId.get('JC-00890'), 'point').key, descriptor(byId.get('JC-00508'), 'point').key);
  assert.equal(descriptor(byId.get('JC-00893'), 'point').key, descriptor(byId.get('JC-00508'), 'point').key);
  assert.notEqual(descriptor(byId.get('JC-00890'), 'point').key, descriptor(byId.get('JC-01860'), 'point').key);
  // JC-01671 (中月寺) 升级至建筑参考点，与村级参考点 JC-01670 (窑掌村) 区分
  assert.equal(byId.get('JC-01671').precisionLevel, '具体地点');
  assert.equal(byId.get('JC-01671').temple, '中月寺');
  assert.notEqual(descriptor(byId.get('JC-01671'), 'point').key, descriptor(byId.get('JC-01670'), 'point').key);

  const daimia = ['JC-00505', 'JC-00506', 'JC-00528', 'JC-00572', 'JC-00625', 'JC-00644', 'JC-00648', 'JC-00670', 'JC-00678', 'JC-00729', 'JC-00781', 'JC-00807', 'JC-00845', 'JC-00852', 'JC-00885', 'JC-00894', 'JC-02638', 'JC-02639', 'JC-02640', 'JC-02641', 'JC-02642', 'JC-02643'].map(id => byId.get(id));
  assert(daimia.every(item => item.temple === '泽州岱庙（冶底岱庙）' && item.village === '冶底村' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(daimia.map(item => descriptor(item, 'point').key)).size, 1);

  assert.equal(byId.get('JC-01863').temple, '青莲寺');
  assert.equal(descriptor(byId.get('JC-01863'), 'point').key, descriptor(byId.get('JC-01862'), 'point').key);

  // 郝匠社区：关帝庙 6 条落建筑参考点，其余 3 条社区记录落社区范围参考点
  const haojiangTemple = ['JC-00139', 'JC-00143', 'JC-00171', 'JC-00201', 'JC-00202', 'JC-00276'].map(id => byId.get(id));
  const haojiangCommunity = ['JC-00026', 'JC-00200', 'JC-03015'].map(id => byId.get(id));
  assert(haojiangTemple.every(item => item.county === '城区' && item.town === '开发区街道' && item.temple === '郝匠关帝庙' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(haojiangTemple.map(item => descriptor(item, 'point').key)).size, 1);
  assert(haojiangCommunity.every(item => item.county === '城区' && item.town === '开发区街道' && item.precisionLevel === '村级参考'));
  assert.equal(new Set(haojiangCommunity.map(item => descriptor(item, 'point').key)).size, 1);
  assert.notEqual(byId.get('JC-00139').lon, 112.856778);

  assert.equal(byId.get('JC-04861').lon, byId.get('JC-04910').lon);
  assert.equal(byId.get('JC-04900').lon, byId.get('JC-04607').lon);
  assert.equal(byId.get('JC-04889').town, '龙港镇');
  assert.equal(byId.get('JC-00424').county, '泽州县');
  assert.equal(byId.get('JC-00424').lon, byId.get('JC-01562').lon);
  for (const id of ['JC-02756', 'JC-02764', 'JC-02776', 'JC-02777', 'JC-02801', 'JC-02892']) assert.equal(byId.get(id).county, '城区');
  for (const id of ['JC-02975', 'JC-02976', 'JC-02977']) {
    assert.equal(byId.get(id).county, '城区');
    assert.equal(byId.get(id).precisionLevel, '具体地点');
    assert.equal(byId.get(id).lon, 112.832573);
  }

  const wenmiao = [...byId.values()].filter(item => item.county === '城区' && item.temple === '泽州府文庙');
  assert.equal(wenmiao.length, 37);
  assert(wenmiao.every(item => item.town === '东街街道' && item.lon === 112.835702 && item.lat === 35.500826));

  for (const id of ['JC-06468', 'JC-06479', 'JC-06624']) {
    assert.equal(byId.get(id).town, '附城镇');
    assert.equal(byId.get(id).temple, '兴福寺（兴福禅院）');
    assert.equal(byId.get(id).precisionLevel, '未定位');
  }
  assert.equal(byId.get('JC-02954').town, '北石店镇');
  assert.equal(byId.get('JC-02954').village, '小张村');
  assert.equal(descriptor(byId.get('JC-02954'), 'point').key, descriptor(byId.get('JC-02993'), 'point').key);

  // 南岭镇后河村 vs 城区北街街道后河社区（JC-02843 已回归与 JC-02837 同址）
  const nanlingHouhe = ['JC-02832', 'JC-02849', 'JC-02855', 'JC-02856', 'JC-02885', 'JC-02920'].map(id => byId.get(id));
  assert(nanlingHouhe.every(item => item.town === '南岭镇' && item.village === '后河村'));
  assert.equal(new Set(nanlingHouhe.map(item => descriptor(item, 'point').key)).size, 1);
  assert.notEqual(descriptor(byId.get('JC-02843'), 'point').key, descriptor(nanlingHouhe[0], 'point').key);
  assert.equal(byId.get('JC-02843').county, '城区');
  assert.equal(byId.get('JC-02843').town, '北街街道');
  assert.equal(descriptor(byId.get('JC-02843'), 'point').key, descriptor(byId.get('JC-02837'), 'point').key);

  for (const id of ['JC-05229', 'JC-05262', 'JC-05375', 'JC-05376', 'JC-05471', 'JC-05683', 'JC-05700', 'JC-05701', 'JC-05702', 'JC-05703', 'JC-05704', 'JC-05777', 'JC-05867', 'JC-05868', 'JC-05869', 'JC-05870', 'JC-05871', 'JC-05872', 'JC-05873']) {
    assert.equal(byId.get(id).town, '凤城镇', `[${name}] ${id} present township`);
  }
  for (const [id, town] of Object.entries({
    'JC-02778': '巴公镇',
    'JC-02781': '金村镇',
    'JC-03371': '南城街道',
    'JC-04279': '陈区镇',
    'JC-04322': '南城街道',
    'JC-04525': '南城街道',
    'JC-05137': '北留镇',
    'JC-05213': '润城镇',
    'JC-05273': '北留镇',
    'JC-05299': '北留镇',
    'JC-05327': '北留镇',
    'JC-05446': '凤城镇',
    'JC-05486': '河北镇',
    'JC-06274': '礼义镇',
    'JC-06605': '横河镇',
  })) {
    assert.equal(byId.get(id).town, town, `[${name}] ${id} matched village township`);
  }

  // JC-05351 / JC-02883 已完成自然村/社区参考点核定
  assert.equal(byId.get('JC-05351').town, '北留镇');
  assert.equal(byId.get('JC-05351').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-05351').lon, 112.581523);

  const gukouKukulmiao = ['JC-03195', 'JC-03223', 'JC-03912', 'JC-03918', 'JC-03919', 'JC-03920', 'JC-03928', 'JC-03929', 'JC-03937', 'JC-03942', 'JC-03944'].map(id => byId.get(id));
  assert(gukouKukulmiao.every(item => item.temple === '谷口村骷髅庙' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(gukouKukulmiao.map(item => descriptor(item, 'point').key)).size, 1);
  assert(gukouKukulmiao.slice(-2).every(item => item.status === '不存' && item.coordRole === '历史地点参考'));

  const shangsuzhuang = ['JC-04770', 'JC-04771', 'JC-04774', 'JC-04908'].map(id => byId.get(id));
  assert(shangsuzhuang.every(item => item.county === '沁水县' && item.town === '龙港镇' && item.precisionLevel === '村级参考' && item.lon === 112.1536 && item.lat === 35.7208));
  assert.equal(new Set(shangsuzhuang.map(item => descriptor(item, 'village').key)).size, 1);
  assert(shangsuzhuang.slice(0, 3).every(item => item.temple === '上苏庄村汤帝庙'));

  const jianningSuzuang = ['JC-03600', 'JC-04046', 'JC-04049', 'JC-04145', 'JC-04157'].map(id => byId.get(id));
  assert(jianningSuzuang.every(item => item.town === '建宁乡' && item.village === '苏庄村' && item.temple === '苏庄村玉皇庙' && item.precisionLevel === '具体地点'));
  assert.equal(new Set(jianningSuzuang.map(item => descriptor(item, 'point').key)).size, 1);

  for (const [anchorId, ids] of [
    ['JC-03129', ['JC-03340']],
    ['JC-03127', ['JC-03132', 'JC-03672', 'JC-03676', 'JC-03677']],
    ['JC-00676', ['JC-00683']],
  ]) {
    const group = [anchorId, ...ids].map(id => byId.get(id));
    assert.equal(new Set(group.map(item => descriptor(item, 'point').key)).size, 1, `[${name}] ${anchorId} temple cluster`);
    assert(group.every(item => item.precisionLevel === '具体地点'), `[${name}] ${anchorId} temple precision`);
  }
  assert.equal(byId.get('JC-00683').town, '高都镇');

  for (const [siteName, expected] of [
    ['定林寺', 34],
    ['开化寺', 33],
  ]) {
    const group = [...byId.values()].filter(item => item.county === '高平市' && item.temple === siteName);
    assert.equal(group.length, expected, `[${name}] ${siteName} reviewed inscription count`);
    assert(group.every(item => item.temple === siteName && item.precisionLevel === '具体地点'));
    assert.equal(new Set(group.map(item => descriptor(item, 'point').key)).size, 1, `[${name}] ${siteName} complete cluster`);
  }

  assert.equal(byId.get('JC-03901').town, '东城街道');
  assert.equal(byId.get('JC-03901').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-03901').lon, byId.get('JC-04161').lon);
  assert.equal(byId.get('JC-03901').lat, byId.get('JC-04161').lat);

  assert.equal(byId.get('JC-02883').county, '城区');
  assert.equal(byId.get('JC-02883').town, '北街街道');
  assert.equal(byId.get('JC-02883').precisionLevel, '村级参考');
  assert.equal(byId.get('JC-02883').lon, 112.841048);

  console.log(`[${name}] Map geography checks passed (${items.length} total, ${locatedCount} located, all clusters & invariants verified).`);
}

for (const edition of EDITIONS) {
  runEdition(edition);
}
