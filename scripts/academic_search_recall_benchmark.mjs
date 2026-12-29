#!/usr/bin/env node
/**
 * Academic Search Recall & Precision Benchmark for Jincheng Stone Inscriptions DB
 * Runs the ACTUAL frontend search engine (app.js + opencc/characters.js) over all 7,538 public records
 * and compares recall against corpus-wide ground truth across 10 scholarly dimensions.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const PUB_DIR = new URL('../../sites/jincheng-inscriptions-public/dist/', import.meta.url);
const OUT_JSON = new URL('../../outputs/质量控制四轮测试_20261229/academic_search_recall_report.json', import.meta.url);
const OUT_MD = new URL('../../outputs/质量控制四轮测试_20261229/academic_search_recall_report.md', import.meta.url);

// Load real frontend search engine
const context = vm.createContext({
  document: { getElementById: () => null },
  URLSearchParams,
  console,
});
vm.runInContext(readFileSync(new URL('vendor/opencc/characters.js', PUB_DIR), 'utf8'), context);
const appSrc = readFileSync(new URL('app.js', PUB_DIR), 'utf8').split('\nconst fetchJson=')[0];
vm.runInContext(appSrc, context);

// Load all 7,538 public records
const dataManifest = JSON.parse(readFileSync(new URL('data.json', PUB_DIR), 'utf8'));
const items = dataManifest.parts
  ? dataManifest.parts.flatMap(p => JSON.parse(gunzipSync(readFileSync(new URL(p, PUB_DIR))).toString('utf8')))
  : dataManifest.items;

const tIdx0 = performance.now();
items.forEach(context.indexRecord);
const indexMs = +(performance.now() - tIdx0).toFixed(1);
context.__items = items;
vm.runInContext('db = { items: __items }; globalThis.__norm = normalizeTerm;', context);

// Helper: run frontend search
function runSearch(paramsObj) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(paramsObj)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const t0 = performance.now();
  context.applySearch(sp);
  const hits = context.sortItems(items.filter(context.relevant));
  const ms = +(performance.now() - t0).toFixed(2);
  return { hits, ids: new Set(hits.map(x => x.id)), top5: hits.slice(0, 5).map(x => x.id), ms };
}

// Helper: full-text corpus ground truth matcher (checks title + aliases + intro + transcripts + collation + place + dating + source)
const norm = s => context.__norm(String(s || ''));
function fullBlob(x) {
  if (!x.__gtBlob) {
    const bibText = (x.bibliography || []).map(b => [b.book, b.volume, b.pages, b.sourceTitle, b.citation].filter(Boolean).join(' ')).join(' ');
    const parts = [
      x.id, x.title, x.originalTitle, ...(x.titleAliases || []),
      x.intro, x.dating, x.year, x.period, x.county, x.town, x.village, x.site, x.temple,
      x.place, x.originalPlace, x.storage, x.referencePlace, x.source, bibText, x.objectType, x.inscriptionType,
      ...(x.transcripts || []).map(t => (t.body || '') + ' ' + (t.intro || '') + ' ' + (t.book || '')),
      x.collation?.text || x.collationText || '',
    ];
    x.__gtBlob = norm(parts.filter(Boolean).join('\n'));
  }
  return x.__gtBlob;
}

function gtContainsAll(terms) {
  const nTerms = terms.map(norm);
  return new Set(items.filter(x => {
    const b = fullBlob(x);
    return nTerms.every(t => b.includes(t));
  }).map(x => x.id));
}

function gtContainsAny(terms) {
  const nTerms = terms.map(norm);
  return new Set(items.filter(x => {
    const b = fullBlob(x);
    return nTerms.some(t => b.includes(t));
  }).map(x => x.id));
}

function gtReign(reign) {
  const nr = norm(reign);
  return new Set(items.filter(x => norm(x.dating).includes(nr)).map(x => x.id));
}

// Build 50 benchmark test cases across 10 academic retrieval dimensions
const cases = [
  // D1: Historical Persons & Authors (including intro-only records)
  { dim: 'D1_人物考据', name: '明代进士孟霦（含仅简介无录文条目）', params: { q: '孟霦', field: 'all' }, gt: () => gtContainsAll(['孟霦']), mustHit: ['JC-00472', 'JC-01611', 'JC-02860', 'JC-02861', 'JC-06545', 'JC-01853'] },
  { dim: 'D1_人物考据', name: '清代名臣陈廷敬', params: { q: '陈廷敬', field: 'all' }, gt: () => gtContainsAll(['陈廷敬']) },
  { dim: 'D1_人物考据', name: '明代尚书王国光', params: { q: '王国光', field: 'all' }, gt: () => gtContainsAll(['王国光']) },
  { dim: 'D1_人物考据', name: '金代状元李俊民', params: { q: '李俊民', field: 'all' }, gt: () => gtContainsAll(['李俊民']), mustHit: ['JC-00547', 'JC-00875'] },
  { dim: 'D1_人物考据', name: '清初名儒毕振姬', params: { q: '毕振姬', field: 'all' }, gt: () => gtContainsAll(['毕振姬']), mustHit: ['JC-04263', 'JC-04263'] },
  { dim: 'D1_人物考据', name: '晚唐诗人司空图', params: { q: '司空图', field: 'all' }, gt: () => gtContainsAll(['司空图']), mustHit: ['JC-04918', 'JC-06592'] },
  { dim: 'D1_人物考据', name: '明代举人柳遇春', params: { q: '柳遇春', field: 'all' }, gt: () => gtContainsAll(['柳遇春']), mustHit: ['JC-04586'] },
  { dim: 'D1_人物考据', name: '现代作家赵树理', params: { q: '赵树理', field: 'all' }, gt: () => gtContainsAll(['赵树理']), mustHit: ['JC-04909', 'JC-04910'] },

  // D2: Historical Reign-Title Filtering (reign field)
  { dim: 'D2_历史年号', name: '年号筛选：康熙', params: { reign: '康熙' }, gt: () => gtReign('康熙') },
  { dim: 'D2_历史年号', name: '年号筛选：大中祥符（长年号精确匹配）', params: { reign: '大中祥符' }, gt: () => gtReign('大中祥符') },
  { dim: 'D2_历史年号', name: '年号筛选：大中（须排除大中祥符）', params: { reign: '大中' }, gt: () => new Set(items.filter(x => norm(x.dating).includes('大中') && !norm(x.dating).includes('大中祥符')).map(x => x.id)) },
  { dim: 'D2_历史年号', name: '年号筛选：贞观（唐太宗）', params: { reign: '贞观' }, gt: () => gtReign('贞观') },
  { dim: 'D2_历史年号', name: '年号筛选：武定（东魏）', params: { reign: '武定' }, gt: () => gtReign('武定') },
  { dim: 'D2_历史年号', name: '年号筛选：皇祐（繁体祐）', params: { reign: '皇祐' }, gt: () => new Set(items.filter(x => /皇[祐佑]/.test(x.dating || '')).map(x => x.id)) },
  { dim: 'D2_历史年号', name: '年号筛选：正大（金哀宗）', params: { reign: '正大' }, gt: () => gtReign('正大') },
  { dim: 'D2_历史年号', name: '年号筛选：民国', params: { reign: '民国' }, gt: () => gtReign('民国') },
  { dim: 'D2_历史年号', name: '年号筛选：上元（含R5新校JC-00495）', params: { reign: '上元' }, gt: () => gtReign('上元'), mustHit: ['JC-00495'] },
  { dim: 'D2_历史年号', name: '年号筛选：承安（含R5新校JC-04228）', params: { reign: '承安' }, gt: () => gtReign('承安'), mustHit: ['JC-04228'] },

  // D3: Traditional/Simplified & Rare CJK / Epigraphic Variants
  { dim: 'D3_繁简生僻字', name: '繁体检索：玉皇廟（vs 玉皇庙）', params: { q: '玉皇廟', field: 'all', fuzzy: '0' }, gt: () => gtContainsAll(['玉皇庙']) },
  { dim: 'D3_繁简生僻字', name: '繁体检索：墓誌銘（vs 墓志铭）', params: { q: '墓誌銘', field: 'title', fuzzy: '0' }, gt: () => new Set(items.filter(x => norm([x.title, x.originalTitle, ...(x.titleAliases || [])].join(' ')).includes('墓志铭')).map(x => x.id)) },
  { dim: 'D3_繁简生僻字', name: '繁体检索：湯帝廟（vs 汤帝庙）', params: { q: '湯帝廟', field: 'all', fuzzy: '0' }, gt: () => gtContainsAll(['汤帝庙']) },
  { dim: 'D3_繁简生僻字', name: '生僻字：三嵕', params: { q: '三嵕', field: 'all', fuzzy: '0' }, gt: () => gtContainsAll(['三嵕']) },
  { dim: 'D3_繁简生僻字', name: 'CJK Ext-E生僻字：敬𬤇（JC-06553）', params: { q: '敬𬤇', field: 'all', fuzzy: '0' }, gt: () => gtContainsAll(['敬𬤇']), mustHit: ['JC-06553'] },
  { dim: 'D3_繁简生僻字', name: '生僻庙名：虸蚄庙（含R6订正JC-06013）', params: { q: '虸蚄庙', field: 'all', fuzzy: '0' }, gt: () => gtContainsAll(['虸蚄庙']), mustHit: ['JC-05988', 'JC-06013', 'JC-06059'] },
  { dim: 'D3_繁简生僻字', name: '落款生僻字：峕（R5修正岂→峕）', params: { q: '峕', field: 'text', fuzzy: '0' }, gt: () => new Set(items.filter(x => (x.transcripts || []).some(t => (t.body || '').includes('峕'))).map(x => x.id)) },
  { dim: 'D3_繁简生僻字', name: '异体字：峯（vs 峰）', params: { q: '千峯', field: 'all', fuzzy: '0' }, gt: () => gtContainsAll(['千峰']) },
  { dim: 'D3_繁简生僻字', name: '异体字：邨（vs 村）', params: { q: '府城邨', field: 'place', fuzzy: '0' }, gt: () => new Set(items.filter(x => norm([x.place, x.village, x.originalPlace].join(' ')).includes('府城村')).map(x => x.id)) },

  // D4: Thematic / Institutional History Queries
  { dim: 'D4_专题史主题', name: '水利争水主题：争水', params: { q: '争水', field: 'all' }, gt: () => gtContainsAll(['争水']) },
  { dim: 'D4_专题史主题', name: '戏曲建筑史：舞楼', params: { q: '舞楼', field: 'all' }, gt: () => gtContainsAll(['舞楼']) },
  { dim: 'D4_专题史主题', name: '戏曲建筑史：戏楼', params: { q: '戏楼', field: 'all' }, gt: () => gtContainsAll(['戏楼']) },
  { dim: 'D4_专题史主题', name: '基层治理史：乡约', params: { q: '乡约', field: 'all' }, gt: () => gtContainsAll(['乡约']) },
  { dim: 'D4_专题史主题', name: '矿冶经济史：煤窑', params: { q: '煤窑', field: 'all' }, gt: () => gtContainsAll(['煤窑']) },
  { dim: 'D4_专题史主题', name: '教育史：义学', params: { q: '义学', field: 'all' }, gt: () => gtContainsAll(['义学']) },
  { dim: 'D4_专题史主题', name: '信仰民俗：寒林会', params: { q: '寒林会', field: 'all' }, gt: () => gtContainsAll(['寒林会']), mustHit: ['JC-00275'] },
  { dim: 'D4_专题史主题', name: '近代抗战史：抗战烈士', params: { q: '抗战烈士', field: 'all' }, gt: () => gtContainsAll(['抗战烈士']) },
  { dim: 'D4_专题史主题', name: '社会史禁约：禁赌', params: { q: '禁赌', field: 'all' }, gt: () => gtContainsAll(['禁赌']) },

  // D5: Place & Temple Queries (including R6 standardized names)
  { dim: 'D5_地名寺观', name: '重点庙宇：府城玉皇庙', params: { q: '府城玉皇庙', field: 'place' }, gt: () => new Set(items.filter(x => norm([x.place, x.village, x.temple, x.site, x.originalPlace, x.referencePlace].join(' ')).includes('府城玉皇庙')).map(x => x.id)) },
  { dim: 'D5_地名寺观', name: '重点寺院：青莲寺', params: { q: '青莲寺', field: 'place' }, gt: () => new Set(items.filter(x => norm([x.place, x.village, x.temple, x.site, x.originalPlace, x.referencePlace].join(' ')).includes('青莲寺')).map(x => x.id)) },
  { dim: 'D5_地名寺观', name: '规范村名：贺洼村（含R6归正JC-07617）', params: { village: '贺洼村' }, gt: () => new Set(items.filter(x => x.village === '贺洼村').map(x => x.id)), mustHit: ['JC-07617', 'JC-01992', 'JC-01993'] },
  { dim: 'D5_地名寺观', name: '规范村名：吉德村（含R6归正JC-05391/05677）', params: { village: '吉德村' }, gt: () => new Set(items.filter(x => x.village === '吉德村').map(x => x.id)), mustHit: ['JC-05391', 'JC-05677', 'JC-05285', 'JC-05875'] },
  { dim: 'D5_地名寺观', name: '规范村名：西栗庄（R6粟→栗）', params: { q: '西栗庄', field: 'place', fuzzy: '0' }, gt: () => new Set(items.filter(x => norm([x.place, x.village, x.temple, x.site, x.referencePlace].join(' ')).includes('西栗庄')).map(x => x.id)), mustHit: ['JC-03163', 'JC-03338', 'JC-03535'] },
  { dim: 'D5_地名寺观', name: '古地名检索：凤台县（清代旧县名）', params: { q: '凤台县', field: 'all' }, gt: () => gtContainsAll(['凤台县']) },

  // D6: Multi-Keyword Space-Separated Queries (natural scholar behavior)
  { dim: 'D6_多词组合检索', name: '空格双词：高平 玉皇庙', params: { q: '高平 玉皇庙', field: 'all' }, gt: () => gtContainsAll(['高平', '玉皇庙']) },
  { dim: 'D6_多词组合检索', name: '空格双词：阳城 陈廷敬', params: { q: '阳城 陈廷敬', field: 'all' }, gt: () => gtContainsAll(['阳城', '陈廷敬']) },
  { dim: 'D6_多词组合检索', name: '空格双词：五门村 三官庙', params: { q: '五门村 三官庙', field: 'all' }, gt: () => gtContainsAll(['五门村', '三官庙']), mustHit: ['JC-00174', 'JC-00275'] },
  { dim: 'D6_多词组合检索', name: '空格三词：泽州 康熙 戏楼', params: { q: '泽州 康熙 戏楼', field: 'all' }, gt: () => gtContainsAll(['泽州', '康熙', '戏楼']) },
  { dim: 'D6_多词组合检索', name: '空格双词：李俊民 会真观', params: { q: '李俊民 会真观', field: 'all' }, gt: () => gtContainsAll(['李俊民', '会真观']), mustHit: ['JC-00547', 'JC-00875'] },

  // D7: Fuzzy / Punctuation-Insensitive / 1-Edit Typo Recall
  { dim: 'D7_容错模糊检索', name: '录文跨标点原句：上元元年岁次甲戌', params: { q: '上元元年岁次甲戌', field: 'text' }, gt: () => new Set(['JC-00495']), mustHit: ['JC-00495'] },
  { dim: 'D7_容错模糊检索', name: '录文跨标点原句：开元廿六年岁次戊寅', params: { q: '开元廿六年岁次戊寅', field: 'text' }, gt: () => new Set(['JC-02765']), mustHit: ['JC-02765'] },
  { dim: 'D7_容错模糊检索', name: '一字形近错词：重修玉黄庙（容错→重修玉皇庙）', params: { q: '重修玉黄庙', field: 'title' }, gt: () => new Set(items.filter(x => norm(x.title).includes('重修玉皇庙')).map(x => x.id)) },
  { dim: 'D7_容错模糊检索', name: '一字漏字容错：五门里重修三庙（→三官庙）', params: { q: '五门里重修三庙', field: 'title' }, gt: () => new Set(['JC-00174']), mustHit: ['JC-00174'] },

  // D8: IDs, Bibliography Sources & Title Aliases
  { dim: 'D8_编号与书目别名', name: '精确编号检索：JC-00495', params: { q: 'JC-00495', field: 'all', fuzzy: '0' }, gt: () => new Set(['JC-00495']), mustHit: ['JC-00495'] },
  { dim: 'D8_编号与书目别名', name: '旧题别名检索：重修好坊庙记（→JC-06013）', params: { q: '重修好坊庙记', field: 'title', fuzzy: '0' }, gt: () => new Set(['JC-06013']), mustHit: ['JC-06013'] },
  { dim: 'D8_编号与书目别名', name: '书目来源检索：高平金石志', params: { q: '高平金石志', field: 'all', fuzzy: '0' }, gt: () => gtContainsAll(['高平金石志']) },
  { dim: 'D8_编号与书目别名', name: '古志引据检索：泽州府志（常在简介中）', params: { q: '泽州府志', field: 'all', fuzzy: '0' }, gt: () => gtContainsAll(['泽州府志']) },

  // D9: Advanced Compound Filters
  { dim: 'D9_复合高级检索', name: '金代高平有录文（1115–1234 + 高平市 + hasText）', params: { from: '1115', to: '1234', hasText: '1' }, filterCounty: '高平市', gt: () => new Set(items.filter(x => x.county === '高平市' && (x.transcripts || []).some(t => (t.body || '').trim()) && ((x.year != null && x.year >= 1115 && x.year <= 1234) || (x.year == null && (x.notBefore != null || x.notAfter != null) && (x.notAfter == null || x.notAfter >= 1115) && (x.notBefore == null || x.notBefore <= 1234)))).map(x => x.id)) },
  { dim: 'D9_复合高级检索', name: '唐代有图版（618–907 + hasImage）', params: { from: '618', to: '907', hasImage: '1' }, gt: () => new Set(items.filter(x => ((x.images?.length || 0) + (x.rubbings?.length || 0) + (x.fieldPhotos?.length || 0) + (x.tonglanPhotos?.length || 0)) > 0 && ((x.year != null && x.year >= 618 && x.year <= 907) || (x.year == null && (x.notBefore != null || x.notAfter != null) && (x.notAfter == null || x.notAfter >= 618) && (x.notBefore == null || x.notBefore <= 907)))).map(x => x.id)) },
  { dim: 'D9_复合高级检索', name: '排除词过滤：重修 排除 关帝庙', params: { q: '重修', field: 'title', exclude: '关帝庙', fuzzy: '0' }, gt: () => new Set(items.filter(x => norm(x.title).includes('重修') && !fullBlob(x).includes('关帝庙')).map(x => x.id)) },
  { dim: 'D9_复合高级检索', name: '三级精准限定：金村镇 + 府城村 + 康熙', params: { town: '金村镇', village: '府城村', reign: '康熙' }, gt: () => new Set(items.filter(x => x.town === '金村镇' && x.village === '府城村' && norm(x.dating).includes('康熙')).map(x => x.id)) },
];

// Execute benchmark
const results = [];
for (const c of cases) {
  const gtSet = c.gt();
  const res = runSearch(c.params);
  let predHits = res.hits;
  if (c.filterCounty) {
    predHits = predHits.filter(x => x.county === c.filterCounty);
  }
  const predSet = new Set(predHits.map(x => x.id));
  const tp = [...gtSet].filter(id => predSet.has(id)).length;
  const missed = [...gtSet].filter(id => !predSet.has(id));
  const extra = [...predSet].filter(id => !gtSet.has(id));
  const recall = gtSet.size > 0 ? +(tp / gtSet.size * 100).toFixed(2) : 100;
  const precision = predSet.size > 0 ? +(tp / predSet.size * 100).toFixed(2) : (gtSet.size === 0 ? 100 : 0);
  const mustMissing = (c.mustHit || []).filter(id => !predSet.has(id));
  results.push({
    dim: c.dim,
    name: c.name,
    params: c.params,
    gt_count: gtSet.size,
    pred_count: predSet.size,
    tp,
    recall_pct: recall,
    precision_pct: precision,
    must_missing: mustMissing,
    missed_samples: missed.slice(0, 6),
    extra_samples: extra.slice(0, 4),
    ms: res.ms,
  });
}

// Aggregate by dimension
const byDim = {};
for (const r of results) {
  byDim[r.dim] ??= { cases: 0, sumRecall: 0, sumPrec: 0, sumMs: 0, perfect: 0, under90: 0 };
  byDim[r.dim].cases++;
  byDim[r.dim].sumRecall += r.recall_pct;
  byDim[r.dim].sumPrec += r.precision_pct;
  byDim[r.dim].sumMs += r.ms;
  if (r.recall_pct === 100 && r.must_missing.length === 0) byDim[r.dim].perfect++;
  if (r.recall_pct < 90) byDim[r.dim].under90++;
}
const dimSummary = Object.entries(byDim).map(([dim, s]) => ({
  dim,
  cases: s.cases,
  avg_recall: +(s.sumRecall / s.cases).toFixed(2),
  avg_precision: +(s.sumPrec / s.cases).toFixed(2),
  avg_ms: +(s.sumMs / s.cases).toFixed(2),
  perfect_100: s.perfect,
  under_90: s.under90,
}));

const overallRecall = +(results.reduce((a, b) => a + b.recall_pct, 0) / results.length).toFixed(2);
const overallPrec = +(results.reduce((a, b) => a + b.precision_pct, 0) / results.length).toFixed(2);
const avgMs = +(results.reduce((a, b) => a + b.ms, 0) / results.length).toFixed(2);
const maxMs = Math.max(...results.map(r => r.ms));

const report = {
  generated_at: new Date().toISOString(),
  corpus_size: items.length,
  index_build_ms: indexMs,
  total_cases: results.length,
  macro_recall_pct: overallRecall,
  macro_precision_pct: overallPrec,
  avg_latency_ms: avgMs,
  max_latency_ms: maxMs,
  by_dimension: dimSummary,
  cases: results,
};
writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), 'utf8');

// Print readable summary
console.log(`=== Academic Search Recall Benchmark (${items.length} records, index=${indexMs}ms) ===`);
console.log(`Total cases: ${results.length} | Macro Recall: ${overallRecall}% | Macro Precision: ${overallPrec}% | Avg latency: ${avgMs}ms (Max: ${maxMs}ms)\n`);
console.log('--- By Dimension ---');
for (const d of dimSummary) {
  console.log(`${d.dim.padEnd(16)} | cases=${String(d.cases).padStart(2)} | recall=${String(d.avg_recall).padStart(6)}% | prec=${String(d.avg_precision).padStart(6)}% | 100%=${d.perfect_100}/${d.cases} | <90%=${d.under_90} | ${d.avg_ms}ms`);
}
console.log('\n--- Cases with Recall < 100% or Must-Hit Missing ---');
for (const r of results) {
  if (r.recall_pct < 100 || r.must_missing.length > 0) {
    console.log(`[${r.dim}] ${r.name}: recall=${r.recall_pct}% (${r.tp}/${r.gt_count}), pred=${r.pred_count}, prec=${r.precision_pct}%, ms=${r.ms} | must_miss=${JSON.stringify(r.must_missing)} | missed=${JSON.stringify(r.missed_samples)}`);
  }
}
