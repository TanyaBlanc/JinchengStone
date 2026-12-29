/* Read-only public browsing UI. No generated inscription text or false exact pins. */
const app = document.getElementById('app');
const SITE_VARIANT = 'public';
const IS_PUBLIC = SITE_VARIANT === 'public';
const PUBLIC_SITE_URL = 'https://jincheng-inscriptions-public.etherealfennel.chatgpt.site';
const counties = ['城区','泽州县','高平市','阳城县','陵川县','沁水县'];
const periods = ['隋及以前','唐','五代','北宋','金','蒙元','明','清','民国','当代','未详'];
const objectTypes = ['地面立碑','嵌壁刻石','一般碑碣（立嵌未详）','匾额楹联','墓志葬具','造像及造像碑','建筑构件','摩崖石刻','石雕与石质器物','经幢石塔','石窟','形制未详'];
const inscriptionTypes = ['寺庙宗教','诗文题咏与书画','墓葬哀祭','公共营建与记事','公牍规约','革命与烈士纪念','学校科举','德政旌表','纯图像或无字器物','诏敕制诰','宗族祠谱','残缺未详'];
const filters = {counties:new Set(),periods:new Set(),statuses:new Set(),precision:new Set(),objectTypes:new Set(),inscriptionTypes:new Set()};
function setMapDefaults() {
  filters.statuses.add('存在');
  filters.precision.add('具体地点');
  filters.precision.add('村级参考');
}
let db = null, adminSeats = null, map = null, mapLayers = [], mapLabels = [], mapViewport = null, mapKind = '', mapItems = [], raisedMarkerOrder = 0;
const pageSize=20;
let searchTerm = '', searchField = 'all', currentPage = 1, sortMode = 'relevance', resultView = 'list';
let mapStyle = '';
const baseStyles=[
  ['天地图','天地图矢量','vec'],['天地图影像','天地图影像','img'],
  ['OSM','OSM 标注','osm'],['relief','山地晕渲 · Mapterhorn','relief']
];
const pauseStorage='jincheng-tdt-pause';
let tdtPause={},retryTimer;
try{tdtPause=JSON.parse(localStorage.getItem(pauseStorage)||'{}')||{}}catch{}
function tdtPaused(){return tdtPause.until>Date.now()}
function defaultMapStyle(){return hasTdt()&&!tdtPaused()?'天地图':'OSM'}
function baseOptions(){
  const selected=mapStyle||defaultMapStyle();
  return baseStyles.map(([id,name,preview])=>{
    const blocked=id.startsWith('天地图')&&(tdtPaused()||(IS_PUBLIC&&!relayReady));
    const reason=blocked?(tdtPaused()&&tdtPause.daily?'额度已用尽':'暂不可用'):'';
    const label=reason?name+'（'+reason+'）':name;
    return `<button type="button" class="base-option" data-base="${id}" title="${label}" aria-label="${label}" aria-pressed="${selected===id}" ${blocked?'disabled':''}>
      <span class="base-preview"><img src="vendor/osm/preview-${preview}.webp" alt="" width="86" height="86"></span>
      <span>${id==='relief'?'山地晕渲<small>Mapterhorn</small>':name}${reason?`<small>${reason}</small>`:''}</span>
    </button>`;
  }).join('');
}
function refreshBaseOptions(){
  clearTimeout(retryTimer);
  const chooser=document.getElementById('base-style');
  if(chooser)chooser.innerHTML=baseOptions();
  if(tdtPaused())retryTimer=setTimeout(refreshBaseOptions,tdtPause.until-Date.now()+50);
  else if(document.getElementById('base-status')?.dataset.pause)baseNotice('');
}
function pauseTianditu(daily){
  const now=Date.now(),day=86400000;
  // Explicit quota reports last until the next Beijing calendar day.
  const until=daily?now+day-(now+8*3600000)%day:now+60000;
  tdtPause={until,daily};
  try{localStorage.setItem(pauseStorage,JSON.stringify(tdtPause))}catch{}
  if(mapKind==='full'||mapStyle.startsWith('天地图'))mapStyle='OSM';
  refreshBaseOptions();
  mountBasemap();
  tileLayer?.reserveLabels?.();
  const notice=document.getElementById('base-status');
  if(notice){
    notice.dataset.pause='1';
    notice.textContent=daily?'天地图额度已用尽，已切换至 OSM 标注。':'天地图暂不可用，已切换至 OSM 标注，1 分钟后可重试。';
  }
}
function baseChooser(){
  if(tdtPaused()&&(!mapStyle||mapStyle.startsWith('天地图')))mapStyle='OSM';
  return `<div class="map-tools" role="group" aria-label="地图工具">
    <button type="button" class="map-tool" id="legend-toggle" aria-label="图例" title="图例" aria-controls="map-legend" aria-expanded="false">${icon('legend')}</button>
    <div class="map-legend" id="map-legend" hidden>
      <span><i class="legend-dot"></i>具体地点</span><span><i class="legend-dot village"></i>村级参考</span>
      <span><i class="legend-dot town"></i>乡镇/区县参考</span><span><i class="legend-dot lost"></i>不存</span>
    </div>
    <button type="button" class="map-tool" id="layer-toggle" aria-label="图层" title="图层" aria-controls="base-style" aria-expanded="false">${icon('layers')}</button>
    <div id="base-style" role="group" aria-label="选择底图" hidden>${baseOptions()}</div>
  </div>
  ${IS_PUBLIC?'':'<button type="button" id="key-settings" title="设置天地图浏览器端 Key">天地图 Key</button>'}
  <div role="status" id="base-status"></div>`;
}
let mapCoordMode = 'current';
// Match the narrow search layout. Only reset the panel on entry or a breakpoint change.
const narrowSidebar = globalThis.matchMedia?.('(max-width: 760px)');
const sidebarState = {
  search:{collapsed:false,open:{}},
  map:{collapsed:false,open:{}}
};
let pendingTiandituStyle = '';
// Public maps only use the same-origin relay. Standalone review keys stay in this tab's memory.
let relayReady=false,reviewKey='';
function hasTdt(){return relayReady||(!IS_PUBLIC&&!!reviewKey)}
async function loadMapKey(){
  if(!IS_PUBLIC)return;
  try{localStorage.removeItem('jincheng-inscriptions-tianditu-key')}catch{}
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),3000);
  try{
    const response=await fetch('/__tdt/status',{cache:'no-store',signal:controller.signal,redirect:'error'});
    relayReady=response.ok&&(await response.json()).available===true;
  }catch{relayReady=false}
  finally{clearTimeout(timer)}
}
function tdtUrl(path,reviewUrl){
  if(IS_PUBLIC)return '/__tdt/'+path;
  return reviewUrl+'&tk='+encodeURIComponent(reviewKey);
}

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function chinesePunctuation(value){
  const source=String(value??'');
  let result='',doubleOpen=true,singleOpen=true;
  for(let i=0;i<source.length;i++){
    const c=source[i],previous=source[i-1]||'',next=source[i+1]||'';
    if(c==='.'&&next==='.'){
      while(source[i+1]==='.')i++;
      result+='……';
    }else if(c==='…'){
      while(source[i+1]==='…')i++;
      result+='……';
    }else if(c==='.'&&/[0-9]/.test(previous)&&/[0-9]/.test(next))result+='.';
    else if(c===','&&/[0-9]/.test(previous)&&/[0-9]/.test(next))result+=',';
    else if(c===':'&&/[0-9]/.test(previous)&&/[0-9]/.test(next))result+=':';
    else if(c==='"'){result+=doubleOpen?'“':'”';doubleOpen=!doubleOpen;}
    else if(c==="'"&&/[A-Za-z]/.test(previous)&&/[A-Za-z]/.test(next))result+="'";
    else if(c==="'"){result+=singleOpen?'‘':'’';singleOpen=!singleOpen;}
    else result+=({',':'，','.':'。',';':'；',':':'：','?':'？','!':'！','(':'（',')':'）','[':'〔',']':'〕','<':'《','>':'》','~':'～'}[c]??c);
  }
  return result;
}
const escDisplay = value => esc(chinesePunctuation(value));
const fmt = n => String(Number(n || 0));
const url = (path, query={}) => '#/' + path + (Object.keys(query).length ? '?' + new URLSearchParams(query) : '');
const param = () => new URLSearchParams((location.hash.split('?')[1] || ''));
const hasCoord = x => Number.isFinite(x.lon) && Number.isFinite(x.lat);
const hasOrigCoord = x => Number.isFinite(x.origLon) && Number.isFinite(x.origLat);
const hasDistinctOrigCoord = x => hasOrigCoord(x) && (!hasCoord(x) || Math.abs(x.origLon - x.lon) > 1e-6 || Math.abs(x.origLat - x.lat) > 1e-6);
const precisionGroup = x => x.precisionLevel || (!hasCoord(x) ? '未定位' : '村级参考');
const mapCoordinate = x => Number.isFinite(x.mapLon)&&Number.isFinite(x.mapLat)?[x.mapLat,x.mapLon]:[x.lat,x.lon];
const useOrigView = (x, mode='search') => mode==='map' && mapCoordMode==='original' && hasDistinctOrigCoord(x);
const activeCounty = (x, mode='search') => useOrigView(x, mode) ? (x.origCounty || x.county) : x.county;
const activeTown = (x, mode='search') => useOrigView(x, mode) ? (x.origTown || '') : (x.town || '');
const activeVillage = (x, mode='search') => useOrigView(x, mode) ? (x.origVillage || '') : (x.village || '');
const activePrecision = (x, mode='search') => useOrigView(x, mode) ? (x.origPrecisionLevel || '村级参考') : precisionGroup(x);
const activeCoordinate = (x, mode='search') => useOrigView(x, mode) ? [x.origLat, x.origLon] : mapCoordinate(x);
const activeHasCoord = (x, mode='search') => useOrigView(x, mode) ? hasOrigCoord(x) : hasCoord(x);
const activeRefLabel = (x, mode='search') => useOrigView(x, mode) ? (x.originalPlace || x.origVillage || x.referencePlace || '') : (x.referencePlace || x.site || x.place || '');
const villageIdentity = value => String(value||'').trim().replace(/村村+$/,'村');
const hasBody = x => (x.transcripts||[]).some(t=>Boolean(t.body?.trim()));
const coarse = x => precisionGroup(x) !== '具体地点';
const precisionOptions = ['具体地点','村级参考','乡镇参考','未定位'];
const titleTerms = x => [x.title,x.originalTitle,...(x.titleAliases||[])];
// One-to-one character mapping preserves offsets for highlighting the original text.
const epigraphicVariants={邨:'村',祐:'佑',竝:'并'};
const mergedVariants={...simplifiedChars,...epigraphicVariants};
const variantPattern=new RegExp('['+Object.keys(mergedVariants).join('')+']','g');
const normalizeChars = text => text.toLowerCase().replace(variantPattern,c=>mergedVariants[c]);
const normalizeTerm = value => normalizeChars(chinesePunctuation(value).trim());
const placeTerms = x => [x.place,x.county,x.town,x.village,x.site,x.temple,x.specificSpot||x.specific,x.originalPlace,x.storage,x.referencePlace];
// Recognize complete reign names in the recorded date before matching shorter names
// (e.g. 大中祥符 vs 大中, 元贞元年 vs 贞元). Allow free input for other dates.
const reignNames=[
  '皇兴 延兴 太和 景明 正始 永平 延昌 熙平 神龟 正光 孝昌 建义 永安 永熙 天平 兴和 武定 天保 乾明 河清 天统 武平 保定 建德',
  '开皇 仁寿 大业',
  '武德 贞观 永徽 显庆 龙朔 麟德 乾封 总章 咸亨 上元 仪凤 永隆 永淳 文明 垂拱 天授 圣历 久视 长安 万岁登封 万岁通天 神龙 景龙 景云 先天 开元 天宝 至德 乾元 宝应 广德 大历 建中 贞元 元和 长庆 宝历 大和 开成 会昌 大中 咸通 乾符 永昌 乾宁 天复 天祐',
  '乾化 贞明 同光 天成 清泰 天福 开运 乾祐 广顺 显德',
  '建隆 乾德 开宝 太平兴国 雍熙 端拱 淳化 至道 咸平 景德 大中祥符 天禧 乾兴 天圣 明道 景祐 宝元 康定 庆历 皇祐 至和 嘉祐 治平 熙宁 元丰 元祐 绍圣 元符 建中靖国 崇宁 大观 政和 重和 宣和 靖康 绍兴 乾道 嘉定 宝庆 淳祐 宝祐 咸淳',
  '天会 天眷 皇统 天德 正隆 大定 明昌 承安 泰和 大安 崇庆 兴定 正大 天兴',
  '中统 至元 元贞 大德 至大 皇庆 延祐 至治 泰定 致和 天历 至顺 元统 至正',
  '洪武 永乐 宣德 正统 景泰 天顺 成化 弘治 正德 嘉靖 隆庆 万历 泰昌 天启 崇祯',
  '顺治 康熙 雍正 乾隆 嘉庆 道光 咸丰 同治 光绪 宣统 洪宪 民国',
].join(' ').split(' ');
const reignLabels=new Map(reignNames.map(name=>[normalizeTerm(name),name]));
const reignPattern=new RegExp([...reignLabels.keys()].sort((a,b)=>b.length-a.length).join('|'),'g');
const placeNames={town:new Set(),village:new Set()};
// A complete name selects one unit. Shorter input can still match part of a name.
function matchesPlace(record,field,word){
  const value=record._index[field];
  return placeNames[field].has(word)?value===word:value.includes(word);
}
function resolveCounties(value){
  const selected=new Set();
  for(const part of value.split(/[、,，]/).map(normalizeTerm).filter(Boolean)){
    const matches=counties.filter(name=>name.includes(part));
    if(!matches.length)return null;
    matches.forEach(name=>selected.add(name));
  }
  return selected;
}
function indexRecord(x) {
  const join = parts=>parts.filter(hasValue).map(normalizeTerm).join('\0');
  const title=join(titleTerms(x));
  const place=join(placeTerms(x));
  const text=join([...(x.transcripts||[]).map(t=>t.body),x.collation?.text||x.collationText||'']);
  const intro=join([x.intro,...(x.transcripts||[]).map(t=>t.intro)]);
  const bib=join([...(x.bibliography||[]).flatMap(b=>[b.book,b.volume,b.sourceTitle,b.citation]),...(x.transcripts||[]).map(t=>t.book)]);
  const meta=join([x.id,x.monumentId,x.face,x.objectType,x.inscriptionType,x.dating,x.year,
    x.notBefore,x.notAfter,x.datingPrecision,x.material,x.condition,x.originalCounty,x.source,bib]);
  x._index={title,place,text,intro,town:normalizeTerm(x.town),village:normalizeTerm(x.village),
    reign:normalizeTerm(x.dating),all:[title,place,meta,intro,text].join('\0')};
  x._reigns=x._index.reign.match(reignPattern)||[];
  for(const field of ['town','village'])if(x._index[field])placeNames[field].add(x._index[field]);
}

// Keep field and transcript boundaries even when ignoring punctuation.
const ignored=/[\s\p{P}]/gu;
function fold(text) {
  return text.replace(ignored,'').replace(/[\uff01-\uff5e]/g,c=>String.fromCharCode(c.charCodeAt(0)-65248).toLowerCase());
}
function foldedField(x,field) {
  x._folded??={};
  return x._folded[field]??=fold(x._index[field]);
}

// Match a substring within one insertion, deletion, substitution or adjacent swap.
// After an exact prefix, only the suffix following the first difference needs checking.
function nearMatch(text,word) {
  const length=word.length;
  if(length<3||length>128)return null;
  if(/[\uD800-\uDFFF]/.test(word)) {
    // Use code points for rare characters outside the BMP, then restore the UTF-16 offsets.
    const letters=[...word];
    if(letters.length<3||letters.length>64)return null;
    const codes=new Map(letters.map((ch,i)=>[ch,String.fromCharCode(1+i)]));
    const encode=ch=>ch==='\0'?ch:codes.get(ch)||'~';
    const chars=[...text];
    const range=nearMatch(chars.map(encode).join(''),letters.map(encode).join(''));
    return range?.map(i=>chars.slice(0,i).join('').length)??null;
  }
  if(length>64)return null;
  for(let start=text.indexOf(word[0]);start>=0;start=text.indexOf(word[0],start+1)) {
    let i=1;
    while(i<length && text[start+i]===word[i])i++;
    const pos=start+i;
    if(text[pos]!=='\0' && pos<text.length) {
      if(text.startsWith(word.slice(i+1),pos+1))return [start,start+length];
      if(text[pos]===word[i+1] && text[pos+1]===word[i] && text.startsWith(word.slice(i+2),pos+2))return [start,start+length];
      if(text.startsWith(word.slice(i),pos+1))return [start,start+length+1];
    }
    if(text.startsWith(word.slice(i+1),pos))return [start,start+length-1];
  }
  const suffix=text.indexOf(word.slice(1));
  return suffix<0?null:[suffix,suffix+length-1];
}

const advancedLabels={title:'题名',text:'录文',exclude:'排除',place:'地点',town:'乡镇',village:'村',reign:'年号',from:'起始年',to:'截止年',hasText:'有录文',hasImage:'有图版'};
const preciseFields=['town','village','reign'];
let searchOptions={};
let searchTerms=[];
let excludedTerm='';
let matchScores=new Map();
function readOptions(params) {
  const options=params.get('fuzzy')==='0'?{fuzzy:'0'}:{};
  for(const key of Object.keys(advancedLabels)) {
    const value=String(params.get(key)||'').trim();
    if(!value)continue;
    if(['hasText','hasImage'].includes(key)&&value!=='1')continue;
    if(['from','to'].includes(key)&&!/^\d{1,4}$/.test(value))continue;
    options[key]=value;
  }
  return options;
}
function prepareSearch(options) {
  searchOptions=options;
  matchScores=new Map();
  excludedTerm=normalizeTerm(options.exclude);
  searchTerms=[[searchField,searchTerm],...['title','place','text',...preciseFields].map(key=>[key,options[key]])]
    .filter(([,value])=>value?.trim())
    .flatMap(([field,value])=>{
      const parts=preciseFields.includes(field)?[value.trim()]:value.trim().split(/\s+/).filter(Boolean);
      return parts.map(part=>{
        const word=normalizeTerm(part);
        return {field,word,loose:options.fuzzy!=='0'&&!preciseFields.includes(field)?fold(word):''};
      });
    });
}
function evaluateRecord(x) {
  const opts=searchOptions;
  if((opts.hasText||searchField==='text')&&!hasBody(x))return -1;
  if(opts.hasImage&&!x.images?.length)return -1;
  if(opts.from||opts.to) {
    const low=hasValue(x.year)?x.year:x.notBefore;
    const high=hasValue(x.year)?x.year:x.notAfter;
    if(!hasValue(low)&&!hasValue(high))return -1;
    if(opts.from&&hasValue(high)&&+high<+opts.from)return -1;
    if(opts.to&&hasValue(low)&&+low>+opts.to)return -1;
  }
  if(excludedTerm&&x._index.all.includes(excludedTerm))return -1;
  let grade=3, titleHit=0;
  for(const {field,word,loose} of searchTerms) {
    if(field==='town'||field==='village'){
      if(!matchesPlace(x,field,word))return -1;
      continue;
    }
    if(field==='reign'&&reignLabels.has(word)){
      if(!x._reigns.includes(word))return -1;
      continue;
    }
    if(x._index[field].includes(word)) {
      if((field==='all'||field==='title')&&x._index.title.includes(word))titleHit=1;
      continue;
    }
    if(!loose)return -1;
    const text=foldedField(x,field);
    if(text.includes(loose))grade=Math.min(grade,2);
    else if(nearMatch(text,loose))grade=1;
    else return -1;
    if(field==='title'||(field==='all'&&findFolded(foldedField(x,'title'),loose)))titleHit=1;
  }
  return grade*2+titleHit;
}
function relevant(x) {
  if(!matchScores.has(x))matchScores.set(x,evaluateRecord(x));
  return matchScores.get(x)>=0;
}
function findFolded(text,word) {
  const start=text.indexOf(word);
  return start>=0?[start,start+word.length]:nearMatch(text,word);
}
// Map the folded hit back to the original characters, including any punctuation.
function displayHit(text,term) {
  const lower=normalizeChars(text);
  const pos=lower.indexOf(term.word);
  if(pos>=0)return [pos,pos+term.word.length];
  if(!term.loose)return null;
  const hit=findFolded(fold(lower),term.loose);
  if(!hit)return null;
  const positions=[];
  for(const m of lower.matchAll(/[^\s\p{P}]/gu)){
    positions.push(m.index);
    if(m[0].length===2)positions.push(m.index+1);
  }
  return [positions[hit[0]],positions[hit[1]-1]+1];
}
function matchesFilters(x, mode='search', exclude='', selection=filters) {
  const statuses=selection.statuses;
  const prec=selection.precision;
  if (exclude!=='counties' && selection.counties.size && !selection.counties.has(activeCounty(x, mode))) return false;
  if (exclude!=='periods' && selection.periods.size && !selection.periods.has(x.period)) return false;
  if (exclude!=='objectTypes' && selection.objectTypes.size && !selection.objectTypes.has(x.objectType)) return false;
  if (exclude!=='inscriptionTypes' && selection.inscriptionTypes.size && !selection.inscriptionTypes.has(x.inscriptionType)) return false;
  if (exclude!=='statuses' && statuses.size && !statuses.has(x.status)) return false;
  if (exclude!=='precision' && prec.size && !prec.has(activePrecision(x, mode))) return false;
  return true;
}
const filtered = (mode='search') => db.items.filter(x => relevant(x) && matchesFilters(x, mode));
const hasValue = v => v !== '' && v !== null && v !== undefined;
function formattedYearRange(x) {
  if (hasValue(x.year)) return `${x.year} 年`;
  if (hasValue(x.notBefore) && hasValue(x.notAfter)) {
    return String(x.notBefore) === String(x.notAfter) ? `${x.notBefore} 年` : `${x.notBefore}–${x.notAfter} 年`;
  }
  if (hasValue(x.notBefore)) return `${x.notBefore} 年以后`;
  if (hasValue(x.notAfter)) return `${x.notAfter} 年以前`;
  return '';
}
const exactDate = x => [x.dating, formattedYearRange(x)].filter(Boolean).join(' · ') || '年代未详';
function formatMaterial(x) {
  if (!x.material) return '';
  if (x.materialRaw && x.materialRaw !== x.material && !x.material.includes(x.materialRaw)) {
    return `${x.material}（原录：${x.materialRaw}）`;
  }
  return x.material;
}
function formatCondition(x) {
  if (!x.condition) return '';
  if (x.conditionRaw && x.conditionRaw !== x.condition) {
    return `${x.condition}（原录：${x.conditionRaw}）`;
  }
  return x.condition;
}
function formatStructuredSize(x) {
  const parts = [];
  if (hasValue(x.heightCm)) {
    if (x.heightType === '长（横式/卧式主体）') parts.push(`长 ${x.heightCm} cm（横式/卧式）`);
    else parts.push(`${x.heightType || '高'} ${x.heightCm} cm`);
  }
  if (hasValue(x.widthCm)) parts.push(`宽 ${x.widthCm} cm`);
  if (hasValue(x.depthCm)) parts.push(`厚 ${x.depthCm} cm`);
  return parts.join('、');
}
const relatedFaces = x => (db && x.monumentId) ? db.items.filter(v => v.monumentId === x.monumentId && v.id !== x.id) : [];
function relatedEntries(x) {
  if (!db || !Array.isArray(x.relations) || !x.relations.length) return [];
  const byId = new Map(db.items.map(v => [v.id, v]));
  return x.relations.map(rel => {
    const item = byId.get(rel.id);
    return item ? { ...rel, item } : null;
  }).filter(Boolean);
}
function recordLink(x){
  const query=searchParams().toString();
  return url(`entry/${encodeURIComponent(x.id)}`)+(query?'?'+query:'');
}

function header(active='') {
  return `<header class="site-header ${active}-header"><a class="brand" href="#/" aria-label="晋城石刻首页"><img class="brand-logo" src="favicon.svg?v=8dcb681baa7d" alt=""><span class="brand-name">晋城石刻</span></a>${IS_PUBLIC?'<span class="site-variant">公开展示版</span>':`<a class="site-variant review-variant" href="${PUBLIC_SITE_URL}" target="_blank" rel="noopener noreferrer" title="打开公开展示版">审核版</a>`}${active==='home'||active==='search'?'':`<form role="search" class="header-search" id="header-search"><input type="search" name="q" value="${esc(searchTerm)}" placeholder="搜索碑名或地点" aria-label="搜索碑名或地点"><button aria-label="检索">${icon('search')}</button></form>`}<button class="mobile-menu" id="menu-toggle" aria-label="展开导航" aria-expanded="false">菜单</button><nav class="site-nav" id="site-nav" aria-label="主导航"><a href="${active==='map'?esc(searchUrl()):'#/search'}" class="${active==='search'?'active':''}">碑刻检索</a><a href="${active==='search'?esc(mapUrl()):'#/map'}" class="${active==='map'?'active':''}">地图浏览</a><a href="#/about" class="${active==='about'?'active':''}">关于数据库</a></nav></header>`;
}

const iconPaths = {
  layers:'<path d="M2 8l10-5 10 5-10 5Z" fill="currentColor" fill-opacity=".09"/><path d="m2 12 10 5 10-5M2 16l10 5 10-5"/>',
  legend:'<circle stroke="none" cx="4.5" cy="4.7" r="2.65" fill="#a51c12"/><circle stroke="none" cx="4.5" cy="12" r="2.65" fill="#2c6e63"/><circle stroke="none" cx="4.5" cy="19.3" r="2.65" fill="#617480"/><path d="M11 4.7H22M11 12H20M11 19.3H22" stroke-width="2"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  map: '<path d="m3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2zM9 3v15m6-12v15"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  external: '<path d="M14 4h6v6m0-6L10 14m0-9H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5"/>',
  expand: '<path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/>',
  shrink: '<path d="M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6"/>',
  close: '<path d="m5 5 14 14M19 5 5 19"/>',
  next: '<path d="m9 5 7 7-7 7"/>'
};
function icon(name) {
  return `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${iconPaths[name]}</svg>`;
}

const searchHints = {all:'碑名、地点或录文',title:'输入碑刻题名',place:'输入地点或寺院',text:'输入录文关键词'};
const searchFields = {all:'全部字段', title:'碑刻题名', place:'地点', text:'录文'};
function fieldOptions(field) {
  return Object.entries(searchFields).map(([key,label])=>
    `<option value="${key}" ${field===key?'selected':''}>${label}</option>`).join('');
}
const fuzzyHelp='默认匹配繁简字。模糊搜索忽略标点和空格，3 至 64 字可容许一处错字、多字、漏字或相邻字颠倒。';
function suggestionOptions(values) {
  return values.map(value=>`<option value="${esc(value)}"></option>`).join('');
}
function fuzzyControl(checked) {
  return `<label class="fuzzy-switch" title="${fuzzyHelp}"><input type="checkbox" name="fuzzy" value="1" ${checked?'checked':''}>模糊搜索</label>`;
}
function searchForm(onHome=false) {
  const field=onHome?'all':searchField;
  return `<form role="search" class="catalog-search" id="${onHome?'hero-search':'results-search'}">
    <select name="field" aria-label="检索范围">${fieldOptions(field)}</select>
    <input type="search" name="q" value="${onHome?'':esc(searchTerm)}" placeholder="${searchHints[field]}" aria-label="检索关键词">
    <div class="search-tools">
      <button type="button" id="open-advanced" aria-haspopup="dialog" aria-controls="advanced-search">
        <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2 7h5m5 0h10M2 17h11m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/></svg>高级搜索</button>
    </div>
    <button class="red-button" type="submit" aria-label="检索" title="检索">${icon('search')}</button>
  </form>
  <dialog id="advanced-search" aria-labelledby="advanced-heading">
    <form id="advanced-form">
      <header><h2 id="advanced-heading">高级搜索</h2><button type="button" id="dismiss-advanced" aria-label="关闭">${icon('close')}</button></header>
      <div class="advanced-body">
        <p>默认匹配繁简字，已填条件须同时满足。</p>
        <div class="advanced-keyword">
          <select name="field" aria-label="关键词范围">${fieldOptions('all')}</select>
          <input type="search" name="q" aria-label="关键词" placeholder="关键词">
        </div>
        <div class="advanced-grid">
          <label>碑刻题名<input name="title" placeholder="如 重修"></label>
          <label>录文包含<input name="text" placeholder="碑文中的字句"></label>
          <label>排除词<input name="exclude" placeholder="从全部字段排除"></label>
          <label>地点<input name="place" placeholder="如 青莲寺"></label>
          <div class="location-fields">
            <label>县区<input type="search" name="county" list="county-options" placeholder="不限" autocomplete="off"></label>
            <label>乡镇<input type="search" name="town" list="town-options" placeholder="如 金村镇" autocomplete="off"></label>
            <label>村<input type="search" name="village" list="village-options" placeholder="如 寺南庄村" autocomplete="off"></label>
          </div>
          <label>朝代<select name="period">
            <option value="">不限</option>
            ${filters.periods.size>1?`<option value="multiple">${[...filters.periods].join('、')}</option>`:''}
            ${periods.map(period=>`<option>${period}</option>`).join('')}
          </select></label>
          <label>年号<input name="reign" list="reign-options" placeholder="如 康熙" autocomplete="off"></label>
        </div>
        <datalist id="county-options">${suggestionOptions(counties)}</datalist>
        <datalist id="town-options"></datalist>
        <datalist id="village-options"></datalist>
        <datalist id="reign-options"></datalist>
        <fieldset><legend>公元年份</legend>
          <div class="year-range">
            <input name="from" type="number" inputmode="numeric" min="1" max="9999" aria-label="起始年" placeholder="起始年">
            至
            <input name="to" type="number" inputmode="numeric" min="1" max="9999" aria-label="截止年" placeholder="截止年">
          </div>
          <p>起止年可只填一项，年代与所填范围有交集即可。</p>
        </fieldset>
        <div class="advanced-switches">
          <label><input type="checkbox" name="hasText" value="1">有录文</label>
          <label><input type="checkbox" name="hasImage" value="1">有图版</label>
          ${fuzzyControl(true)}
        </div>
        <p>模糊搜索适用于关键词、题名、录文和地点，3 至 64 字可容许一处差错。</p>
      </div>
      <footer><button type="button" class="filter-reset" id="clear-advanced">重置条件</button><button class="red-button">检索</button></footer>
    </form>
  </dialog>`;
}

function bindSearchForm(main) {
  const dialog=document.getElementById('advanced-search');
  const advanced=dialog.querySelector('form');
  const f=advanced.elements;
  const selection=main.id==='hero-search'?{}:filters;
  const submit=(form,options,selected=selection)=>{
    const {q,field}=form.elements;
    goSearch(searchUrl(q.value.trim(),field.value,selected,1,options));
  };
  const placeOptions=(items,key)=>suggestionOptions([...new Set(items.map(x=>x[key]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh')));
  let countyRows=[];
  function updateTowns(prune=false){
    const selected=resolveCounties(f.county.value);
    f.county.setCustomValidity(selected?'':'请输入晋城的县区名称，或从列表中选择');
    countyRows=selected?db.items.filter(x=>!selected.size||selected.has(x.county)):[];
    f.town.list.innerHTML=placeOptions(countyRows,'town');
    const town=normalizeTerm(f.town.value);
    if(prune&&selected&&town&&!countyRows.some(x=>matchesPlace(x,'town',town)))f.town.value='';
    updateVillages(prune&&!!selected);
  }
  function updateVillages(prune=false){
    const town=normalizeTerm(f.town.value);
    const rows=town?countyRows.filter(x=>matchesPlace(x,'town',town)):countyRows;
    f.village.list.innerHTML=placeOptions(rows,'village');
    const village=normalizeTerm(f.village.value);
    if(prune&&village&&!rows.some(x=>matchesPlace(x,'village',village)))f.village.value='';
  }
  function selectedPeriods(){
    const period=f.period.value;
    return period==='multiple'?filters.periods:new Set(period?[period]:[]);
  }
  function updateReigns(){
    const selected=selectedPeriods();
    const available=new Set(db.items.filter(x=>!selected.size||selected.has(x.period)).flatMap(x=>x._reigns));
    f.reign.list.innerHTML=suggestionOptions(reignNames.filter(name=>available.has(normalizeTerm(name))));
  }
  f.county.oninput=e=>updateTowns(!e.isComposing);
  f.town.oninput=e=>updateVillages(!e.isComposing);
  f.period.onchange=updateReigns;
  main.elements.field.onchange=()=>{main.elements.q.placeholder=searchHints[main.elements.field.value];};
  main.onsubmit=e=>{
    e.preventDefault();
    submit(main,{...searchOptions,fuzzy:undefined});
  };
  document.getElementById('open-advanced').onclick=()=>{
    advanced.reset();
    f.to.setCustomValidity('');
    for(const [key,value] of Object.entries(searchOptions)){
      if(f[key].type==='checkbox')f[key].checked=value==='1';
      else f[key].value=value;
    }
    for(const key of ['q','field'])f[key].value=main.elements[key].value;
    f.period.value=filters.periods.size>1?'multiple':[...filters.periods][0]||'';
    f.county.value=[...filters.counties].join('、');
    updateTowns();
    updateReigns();
    dialog.showModal();
    dialog.querySelector('.advanced-body').scrollTop=0;
    f.q.focus();
  };
  document.getElementById('dismiss-advanced').onclick=()=>dialog.close();
  document.getElementById('clear-advanced').onclick=()=>{
    advanced.reset();f.to.setCustomValidity('');
    updateTowns();
    updateReigns();
    dialog.querySelector('.advanced-body').scrollTop=0;
    f.q.focus();
  };
  advanced.oninput=()=>f.to.setCustomValidity('');
  advanced.onsubmit=e=>{
    e.preventDefault();
    if(f.from.valueAsNumber>f.to.valueAsNumber){
      f.to.setCustomValidity('截止年不能早于起始年');
      f.to.reportValidity();
      return;
    }
    dialog.close();
    const data=new FormData(advanced);
    if(!f.fuzzy.checked)data.set('fuzzy','0');
    submit(advanced,readOptions(data),{
      ...selection,counties:resolveCounties(f.county.value),periods:selectedPeriods()
    });
  };
}
function newEntryLink(term=''){
  if(!IS_PUBLIC||location.host!=='127.0.0.1:8876')return '';
  return `<a class="new-link" href="#/new?q=${encodeURIComponent(term)}">＋ 新增石刻</a>`;
}
function home() {
  return `${header('home')}<main class="home">
    <section class="hero">
      <h1>晋城石刻</h1>
      ${searchForm(true)}
      <a class="browse-all" href="#/search">共收录 ${fmt(db.total)} 条碑刻，<span>查看全部</span>${icon('next')}</a>
      <nav class="county-links" aria-label="按县区浏览">
        ${counties.map(c=>`<a href="${url('search',{county:c})}">${esc(c)} <small>${fmt(db.counties[c])}</small></a>`).join('')}
      </nav>
      ${newEntryLink()}
    </section>
  </main>`;
}

function filterCheck(group, value, count, selected=filters[group]) {
  return `<div class="check-line"><label><input type="checkbox" data-filter="${group}" value="${esc(value)}" ${selected.has(value)?'checked':''}><span>${esc(value)}</span></label><small>${fmt(count)}</small></div>`;
}
// Each group's counts include the other groups' selections.
function facetCounts(base,group,get,mode,selection) {
  const counts = new Map();
  for(const x of base) {
    if(!matchesFilters(x,mode,group,selection))continue;
    const value=get(x);
    counts.set(value,(counts.get(value)||0)+1);
  }
  return value=>counts.get(value)||0;
}
function filterSidebar(mode,base) {
  const {collapsed,open}=sidebarState[mode];
  const selected=filters;
  const action=collapsed?'展开筛选':'收起筛选';
  const section=(group,title,content,initial,count=0)=>`
    <details class="filter-group filter-collapse" data-group="${group}" ${(open[group]??initial)?'open':''}>
      <summary><span>${title}${count?` <small>已选 ${count}</small>`:''}</span></summary>
      ${content}
    </details>`;
  let position='';
  if(mode==='map') {
    const relocCount=base.filter(x=>matchesFilters(x,'map')&&hasDistinctOrigCoord(x)).length;
    position=section('coordMode','位置视角',`
      <div class="coord-mode-row">
        <div class="coord-mode-switch" role="group" aria-label="位置视角">
          ${[['current','现存地'],['original','原址']].map(([key,label])=>`
            <button type="button" data-coord-mode="${key}" aria-pressed="${mapCoordMode===key}" class="${mapCoordMode===key?'selected':''}">${label}</button>`).join('')}
        </div>
        <span class="coord-reloc-count" title="当前筛选条件下有移藏／原址双坐标的碑刻条目数">移藏碑 <strong>${fmt(relocCount)}</strong></span>
      </div>`,true);
  }
  const groups=facets.map(([group,,title,values,get])=>{
    const count=facetCounts(base,group,x=>get(x,mode),mode,selected);
    const lines=values.map(value=>filterCheck(group,value,count(value),selected[group])).join('');
    const mapDefault=mode==='map'&&(group==='statuses'||group==='precision');
    const initial=group==='counties'||(!mapDefault&&selected[group].size>0);
    return section(group,title,`<div class="filter-options">${lines}</div>`,initial,selected[group].size);
  }).join('');
  return `<div class="sidebar-wrap ${mode}-sidebar-wrap ${collapsed?'collapsed':''}" id="${mode}-sidebar-wrap" data-sidebar="${mode}">
    <aside class="filters ${mode}-sidebar" id="${mode}-sidebar" aria-labelledby="filter-heading" ${collapsed?'inert':''}>
      <div class="filter-head"><h2 id="filter-heading">筛选</h2><button type="button" class="filter-reset" id="clear-filters">清除筛选</button></div>
      ${groups}${position}
    </aside>
    <button type="button" class="sidebar-toggle ${mode}-sidebar-toggle" id="${mode}-sidebar-toggle"
      aria-controls="${mode}-sidebar" aria-label="${action}" title="${action}" aria-expanded="${!collapsed}">${collapsed?'›':'‹'}</button>
  </div>`;
}

function setSidebarCollapsed(wrap,collapsed) {
  const mode=wrap.dataset.sidebar;
  sidebarState[mode].collapsed=collapsed;
  const button=wrap.querySelector('.sidebar-toggle');
  wrap.classList.toggle('collapsed',collapsed);
  wrap.querySelector('.filters').inert=collapsed;
  button.textContent=collapsed?'›':'‹';
  button.title=collapsed?'展开筛选':'收起筛选';
  button.setAttribute('aria-expanded',String(!collapsed));
  button.setAttribute('aria-label',button.title);
  if(mode==='search')map?.invalidateSize();
}
narrowSidebar?.addEventListener('change',event=>{
  const wrap=document.querySelector('[data-sidebar]');
  if(wrap)setSidebarCollapsed(wrap,event.matches);
});

function bindSidebar(wrap) {
  const mode=wrap.dataset.sidebar;
  const state=sidebarState[mode];
  wrap.querySelector('.sidebar-toggle').onclick=()=>{
    setSidebarCollapsed(wrap,!state.collapsed);
  };
  wrap.querySelectorAll('details').forEach(el=>{
    el.ontoggle=()=>{if(el.isConnected)state.open[el.dataset.group]=el.open;};
  });
  function refresh() {
    if(mode==='search')goSearch(searchUrl());
    else {
      history.replaceState(null,'',mapUrl());
      currentPage=1;
      render();
    }
  }
  wrap.onchange=event=>{
    const input=event.target;
    if(!input.dataset.filter)return;
    const set=filters[input.dataset.filter];
    if(input.checked)set.add(input.value);
    else set.delete(input.value);
    refresh();
  };
  wrap.querySelector('#clear-filters').onclick=()=>{
    Object.values(filters).forEach(s=>s.clear());
    if(mode==='map'){
      mapCoordMode='current';
      setMapDefaults();
    }
    refresh();
  };
  wrap.querySelectorAll('[data-coord-mode]').forEach(b=>b.onclick=()=>{
    if(mapCoordMode===b.dataset.coordMode)return;
    mapCoordMode=b.dataset.coordMode;
    render();
  });
}

function sortYear(x, desc=false) {
  const v = desc ? (hasValue(x.year) ? x.year : (hasValue(x.notAfter) ? x.notAfter : x.notBefore)) : (hasValue(x.year) ? x.year : (hasValue(x.notBefore) ? x.notBefore : x.notAfter));
  const n = Number(v);
  return Number.isFinite(n) && hasValue(v) ? n : (desc ? -9999 : 9999);
}
function sortItems(items) {
  const list = [...items];
  if (sortMode==='year-asc') list.sort((a,b)=>sortYear(a,false)-sortYear(b,false));
  if (sortMode==='year-desc') list.sort((a,b)=>sortYear(b,true)-sortYear(a,true));
  if (sortMode==='title') list.sort((a,b)=>a.title.localeCompare(b.title,'zh'));
  if (sortMode==='relevance'&&searchTerms.length)list.sort((a,b)=>matchScores.get(b)-matchScores.get(a));
  return list;
}
function marked(text,hit) {
  if(!hit)return esc(text);
  const [start,end]=hit;
  return esc(text.slice(0,start))+'<mark>'+esc(text.slice(start,end))+'</mark>'+esc(text.slice(end));
}
function highlight(value,field) {
  const text=chinesePunctuation(value);
  for(const term of searchTerms) {
    const displayField=['town','village'].includes(term.field)?'place':term.field;
    if(displayField!=='all'&&displayField!==field)continue;
    const hit=displayHit(text,term);
    if(hit)return marked(text,hit);
  }
  return esc(text);
}
function excerptFor(x) {
  for(const term of searchTerms) {
    if(term.field!=='text'&&term.field!=='all')continue;
    if(term.field==='all'&&x._index.title.includes(term.word)&&!x._index.text.includes(term.word)&&!x._index.intro.includes(term.word))continue;
    for(const transcript of x.transcripts||[]) {
      const text=chinesePunctuation(transcript.body);
      const hit=displayHit(text,term);
      if(!hit)continue;
      const start=Math.max(0,hit[0]-28),end=hit[1]+55;
      return (start?'…':'')+marked(text.slice(start,end),[hit[0]-start,hit[1]-start])+(end<text.length?'…':'');
    }
    if(term.field==='all'&&x.intro) {
      const text=chinesePunctuation(x.intro);
      const hit=displayHit(text,term);
      if(hit) {
        const start=Math.max(0,hit[0]-28),end=hit[1]+55;
        return (start?'…':'')+marked(text.slice(start,end),[hit[0]-start,hit[1]-start])+(end<text.length?'…':'');
      }
    }
  }
  return '';
}
function card(x) {
  const excerpt=excerptFor(x);
  const thumb = x.images?.[0]?.path;
  const place = x.referencePlace || x.village || x.town || x.place || '';
  const location = place.startsWith(x.county) ? place : [x.county,place].filter(Boolean).join(' · ');
  const facts = [exactDate(x),location,x.status].filter(Boolean);
  const types = [x.objectType,x.inscriptionType].filter(Boolean);
  return `<article class="result-card">
    ${thumb?`<img class="result-thumb" loading="lazy" alt="" src="${esc(thumb)}">`:`<span class="result-id">${esc(x.id)}</span>`}
    <div class="result-copy">
      <h2><a target="_blank" rel="noopener" href="${esc(recordLink(x))}">${highlight(x.title||'无题名碑刻','title')}</a></h2>
      <div class="result-meta">${facts.map((v,i)=>`<span>${highlight(v,['reign','place','status'][i])}</span>`).join('')}</div>
      ${excerpt?`<p class="result-excerpt">${excerpt}</p>`:''}
    </div>
    <div class="result-type">${escDisplay(types.join(' · '))}<small>${[precisionGroup(x),hasBody(x)?'有录文':''].filter(Boolean).map(esc).join(' · ')}</small></div>
    ${icon('next')}
  </article>`;
}

const facets = [
  ['counties','county','县区',counties,activeCounty],
  ['periods','period','朝代',periods,x=>x.period],
  ['objectTypes','objectType','形制类别',objectTypes,x=>x.objectType],
  ['inscriptionTypes','inscriptionType','题材类别',inscriptionTypes,x=>x.inscriptionType],
  ['statuses','status','存佚状态',['存在','不存','未知'],x=>x.status],
  ['precision','precision','定位精度',precisionOptions,activePrecision]
];
const sortOptions = {relevance:'相关度排序','year-asc':'年代从早到晚','year-desc':'年代从晚到早',title:'题名排序'};
function searchParams(q=searchTerm,field=searchField,selection=filters,page=1,options=searchOptions) {
  const params = new URLSearchParams();
  if(q)params.set('q',q);
  if(field!=='all')params.set('field',field);
  for(const [group,key] of facets)selection[group]?.forEach(value=>params.append(key,value));
  for(const [key,value] of Object.entries(options))if(value)params.set(key,value);
  if(sortMode!=='relevance')params.set('sort',sortMode);
  if(page>1)params.set('page',page);
  return params;
}
function mapUrl() {
  const params=searchParams();
  // Explicit empty selections must survive navigation to a map with defaults.
  params.set('linked','1');
  return '#/map?'+params;
}
function searchUrl(...args) {
  const params=searchParams(...args);
  return '#/search'+(params.size?'?'+params:'');
}
function goSearch(target) {
  currentPage=1;
  if(location.hash===target)render();
  else location.hash=target;
  window.scrollTo(0,0);
}

function pagination(total,compact=false) {
  const last=Math.ceil(total/pageSize);
  if(last<2)return '';
  const link=(n,text,rel='')=>{
    if(n<1||n>last)return `<span aria-disabled="true">${text}</span>`;
    if(n===currentPage)return `<span aria-current="page">${text}</span>`;
    return `<a href="${esc(searchUrl(searchTerm,searchField,filters,n))}" ${rel?'rel="'+rel+'"':''}>${text}</a>`;
  };
  if(compact) {
    const step=(n,label,glyph)=>n<1||n>last
      ? `<span aria-disabled="true" aria-label="${label}">${glyph}</span>`
      : `<a href="${esc(searchUrl(searchTerm,searchField,filters,n))}" aria-label="${label}" title="${label}">${glyph}</a>`;
    return `<nav class="top-pages" aria-label="顶部翻页">
      ${step(currentPage-1,'上一页','‹')}
      <form id="top-jump" class="page-jump-form">
        <input type="number" name="targetPage" aria-label="页码，共 ${last} 页，按回车跳转" title="输入页码后按回车跳转" inputmode="numeric" enterkeyhint="go" required min="1" max="${last}" value="${currentPage}">
        <span>/ ${last}</span>
      </form>
      ${step(currentPage+1,'下一页','›')}
    </nav>`;
  }
  const start=Math.max(2,Math.min(currentPage-1,last-3));
  const numbers=[link(1,1)];
  if(start>2)numbers.push('…');
  for(let n=start;n<last&&n<start+3;n++)numbers.push(link(n,n));
  if(start+3<last)numbers.push('…');
  numbers.push(link(last,last));
  return `<nav class="pagination" aria-label="检索结果翻页">
    ${link(currentPage-1,'上一页','prev')}
    <div class="page-numbers">${numbers.join('')}</div>
    ${link(currentPage+1,'下一页','next')}
    <form id="page-jump" class="page-jump-form">
      <input type="number" name="targetPage" aria-label="页码" inputmode="numeric" required min="1" max="${last}" value="${currentPage}">
      <span>/ ${last} 页</span><button>跳转</button>
    </form>
  </nav>`;
}

function results(items,base,pageItems) {
  const selected = facets.flatMap(([group])=>[...filters[group]].map(value=>{
    const remaining=new Set(filters[group]);
    remaining.delete(value);
    return `<a href="${esc(searchUrl(searchTerm,searchField,{...filters,[group]:remaining}))}" aria-label="移除${esc(value)}">${esc(value)}${icon('close')}</a>`;
  }));
  for(const [key,label] of Object.entries(advancedLabels)) {
    if(!searchOptions[key])continue;
    const text=key.startsWith('has')?label:label+' · '+searchOptions[key];
    const target=searchUrl(searchTerm,searchField,filters,1,{...searchOptions,[key]:''});
    selected.push(`<a href="${esc(target)}" aria-label="移除${esc(text)}">${esc(text)}${icon('close')}</a>`);
  }
  const clear=esc(searchUrl(searchTerm,searchField,{},1,{fuzzy:searchOptions.fuzzy}));
  return `${header('search')}<main class="search-page ${resultView}">
    ${filterSidebar('search',base)}
    <div class="search-content">
    ${searchForm()}
    <div class="result-toolbar">
      <h1>共 <strong>${fmt(items.length)}</strong> 条<span>结果</span></h1>
      ${items.length?newEntryLink(searchTerm):''}
      ${pagination(items.length,true)}
      <select class="sort-select" id="sort-select" aria-label="排序">${Object.entries(sortOptions).map(([key,label])=>
        `<option value="${key}" ${sortMode===key?'selected':''}>${label}</option>`).join('')}</select>
      <button id="toggle-map" aria-expanded="${resultView!=='list'}" aria-controls="result-map-panel">${icon('map')}地图</button>
    </div>
    ${selected.length?`<div class="applied-filters">${selected.join('')}${selected.length>1?`<a href="${clear}">清除全部</a>`:''}</div>`:''}
    <div class="result-layout">
      <div class="results-main">
        <div class="result-list">${items.length?pageItems.map(card).join(''):`
          <div class="empty-state">没有符合条件的碑刻。${selected.length?`<a href="${clear}">清除筛选</a>`:'请尝试其他关键词。'}${newEntryLink(searchTerm)}</div>`}</div>
        ${pagination(items.length)}
      </div>
      <aside id="result-map-panel" aria-label="检索结果地图">
        <div id="result-map" class="results-map"></div>
        <div class="result-map-actions">
          <button type="button" id="fit-result-map" title="显示本页全部条目" aria-label="显示本页全部条目">${icon('expand')}</button>
          <a href="${esc(mapUrl())}" title="前往地图浏览" aria-label="前往地图浏览">${icon('external')}</a>
        </div>
      </aside>
    </div>
    </div>
  </main>`;
}

function syncSearchSidebar() {
  const wrap=document.getElementById('search-sidebar-wrap');
  if(!wrap)return;
  const banner=document.querySelector('.site-header');
  const distance=Math.min(banner.offsetHeight,Math.max(0,window.scrollY));
  wrap.style.setProperty('--scrolled',distance+'px');
}

function applySearch(params) {
  sortMode=Object.hasOwn(sortOptions,params.get('sort'))?params.get('sort'):'relevance';
  searchTerm=params.get('q')||'';
  searchField=Object.hasOwn(searchFields,params.get('field'))?params.get('field'):'all';
  prepareSearch(readOptions(params));
  for(const [group,key,,values] of facets) {
    filters[group].clear();
    for(const value of params.getAll(key))if(values.includes(value))filters[group].add(value);
  }
}
function renderSearch(params) {
  applySearch(params);
  const base=db.items.filter(relevant);
  const items=sortItems(base.filter(x=>matchesFilters(x)));
  entryOrder={query:searchParams().toString(),items};
  const requested=Number(params.get('page'));
  const last=Math.max(1,Math.ceil(items.length/pageSize));
  currentPage=Number.isSafeInteger(requested)?Math.max(1,Math.min(requested,last)):1;
  if(params.has('page')&&requested!==currentPage)history.replaceState(null,'',searchUrl(searchTerm,searchField,filters,currentPage));
  if(!items.length)resultView='list';
  const start=(currentPage-1)*pageSize;
  const pageItems=items.slice(start,start+pageSize);
  app.innerHTML=results(items,base,pageItems);
  bindCommon();
  syncSearchSidebar();
  const page=document.querySelector('.search-page');
  const toggle=document.getElementById('toggle-map');
  function setView(view) {
    resultView=view;
    page.className='search-page '+view;
    toggle.setAttribute('aria-expanded',String(view!=='list'));
    toggle.innerHTML=view==='list'?icon('map')+'地图':icon('close')+'地图';
    if(view==='list') {
      if(map)cleanupMap();
    }else if(!map)setupMap('result-map',pageItems,'result');
    else map.invalidateSize();
  }
  document.getElementById('fit-result-map').onclick=()=>{
    if(!map)return;
    map.stop().closePopup();
    fitResultPage();
  };
  toggle.disabled=!items.length;
  toggle.onclick=()=>setView(resultView==='list'?'split':'list');
  setView(resultView);
  page.querySelectorAll('.page-jump-form').forEach(form=>{
    const input=form.elements.targetPage;
    input.onfocus=()=>input.select();
    if(form.id==='top-jump')input.onblur=()=>{input.value=currentPage;};
    form.onsubmit=event=>{
      event.preventDefault();
      goSearch(searchUrl(searchTerm,searchField,filters,input.valueAsNumber));
    };
  });
  document.getElementById('sort-select').onchange=e=>{
    sortMode=e.target.value;
    goSearch(searchUrl());
  };
}

function mapPage() {
  const items=filtered('map'), unlocated=items.filter(x=>groupDescriptor(x,'town','map').level==='unlocated').length;
  const counterText=unlocated?`地图显示 <strong>${fmt(items.length)}</strong> 条，其中 <strong>${fmt(unlocated)}</strong> 条未定位`:`地图显示 <strong>${fmt(items.length)}</strong> 条（全部已定位）`;
  return `${header('map')}<main class="map-page"><div id="full-map" class="full-map"></div>${filterSidebar('map',db.items.filter(relevant))}${baseChooser()}${IS_PUBLIC?'':`<form id="tianditu-key-panel" class="map-key-panel" hidden><label for="tianditu-key">天地图浏览器端许可 Key</label><p>仅供本次审核使用，刷新页面后清除。</p><input id="tianditu-key" name="key" type="password" autocomplete="off" required placeholder="粘贴天地图 Key"><div class="map-key-actions"><a href="https://console.tianditu.gov.cn/api/key" target="_blank" rel="noopener noreferrer">申请 Key</a><button type="button" id="tianditu-key-cancel">取消</button><button type="submit" class="red-button">使用</button></div></form>`}<div class="map-counter">${counterText}</div></main>`;
}

function metaGroupHtml(title, list) {
  return list ? `<div class="meta-group"><h3 class="meta-group-title">${esc(title)}</h3>${list}</div>` : '';
}
function splitDimensionLines(val) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  const items = [];
  let buf = '';
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '（' || ch === '(') depth++;
    else if ((ch === '）' || ch === ')') && depth > 0) depth--;
    if (depth === 0 && (ch === '；' || ch === ';' || ch === '\n')) {
      const part = buf.trim().replace(/[；;]+$/, '').trim();
      if (part) items.push(part);
      buf = '';
    } else {
      buf += ch;
    }
  }
  const tail = buf.trim().replace(/[；;]+$/, '').trim();
  if (tail) items.push(tail);
  return items.join('\n');
}
function formatFieldValue(val) {
  const s = String(val ?? '');
  if (!s.includes('\n')) return escDisplay(s);
  return s.split('\n').filter(Boolean).map(line => `<span class="meta-value-line">${escDisplay(line)}</span>`).join('');
}
function fieldGroupHtml(title, rows) {
  const valid = rows.filter(r => r && r.value);
  if (!valid.length) return '';
  const list = `<dl class="meta-list">${valid.map(r => `<div class="meta-item"><dt>${esc(r.label)}</dt><dd>${formatFieldValue(r.value)}</dd></div>`).join('')}</dl>`;
  return metaGroupHtml(title, list);
}
function normPlaceText(s) {
  return String(s || '')
    .replace(/[\s·、，。/／()（）]/g, '')
    .replace(/(?:办事处|街道|居民区|社区|村庄|村|大街|院内|内外|内|外|之|的)/g, '');
}
function extractTempleCore(temple) {
  const t = String(temple || '').trim();
  const m = t.match(/([\u4e00-\u9fff]{2,5}(?:寺|庙|观|宫|庵|堂|阁|祠|禅院|道院|行宫|书院|佛殿|大殿))$/);
  return m ? m[1] : '';
}
function dedupSiteAndTemple(site, temple, specificSpot) {
  const s = (site || '').trim();
  const t = (temple || '').trim();
  const sp = (specificSpot || '').trim();
  let showSite = s;
  let showTemple = t;
  if (s && t) {
    const ns = normPlaceText(s);
    const nt = normPlaceText(t);
    const core = extractTempleCore(t);
    if (s === t || s.includes(t) || (nt && ns.includes(nt)) || (core && s.includes(core))) {
      showTemple = '';
    } else if (t.includes(s) || (ns && nt.includes(ns))) {
      showSite = '';
    }
  }
  const showSpot = sp && (!showSite || !showSite.includes(sp)) ? sp : '';
  return { showSite, showTemple, showSpot };
}
const BURIAL_EVENT_LABELS = new Set(['合葬', '合葬与迁祔', '安葬', '合祔', '初葬', '迁葬', '月日异文']);
function detailGroups(x) {
  const structuredSize = formatStructuredSize(x);
  const specificSpot = x.specificSpot || x.specific || '';
  const adminPath = [x.county, x.town, x.village].filter(Boolean).join(' · ');
  const { showSite, showTemple, showSpot } = dedupSiteAndTemple(x.site, x.temple, specificSpot);
  const showOrigPlace = x.originalPlace && (hasDistinctOrigCoord(x) || (x.originalPlace !== x.site && x.originalPlace !== x.referencePlace));
  const isRelocated = Boolean(showOrigPlace || hasDistinctOrigCoord(x));
  const currentPlaceDisplay = showSite || x.referencePlace || '';
  const templeNotInOrig = showTemple && (!showOrigPlace || !x.originalPlace.includes(showTemple)) ? showTemple : '';
  const placeRows = isRelocated
    ? [
        {label: '现存区划', value: adminPath},
        {label: '现存地点', value: currentPlaceDisplay},
        {label: '寺院／庙宇', value: templeNotInOrig},
        {label: '具体安置点', value: showSpot},
        {label: '原址地点', value: x.originalPlace || '原址'},
      ]
    : [
        {label: '现行区划', value: adminPath},
        {label: '寺院／庙宇', value: showTemple},
        {label: '遗址／建筑', value: showSite},
        {label: '具体安置点', value: showSpot},
      ];
  const allEvents = Array.isArray(x.eventDates) ? x.eventDates.filter(ev => ev && ev.label && ev.value) : [];
  const epitaphDateRows = [
    x.dateBasis ? {label: '年代依据', value: x.dateBasis} : null,
    ...allEvents.filter(ev => !BURIAL_EVENT_LABELS.has(ev.label)).map(ev => ({label: ev.label, value: ev.value})),
  ];
  const burialEventRows = allEvents.filter(ev => BURIAL_EVENT_LABELS.has(ev.label)).map(ev => ({label: ev.label, value: ev.value}));

  const isGrottoGroup = x.grottoInfo?.caveNumber === '石窟群总览';
  const groups = [
    fieldGroupHtml('实物信息', [
      {label: '材质', value: formatMaterial(x)},
      {label: '主体尺寸', value: structuredSize},
      {label: '部件／额外尺寸', value: splitDimensionLines(x.subpartsSizeNote)},
      {label: isGrottoGroup ? '窟群规模' : '尺寸', value: (!structuredSize && !x.subpartsSizeNote) ? splitDimensionLines(x.size) : ''},
      !IS_PUBLIC && structuredSize && x.size ? {label: '原录尺寸', value: splitDimensionLines(x.size)} : null,
      {label: '保存状况', value: formatCondition(x)},
      {label: '存佚状态', value: x.status},
    ]),
    fieldGroupHtml('年代信息', [
      {label: '纪年与公元', value: exactDate(x)},
      {label: '历史时期', value: x.period},
      {label: '断代精度', value: x.datingPrecision},
    ]),
    fieldGroupHtml('地点信息', placeRows),
    fieldGroupHtml('丧葬纪年', epitaphDateRows),
    fieldGroupHtml('丧葬事记', burialEventRows),
  ];
  return groups.filter(Boolean).join('');
}
function bibliographyHtml(x) {
  if (!Array.isArray(x.bibliography)) return '';
  const entries = x.bibliography
    .map(b => typeof b === 'string' ? { text: b, kind: 'transcript' } : b)
    .filter(b => b && b.text);
  const group = (title, items) => items.length ? metaGroupHtml(title,
    `<ul class="meta-bib-list">${items.map(b => `<li>${escDisplay(b.text)}</li>`).join('')}</ul>`
  ) : '';
  return [
    group('调查报告', entries.filter(b => b.kind === 'survey_report')),
    group('录文著录', entries.filter(b => b.kind === 'transcript')),
    group('存目提要', entries.filter(b => b.kind !== 'transcript' && b.kind !== 'survey_report')),
  ].join('');
}
const sanjinImageTitles={
  chengqu:'《三晋石刻大全：晋城市城区卷》',
  qinshui:'《三晋石刻大全：晋城市沁水县卷》',
  yangcheng:'《三晋石刻大全：晋城市阳城县卷》',
  lingchuan_sanjin:'《三晋石刻大全：晋城市陵川县卷》',
  zezhou_upper:'《三晋石刻大全：晋城市泽州县卷》上册',
  zezhou_lower:'《三晋石刻大全：晋城市泽州县卷》下册',
  gaoping_upper:'《三晋石刻大全：晋城市高平市卷》上册',
  gaoping_lower:'《三晋石刻大全：晋城市高平市卷》下册',
};
function formatImageTitle(im) {
  if (im.mediaType === '田野实景照' || im.book === '田野调查实拍') {
    const parts=(im.caption||'').split('·').map(part=>part.trim());
    const date=parts.find(part=>/^\d{4}-\d{2}(-\d{2})?$/.test(part));
    const credit=parts.find(part=>part.startsWith('©'));
    const month=date && `${date.slice(0,4)}年${Number(date.slice(5,7))}月`;
    return ['实拍',month,credit].filter(Boolean).join(' · ');
  }
  if (im.mediaType === '调查报告图版') {
    const cap = (im.caption || '').trim();
    const book = (im.book || '').trim();
    const pageLabel = im.pdfPage ? `第${im.pdfPage}页` : '';
    const ref = book ? `《${book}》${pageLabel}` : pageLabel;
    return [cap, ref].filter(Boolean).join(' · ');
  }
  const book = (im.book || '').trim();
  const vol = (im.volume || '').trim();
  let bookTitle = '';
  let pageLabel = '';
  if (book === '三晋石刻大全') {
    bookTitle = sanjinImageTitles[vol] || (vol ? `《三晋石刻大全：${vol}》` : '《三晋石刻大全》');
    pageLabel = im.printedPage ? `第${im.printedPage}页` : im.pdfPage ? `第${im.pdfPage}页` : '';
  } else if (book === '晋城佛教金石录') {
    const volClean = vol.replace(/图版$/, '');
    bookTitle = `《晉城佛教金石錄》${volClean}`;
    pageLabel = im.printedPage ? `第${im.printedPage}页` : im.pdfPage ? (vol.endsWith('图版') ? `图版第${im.pdfPage}页` : `第${im.pdfPage}页`) : '';
  } else if (book === '泽州碑刻大全') {
    bookTitle = `《泽州碑刻大全》${vol}`;
    pageLabel = im.printedPage ? `第${im.printedPage}页` : im.pdfPage ? `第${im.pdfPage}页` : '';
  } else if (book) {
    bookTitle = `《${book}》${vol}`;
    pageLabel = im.printedPage ? `第${im.printedPage}页` : im.pdfPage ? `第${im.pdfPage}页` : '';
  }
  return [bookTitle, pageLabel].filter(Boolean).join('');
}
function plateLightbox(x) {
  const multiple=x.images.length>1;
  return `<dialog class="plate-lightbox" aria-labelledby="lightbox-title" aria-describedby="lightbox-caption">
    <div class="lightbox-bar">
      <div class="lightbox-info">
        <div id="lightbox-title">${escDisplay(x.title)}</div>
        <div id="lightbox-caption" aria-live="polite"></div>
      </div>
      ${multiple?'<span class="lightbox-count" aria-live="polite"></span>':''}
      <a class="lightbox-original" target="_blank" rel="noopener noreferrer" title="新窗口查看原图" aria-label="新窗口查看原图">原图${icon('external')}</a>
      <button class="lightbox-close" aria-label="关闭大图" title="关闭（Esc）" autofocus>${icon('close')}</button>
    </div>
    <div class="lightbox-stage">
      <span role="status"></span>
      <img draggable="false" hidden>
    </div>
    ${multiple?`<button class="lightbox-prev" aria-label="上一张图版" title="上一张（←）">${icon('next')}</button>
      <button class="lightbox-next" aria-label="下一张图版" title="下一张（→）">${icon('next')}</button>`:''}
    <div class="lightbox-tools">
      <button class="lightbox-minus" aria-label="缩小" title="缩小（−）">${icon('minus')}</button>
      <output aria-label="缩放比例">100%</output>
      <button class="lightbox-plus" aria-label="放大" title="放大（+）">${icon('plus')}</button>
      <button class="lightbox-fit" aria-label="适应窗口" title="适应窗口（0）">${icon('expand')}</button>
    </div>
  </dialog>`;
}
function isPlateSwipe(dx,dy){
  return Math.abs(dx)>45&&Math.abs(dx)>Math.abs(dy)*1.5;
}
function bindPlateSwipe(viewer,step){
  let start=null;
  viewer.addEventListener('touchstart',event=>{
    start=event.touches.length===1?event.touches[0]:null;
  },{passive:true});
  viewer.addEventListener('touchcancel',()=>{start=null;});
  viewer.addEventListener('touchend',event=>{
    const first=start, last=event.changedTouches[0];
    start=null;
    if(!first||event.touches.length||last.identifier!==first.identifier)return;
    const dx=last.clientX-first.clientX, dy=last.clientY-first.clientY;
    // A drag must not also activate the image link or an arrow under the finger.
    if(Math.hypot(dx,dy)>10&&event.cancelable)event.preventDefault();
    if(isPlateSwipe(dx,dy))step(dx<0?1:-1);
  },{passive:false});
}
function initLightbox(step,signal){
  const dialog=document.querySelector('.plate-lightbox');
  const get=selector=>dialog.querySelector(selector);
  const stage=get('.lightbox-stage'), image=get('img'), status=get('[role="status"]');
  const minus=get('.lightbox-minus'), plus=get('.lightbox-plus'), fit=get('.lightbox-fit');
  const output=get('output'), points=new Map();
  const maxZoom=8;
  let zoom=1, x=0, y=0, start=null;
  function draw(){
    const limit=(v,size,view)=>{
      const edge=Math.max(0,(size*zoom-view)/2);
      return Math.min(edge,Math.max(-edge,v));
    };
    x=limit(x,image.offsetWidth,stage.clientWidth);
    y=limit(y,image.offsetHeight,stage.clientHeight);
    image.style.transform=`translate(${x}px,${y}px) scale(${zoom})`;
    stage.classList.toggle('zoomed',zoom>1);
    const label=Math.round(zoom*100)+'%';
    if(output.textContent!==label)output.textContent=label;
    minus.disabled=fit.disabled=image.hidden||zoom===1;
    plus.disabled=image.hidden||zoom===maxZoom;
  }
  function resize(){
    if(image.hidden||!dialog.open)return;
    const ratio=Math.min(stage.clientWidth/image.naturalWidth,stage.clientHeight/image.naturalHeight);
    image.style.width=image.naturalWidth*ratio+'px';
    draw();
  }
  // Keep the same detail under the cursor or between the two fingers.
  function scaleTo(value,cx,cy,dx=0,dy=0){
    if(image.hidden)return;
    const next=Math.min(maxZoom,Math.max(1,value));
    const rect=stage.getBoundingClientRect();
    const px=cx==null?0:cx-rect.left-rect.width/2;
    const py=cy==null?0:cy-rect.top-rect.height/2;
    x=px+(x-px)*next/zoom+dx;
    y=py+(y-py)*next/zoom+dy;
    zoom=next;
    draw();
  }
  function clearGesture(){
    points.clear();
    start=null;
    stage.classList.remove('dragging');
  }
  function update(){
    if(!dialog.open)return;
    clearGesture();
    zoom=1; x=y=0;
    const preview=document.getElementById('plate-image');
    const count=get('.lightbox-count');
    if(count)count.textContent=document.getElementById('plate-count').textContent;
    const caption=get('#lightbox-caption');
    caption.textContent=document.getElementById('plate-caption').textContent;
    caption.scrollTop=0;
    get('.lightbox-original').href=preview.src;
    status.textContent='正在载入图像…';
    image.hidden=true;
    image.alt=get('#lightbox-title').textContent+' · '+caption.textContent;
    image.src=preview.src;
    draw();
  }
  image.onload=()=>{
    status.textContent='';
    image.hidden=false;
    resize();
  };
  image.onerror=()=>{status.textContent='图像载入失败，请尝试打开原图。'};
  document.getElementById('plate-open').onclick=event=>{
    if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    dialog.showModal();
    update();
  };
  dialog.onclose=clearGesture;
  dialog.onclick=event=>{
    if(event.target===dialog||event.target.classList.contains('lightbox-bar'))dialog.close();
  };
  get('.lightbox-close').onclick=()=>dialog.close();
  const prev=get('.lightbox-prev'), next=get('.lightbox-next');
  if(prev){
    prev.onclick=()=>step(-1);
    next.onclick=()=>step(1);
  }
  minus.onclick=()=>scaleTo(zoom/1.25);
  plus.onclick=()=>scaleTo(zoom*1.25);
  fit.onclick=()=>scaleTo(1);
  dialog.onkeydown=event=>{
    if(event.ctrlKey||event.metaKey||event.altKey)return;
    const control={ArrowLeft:prev,ArrowRight:next,'+':plus,'=':plus,'-':minus,'0':fit}[event.key];
    if(control){event.preventDefault();control.click();}
  };
  const observer=new ResizeObserver(resize);
  observer.observe(stage);
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  stage.addEventListener('wheel',event=>{
    event.preventDefault();
    const delta=event.deltaMode?event.deltaY*16:event.deltaY;
    scaleTo(zoom*Math.exp(-delta*(event.ctrlKey ? .01 : .002)),event.clientX,event.clientY);
  },{passive:false});
  stage.onpointerdown=event=>{
    if(event.button!==0||points.size>=2)return;
    stage.setPointerCapture(event.pointerId);
    start=points.size?null:event;
    points.set(event.pointerId,event);
    if(zoom>1)stage.classList.add('dragging');
  };
  stage.onpointermove=event=>{
    const last=points.get(event.pointerId);
    if(!last)return;
    points.set(event.pointerId,event);
    const dx=event.clientX-last.clientX,dy=event.clientY-last.clientY;
    if(points.size===2){
      const other=[...points.values()].find(p=>p.pointerId!==event.pointerId);
      const distance=p=>Math.hypot(p.clientX-other.clientX,p.clientY-other.clientY);
      scaleTo(zoom*distance(event)/Math.max(1,distance(last)),
        (last.clientX+other.clientX)/2,(last.clientY+other.clientY)/2,dx/2,dy/2);
    }else if(zoom>1){
      x+=dx; y+=dy;
      draw();
    }
  };
  stage.onpointercancel=clearGesture;
  stage.onpointerup=event=>{
    if(!points.delete(event.pointerId))return;
    if(!points.size)stage.classList.remove('dragging');
    if(!start)return;
    const dx=event.clientX-start.clientX,dy=event.clientY-start.clientY;
    if(Math.hypot(dx,dy)<5){
      if(start.target===image)scaleTo(zoom===1?2:1,event.clientX,event.clientY);
      else if(start.target===stage)dialog.close();
    }else if(prev&&zoom===1&&isPlateSwipe(dx,dy)){
      step(dx<0?1:-1);
    }
    start=null;
  };
  return update;
}
function imageGallery(x) {
  const images=x.images||[];
  const heading='<h2 class="reader-section-title">图像</h2>';
  if(!images.length)return `${heading}<div class="image-well"><strong>图像尚未收录</strong><p>现有资料中未找到可与此条目确认对应的图版。</p></div>`;
  const first=images[0];
  const multiple=images.length>1;
  return `<div class="plate-controls">
    ${heading}
    <span id="plate-count" aria-live="polite">1 / ${images.length}</span>
  </div>
  ${plateLightbox(x)}
  <div class="plate-viewer">
    ${multiple?`<button type="button" id="plate-prev" aria-label="上一张图版">${icon('next')}</button>`:''}
    <a id="plate-open" href="${esc(first.path)}" target="_blank" rel="noopener noreferrer" title="点击放大" aria-haspopup="dialog">
      <img id="plate-image" src="${esc(first.path)}" alt="${escDisplay(x.title)}的图像预览">
    </a>
    ${multiple?`<button type="button" id="plate-next" aria-label="下一张图版">${icon('next')}</button>`:''}
  </div>
  <p class="plate-caption" id="plate-caption"></p>
  ${multiple?`<div class="plate-thumbs">${images.map((im,i)=>`<button data-plate-index="${i}" class="${i===0?'selected':''}" aria-label="查看第 ${i+1} 张图版"><img src="${esc(im.path)}" alt="" loading="lazy"></button>`).join('')}</div>`:''}${IS_PUBLIC?'':`<p class="plate-note">${images.some(im=>im.previewKind?.startsWith('整页'))?'原书整页预览可能包含同页其他内容，请据原书页码与图版 ID 核对。':''}${images.some(im=>im.book==='三晋石刻大全')?'《三晋石刻大全》图版为低分辨率裁切预览，自动识别的裁切位置仍需人工复核。':''}</p>`}`;
}
function initGallery(x,signal){
  const images=x.images||[];if(!images.length)return;
  let selected=0;
  const step=delta=>show(selected+delta);
  const updateLightbox=initLightbox(step,signal);
  if(images.length>1)bindPlateSwipe(document.querySelector('.plate-viewer'),step);
  function show(i){
    selected=(i+images.length)%images.length;
    const im=images[selected],src=im.path;
    document.getElementById('plate-image').src=src;
    document.getElementById('plate-open').href=src;
    document.getElementById('plate-count').textContent=`${selected+1} / ${images.length}`;
    const imageTitle=formatImageTitle(im);
    document.getElementById('plate-caption').textContent=IS_PUBLIC
      ? chinesePunctuation(imageTitle || '文献图版')
      : chinesePunctuation(`${imageTitle}${im.previewKind?` · ${im.previewKind}`:''}${im.printedPage&&im.pdfPage?`（PDF 第 ${im.pdfPage} 页）`:''}${im.figureId?` · ${im.figureId}`:''}${im.associationReview==='human_review'?' · 归属经人工复核':im.associationReview==='reviewed_box'||im.associationReview==='reviewed_plate_box'?' · 使用已审核的图版框选范围':im.associationReview==='source_relation'?' · 按原书著录图版 ID 关联':im.figureId?' · 图版位置由 OCR 自动识别':''}`);
    updateLightbox();
    document.querySelectorAll('[data-plate-index]').forEach((b,n)=>{
      b.classList.toggle('selected',n===selected);
      b.setAttribute('aria-pressed',String(n===selected));
      if(n===selected){
        const strip=b.parentElement;
        if(b.offsetLeft<strip.scrollLeft||b.offsetLeft+b.offsetWidth>strip.scrollLeft+strip.clientWidth)
          strip.scrollLeft=b.offsetLeft-(strip.clientWidth-b.offsetWidth)/2;
      }
    });
  }
  document.getElementById('plate-prev')?.addEventListener('click',()=>step(-1));
  document.getElementById('plate-next')?.addEventListener('click',()=>step(1));
  document.querySelectorAll('[data-plate-index]').forEach(b=>b.addEventListener('click',()=>show(Number(b.dataset.plateIndex))));
  show(0);
}
function siblingLink(s){
  return `<a class="inline-entry-link" href="${esc(recordLink(s))}">${escDisplay(s.title)}（${esc(s.face || '同石')} · ${esc(s.id)}）</a>`;
}
const EPITAPH_REL_ROLES = new Set(['合葬续志','所据前志','迁葬续志','原合葬志','配套墓表/神道碑','对应墓志','子辈墓刻','父辈墓刻']);
function relationLink(rel){
  const s = rel.item;
  const metaParts = [];
  if ((rel.group === '所属石窟' || rel.group === '关联石窟' || rel.group === '同村相邻洞窟') && rel.role && rel.role !== rel.group) metaParts.push(rel.role);
  else if (s.dating) metaParts.push(s.dating);
  metaParts.push(s.id);
  const badge = EPITAPH_REL_ROLES.has(rel.role) ? `<span class="relation-role-badge">${escDisplay(rel.role)}</span>` : '';
  const titleAttr = !IS_PUBLIC && rel.note ? ` title="${esc(rel.note)}"` : '';
  const noteLine = !IS_PUBLIC && EPITAPH_REL_ROLES.has(rel.role) && rel.note ? `<div class="relation-note">${escDisplay(rel.note)}</div>` : '';
  return `${badge}<a class="inline-entry-link" href="${esc(recordLink(s))}"${titleAttr}>${escDisplay(s.title)}（${escDisplay(metaParts.join(' · '))}）</a>${noteLine}`;
}
function relationLinksBlock(relations){
  if (!relations.length) return '';
  const grouped = new Map();
  for (const rel of relations) {
    const key = rel.group || '关联条目';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(rel);
  }
  const heading = `<h2 class="reader-section-title">关联条目${relations.length > 1 ? `（共 ${relations.length} 条）` : ''}</h2>`;
  const groupsHtml = [...grouped.entries()].map(([group, list]) => {
    const groupTitle = list.length > 1 ? `${group}（${list.length}）` : group;
    return `<div class="relation-group"><h4 class="meta-group-title">${escDisplay(groupTitle)}</h4><ul class="relation-list">${list.map(rel => `<li>${relationLink(rel)}</li>`).join('')}</ul></div>`;
  }).join('');
  return `<nav class="transcript-links relation-links" id="reader-relations" tabindex="-1" aria-label="关联条目">${heading}${groupsHtml}</nav>`;
}
function coverOnly(x){
  return x.inscriptionType==='墓葬哀祭' && /^(墓)?志盖$/.test(x.face);
}
function renderGrottoStatuesHtml(val) {
  const lines = String(val || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return lines.map(line => {
    const m = line.match(/^([^：:\n]{2,14})[：:]\s*(.+)$/);
    if (m) {
      return `<h4 class="grotto-sub-heading">${escDisplay(m[1])}</h4><p>${escDisplay(m[2])}</p>`;
    }
    return renderParagraphHtml(line);
  }).join('');
}
function grottoSectionHtml(x) {
  const gi = x.grottoInfo && typeof x.grottoInfo === 'object' ? x.grottoInfo : null;
  if (!gi) return '';
  const items = [
    ['所属石窟群', gi.grottoGroup, 'text'],
    ['窟号及区位', gi.caveNumber, 'text'],
    ['朝向及位置', gi.orientation, 'text'],
    ['窟形与形制', gi.caveForm, 'text'],
    ['窟室尺寸', gi.caveSize, 'size'],
    ['造像与龛像', gi.statuesAndNiches, 'statues'],
    ['保存与修葺', gi.conservation, 'text'],
    ['断代依据', gi.datingBasis, 'text'],
  ].filter(([, v]) => Boolean(String(v || '').trim()));
  if (!items.length) return '';
  const body = items.map(([label, val, mode]) => {
    let content;
    if (mode === 'size') {
      const lines = splitDimensionLines(val).split('\n').filter(Boolean);
      content = `<p class="grotto-size-lines">${lines.map(l => `<span class="meta-value-line">${escDisplay(l)}</span>`).join('')}</p>`;
    } else if (mode === 'statues') {
      content = renderGrottoStatuesHtml(val);
    } else {
      const parts = transcriptParagraphs(val);
      content = parts.length ? parts.map(renderParagraphHtml).join('') : renderParagraphHtml(String(val));
    }
    return `<h3 class="transcript-face-heading">${escDisplay(label)}</h3>${content}`;
  }).join('');
  return `<section class="grotto-section" id="reader-grotto" tabindex="-1"><h2 class="reader-section-title">石窟形制与造像</h2><div class="transcript-body">${body}</div></section>`;
}
function transcriptPanel(x, face, siblings, relations=[]){
  const isGrotto = x.objectType === '石窟' || Boolean(x.grottoInfo);
  const heading = `<h2 class="reader-section-title">${isGrotto ? '题记录文' : '录文'}</h2>`;
  const context=face&&!/[；;]/.test(face)&&!(coverOnly(x)&&x.transcripts?.some(t=>t.body))?`<div class="transcript-context"><h3 class="meta-group-title">${escDisplay(face)}</h3></div>`:'';
  const links=siblings.length?`<nav class="transcript-links" aria-label="同载体条目">${siblings.map(s=>{
    const label=s.face&&s.face!=='主体/未分面'?`<h3 class="meta-group-title">${escDisplay(s.face)}</h3>`:'';
    return `<div>${label}${siblingLink(s)}</div>`;
  }).join('')}</nav>`:'';
  const grottoBlock=grottoSectionHtml(x);
  const relBlock=relationLinksBlock(relations);
  const texts=x.transcripts||[];
  if(!texts.length)return heading+context+(isGrotto?'<div class="transcript-empty"><strong>本窟暂无题记录文</strong><p>调查报告中未见本窟独立题记文字；窟形、造像与其他调查内容详见下方「石窟形制与造像」。</p></div>':(IS_PUBLIC?'<div class="transcript-empty"><strong>暂无录文</strong></div>':'<div class="transcript-empty"><strong>录文尚未接入</strong><p>现有可用的 OCR 数据中尚无这条碑刻可对应的录文；其他原书可能载有释文，仍待接入与核对。</p></div>'))+links+grottoBlock+relBlock;
  const colText=IS_PUBLIC?(x.collationText||'').trim():(x.collation?.text||'').trim();
  const hasCol=Boolean(colText);
  const colWarn=!IS_PUBLIC&&x.collation?.status==='WARN_LENGTH_DRIFT';
  const colOption=hasCol
    ?`<option value="collation"${colWarn?'':' selected'}>${IS_PUBLIC?'会校定本':`会校定本（${colWarn?'长度差异待核':'多版本互校 · 待终核'}）`}</option>`
    :'';
  const sourceControl=IS_PUBLIC
    ?(texts.length>1||hasCol)?`<div class="transcript-source-row"><label for="transcript-source">文本版本</label><select id="transcript-source" aria-label="选择文本版本">${colOption}${texts.map((_,i)=>`<option value="${i}">版本${i+1}</option>`).join('')}</select></div>`:'<select id="transcript-source" hidden><option value="0">版本一</option></select>'
    :`<div class="transcript-source-row"><label for="transcript-source">文本来源</label><select id="transcript-source" aria-label="选择录文来源">${colOption}${texts.map((t,i)=>`<option value="${i}">${escDisplay(t.book)} · ${escDisplay(t.volume)}${texts.length>1?` · ${i+1}`:''}</option>`).join('')}</select></div>`;
  return `<div class="transcript-toolbar">${heading}${sourceControl}</div>${context}<div class="transcript-body" id="transcript-content"></div>${IS_PUBLIC?'':'<div id="collation-notes-slot"></div>'}${links}${grottoBlock}${relBlock}${IS_PUBLIC?'':'<div class="transcript-provenance" id="transcript-provenance"></div>'}`;
}
function transcriptParagraphs(value){
  return String(value||'').trim().split(/\n\s*\n/).map(part=>part.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).join('\n')).filter(Boolean);
}
function renderParagraphHtml(part){
  return `<p>${part.split('\n').map(line=>escDisplay(line)).join('<br>')}</p>`;
}
function formattedIntroText(raw){
  const parts=transcriptParagraphs(raw);
  return parts.length?parts.map(renderParagraphHtml).join(''):'<p>暂无简介</p>';
}
const FACE_HEADING_RE=/^[（(](碑额|碑阳|碑阴|碑侧|阳面|阴面|正面|背面|志盖|志石|志底|碑首|碑座|碑头|碑身|正面横额|背面横额|正面门额|背面门额|横额|立柱楹联|中柱楹联|边柱楹联|上层题额|下层题额|塔身铭文)[）)](?:[：:]\s*)?(.*)$/;
const CN_SECTION_HEADING_RE=/^[（(][一二三四五六七八九十]+[）)]\s*.+$/;
const BRACKET_HEADING_RE=/^【([^】]+)】$/;
const PAREN_NOTE_HEADING_RE=/^[（(]([^）)]*(?:题刻|题记|题名|题字|石刻|铭文)[^）)]*)[）)]$/;
const SUB_HEADING_RE=/^([^：:\n]{2,30}(?:题记|题名|题字|铭文|榜题|造像记|题记上排|题记下排)(?:[（(][^）)\n]+[）)])?)[：:]\s*$/;
const NUMBERED_ROW_RE=/^(\d+)\.\s*(.+)$/;
function renderTranscriptPart(part){
  const lines=part.split('\n');
  const out=[];
  let plainBuf=[];
  let tableBuf=[];
  const flushPlain=()=>{
    if(!plainBuf.length)return;
    out.push(renderParagraphHtml(plainBuf.join('\n')));
    plainBuf=[];
  };
  const flushTable=()=>{
    if(!tableBuf.length)return;
    const rows=tableBuf.map(([num,txt])=>`<tr><td class="tnt-num">${esc(num)}</td><td class="tnt-text">${escDisplay(txt)}</td></tr>`).join('');
    out.push(`<table class="transcript-numbered-table"><tbody>${rows}</tbody></table>`);
    tableBuf=[];
  };
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(i===0){
      const fm=line.match(FACE_HEADING_RE);
      if(fm){
        flushPlain();flushTable();
        out.push(`<h3 class="transcript-face-heading">${escDisplay(fm[1])}</h3>`);
        if(fm[2].trim())plainBuf.push(fm[2].trim());
        continue;
      }
    }
    if(CN_SECTION_HEADING_RE.test(line)){
      flushPlain();flushTable();
      out.push(`<h3 class="transcript-face-heading">${escDisplay(line)}</h3>`);
      continue;
    }
    const bm=line.match(BRACKET_HEADING_RE);
    if(bm){
      flushPlain();flushTable();
      out.push(`<h3 class="transcript-face-heading">${escDisplay(bm[1])}</h3>`);
      continue;
    }
    const pm=line.match(PAREN_NOTE_HEADING_RE);
    if(pm){
      flushPlain();flushTable();
      out.push(`<h3 class="transcript-face-heading">${escDisplay(pm[1])}</h3>`);
      continue;
    }
    const sm=line.match(SUB_HEADING_RE);
    if(sm){
      flushPlain();flushTable();
      out.push(`<h4 class="grotto-sub-heading">${escDisplay(sm[1])}</h4>`);
      continue;
    }
    const nm=line.match(NUMBERED_ROW_RE);
    if(nm){
      flushPlain();
      tableBuf.push([nm[1],nm[2]]);
      continue;
    }
    flushTable();
    plainBuf.push(line);
  }
  flushPlain();
  flushTable();
  return out.join('');
}
function epitaphHtml(x,parts){
  const section=(label,text)=>`<h3 class="transcript-face-heading">${label}</h3>`+text.map(renderParagraphHtml).join('');
  const coverSection=text=>section('志盖',text.map(line=>
    line.replace(/^[（(]盖[）)]|[（(]盖[）)]$/g,'').trim()).filter(Boolean));
  if(coverOnly(x))return coverSection(parts);
  // Identify the cover in this version only, before title deduplication.
  const [first,second,...rest]=parts;
  if(!second)return '';
  let cover=first,stone=[second,...rest];
  if(/^[（(]盖[）)]/.test(second) && second.slice(3).trim()===first){
    cover=second;
    stone=rest;
  }else if(/^盖铭[：:]/.test(first)){
    // A damaged stone title may follow the cover in the same paragraph.
    const boundary=first.search(/(?<=。)志铭/);
    if(boundary>0){
      cover=first.slice(0,boundary);
      stone.unshift(first.slice(boundary));
    }
  }else if(/^[（(]志盖[）)]/.test(first)){
    if(!/^[（(]志[石底][）)]/.test(second))return '';
    cover=first.slice(4).trim();
    stone[0]=second.slice(4).trim();
  }else{
    const marked=/[（(]盖[）)]$|^[（(]盖[）)]/.test(first);
    const paired=/^志盖[；;]志底$/.test(x.face) && first.endsWith('墓志铭');
    if(!marked && !paired)return '';
  }
  return coverSection([cover])+(stone.length?section('志石',stone.filter(Boolean)):'');
}
function formattedTranscript(t,tab,x){
  const raw=t[tab]||'';
  if(!raw)return '<p>此来源暂无这一部分的文字。</p>';
  if(tab==='intro')return formattedIntroText(raw);
  const parts=transcriptParagraphs(raw);
  if(tab==='body'){
    if(x?.inscriptionType==='墓葬哀祭'){
      const html=epitaphHtml(x,parts);
      if(html)return html;
    }
    const lines=raw.trim().split(/\r?\n/);
    const first=lines[0]?.trim()||'';
    const title=(t.title||'').trim();
    const headingLine=title && first.includes(title) && first.length<=title.length+6;
    if(headingLine){
      const firstParagraph=parts[0]||'';
      if(firstParagraph.startsWith(first))parts[0]=firstParagraph.slice(first.length).replace(/^\n+/,'');
    }
    return `<h3 class="inscription-title">${escDisplay(title||first)}</h3>${parts.filter(Boolean).map(renderTranscriptPart).join('')}`;
  }
  return parts.map(renderParagraphHtml).join('');
}
function renderCollationNotes(col){
  if(!col)return '';
  const notes=col.notes||[];
  const counts=new Map();
  for(const n of notes){const k=n.cat||'其他';counts.set(k,(counts.get(k)||0)+1);}
  const statOrder=['讹字订正','据他本补缺','脱衍校补','异体通假','异文存疑'];
  const stats=[...counts.entries()].sort((a,b)=>(statOrder.indexOf(a[0])<0?99:statOrder.indexOf(a[0]))-(statOrder.indexOf(b[0])<0?99:statOrder.indexOf(b[0]))).map(([k,v])=>`${escDisplay(k)} ${v}`).join(' · ');
  const summaryHtml=col.summary?`<p class="collation-summary">${escDisplay(col.summary)}</p>`:'';
  if(!notes.length)return summaryHtml;
  const itemsHtml=notes.map(n=>{
    const diff=n.base&&n.chosen&&n.base!==n.chosen
      ?`<span class="col-old">${escDisplay(n.base)}</span> → <span class="col-new">${escDisplay(n.chosen)}</span>`
      :n.chosen?`从底本「${escDisplay(n.chosen)}」`:'';
    const vars=(n.vars||[]).map(v=>`${escDisplay(v.book)}：${escDisplay(v.text)}`).filter(Boolean).join('；');
    const catCls=n.cat==='讹字订正'?'fix':n.cat==='据他本补缺'?'fill':n.cat==='异文存疑'?'doubt':'other';
    return `<li class="collation-note-item"><div class="collation-note-head"><span class="collation-cat-badge ${catCls}">${escDisplay(n.cat||'校注')}</span>${diff?`<span class="collation-diff">${diff}</span>`:''}</div>${n.loc?`<div class="collation-loc">定位：${escDisplay(n.loc)}</div>`:''}${vars?`<div class="collation-vars">参校：${vars}</div>`:''}${n.reason?`<div class="collation-reason">${escDisplay(n.reason)}</div>`:''}</li>`;
  }).join('');
  return `${summaryHtml}<details class="collation-notes"><summary>校勘记（${notes.length} 条${stats?`：${stats}`:''}）</summary><ol class="collation-note-list">${itemsHtml}</ol></details>`;
}
function initTranscript(x){
  const texts=x.transcripts||[];if(!texts.length)return;
  const source=document.getElementById('transcript-source');
  const unifiedIntro=Object.hasOwn(x,'intro');
  function show(){
    const val=source.value;
    const content=document.getElementById('transcript-content');
    const notesSlot=document.getElementById('collation-notes-slot');
    if(val==='collation'){
      const colBody=IS_PUBLIC?(x.collationText||''):(x.collation?.text||'');
      content.innerHTML=formattedTranscript({title:x.title,body:colBody},'body',x);
      const heading=content.querySelector('.inscription-title');
      if(heading?.textContent===chinesePunctuation(x.title))heading.hidden=true;
      content.classList.toggle('empty',!colBody.trim());
      if(notesSlot)notesSlot.innerHTML=renderCollationNotes(x.collation);
      if(!IS_PUBLIC&&x.collation){
        const c=x.collation;
        const meta=['多版本会校定本',c.baseBook?`底本：${c.baseBook}`:'',c.model?`${c.model} 会校辅助稿`:'',c.status==='WARN_LENGTH_DRIFT'?'长度差异待核':'待人工终核'].filter(Boolean).join(' · ');
        document.getElementById('transcript-provenance').textContent=chinesePunctuation(`${meta}。已保留各书原录文，可于上方切换核对。`);
      }
      return;
    }
    if(notesSlot)notesSlot.innerHTML='';
    const t=texts[Number(val)||0];
    content.innerHTML=formattedTranscript(t,'body',x);
    if(t.proofPending)content.insertAdjacentHTML('beforeend',
      '<div class="transcript-provenance">此版本尚未完成点校，暂显示原录文。</div>');
    if(!unifiedIntro){
      const intro=document.getElementById('intro-content');
      intro.innerHTML=formattedTranscript(t,'intro');
      intro.classList.toggle('empty',!t.intro);
    }
    // The entry heading already displays this title. Keep variant titles in the text.
    const heading=content.querySelector('.inscription-title');
    if(heading?.textContent===chinesePunctuation(x.title))heading.hidden=true;
    content.classList.toggle('empty',!t.body);
    if(!IS_PUBLIC){
      const pages=t.printedStart?`书页 ${t.printedStart}${t.printedEnd&&t.printedEnd!==t.printedStart?`–${t.printedEnd}`:''}`:t.pdfStart?`PDF 页 ${t.pdfStart}${t.pdfEnd&&t.pdfEnd!==t.pdfStart?`–${t.pdfEnd}`:''}`:'';
      const flags=(t.reviewFlags||[]).length?` · 原数据标注 ${t.reviewFlags.length} 项复核提示`:'';
      const meta=[t.book,t.volume,pages,t.textMode,`${t.provenance||'OCR 校订稿'}${t.version?` ${t.version}`:''}`].filter(Boolean).join(' · ');
      document.getElementById('transcript-provenance').textContent=chinesePunctuation(`${meta}${flags}。请据原书图版核对疑字与缺字。`);
    }
  }
  source.addEventListener('change',show);
  show();
}
// Keep the full result order across pages. Restore it from the URL on a direct visit.
let entryOrder=null;
function entryNavigation(x,params){
  const query=params.toString();
  if(entryOrder?.query!==query){
    applySearch(params);
    entryOrder={query,items:sortItems(filtered())};
  }
  const items=entryOrder.items;
  const index=items.indexOf(x);
  if(index>=0)currentPage=Math.floor(index/pageSize)+1;
  const step=(target,rel,label)=>{
    const content=rel==='prev'?icon('next')+label:label+icon('next');
    return target&&index>=0
      ?`<a class="entry-step ${rel}" href="${esc(recordLink(target))}" rel="${rel}" title="${esc(target.title)}">${content}</a>`
      :`<span class="entry-step ${rel}" aria-disabled="true">${content}</span>`;
  };
  return `<nav class="reader-topbar" aria-label="连续阅读">
    <a class="back-link" href="${esc(searchUrl(searchTerm,searchField,filters,currentPage))}">${icon('next')}返回检索</a>
    ${step(items[index-1],'prev','上一条')}
    ${index>=0?`<span class="entry-count">${fmt(index+1)} / ${fmt(items.length)}</span>`:''}
    ${step(items[index+1],'next','下一条')}
  </nav>`;
}
function reader(x,navigation) {
  if(!x) return `${header('reader')}<div class="reader-not-found"><h1>未找到这条碑刻</h1><a href="#/search" class="outline-button">返回检索</a></div>`;
  const located=hasCoord(x)&&precisionGroup(x)!=='未定位';
  const sharedCoord=located&&Number.isFinite(x.mapLon)&&Number.isFinite(x.mapLat);
  const coordStatus=IS_PUBLIC?'':`<div><dt>坐标状态</dt><dd>${esc(x.coordStatus||'未定位')}</dd></div>`;
  const coordExplain=IS_PUBLIC?(sharedCoord?'同址条目统一显示在参考点，非碑体实测点。':located?'地图位置为参考位置，不代表单块碑石的实测点位。':'此条目仅按区县汇总，地图位置不代表碑刻实址。'):(sharedCoord?'同址条目统一显示在参考点。':'')+(x.coordNote||'坐标为条目中所载地点的参考位置，不等于碑刻实物的精确位置。');
  const dualCoord = hasDistinctOrigCoord(x);
  const origPlaceLine = dualCoord
    ? `<div class="orig-coord-line"><dt>原址地点</dt><dd>${escDisplay(x.originalPlace||'原址')}</dd></div>`
    : '';
  const refPlaceDt = dualCoord ? '现存地点' : '参考地点';
  const reviewSections=IS_PUBLIC?'':`<section class="reader-review" id="reader-review" tabindex="-1"><h2 class="reader-section-title">审核与溯源资料</h2><div class="record-section first"><h3>著录来源</h3><p class="reader-source">${escDisplay(x.source||'暂无来源信息')}</p></div><div class="record-section"><h3>坐标判定依据</h3><p>${escDisplay(x.coordNote||'暂无进一步说明')}</p>${x.coordMethod?`<p>匹配方法：${esc(x.coordMethod)}</p>`:''}${/^https?:\/\//.test(x.coordEvidence||'')?`<p><a href="${esc(x.coordEvidence)}" target="_blank" rel="noopener noreferrer">查看佐证来源</a></p>`:''}</div>${(x.auditEvents||[]).length?`<div class="record-section"><h3>考证与核查记录</h3>${x.auditEvents.map(a=>`<p><strong>${esc(a.type)}</strong>${a.date?`（${esc(a.date)}）`:''}：${escDisplay(a.conclusion)}${a.evidence?`；依据：${escDisplay(a.evidence)}`:''}</p>`).join('')}</div>`:''}</section>`;
  const refPlaceLabel = located ? (x.referencePlace || x.site || x.county || '未详') : (x.county || '县区未详');
  const siblings = relatedFaces(x);
  const relations = relatedEntries(x);

  const face = x.face === '主体/未分面' ? '' : x.face;
  const summary=[[exactDate(x),x.county,x.status],[x.objectType,x.inscriptionType,face]]
    .map(group=>group.filter(Boolean).map(value=>`<span>${escDisplay(value)}</span>`).join(''))
    .filter(Boolean).map(group=>`<span class="reader-facts">${group}</span>`).join('');
  const bibliography = bibliographyHtml(x);
  const isGrotto = x.objectType === '石窟' || Boolean(x.grottoInfo);
  const hasGrottoSection = Boolean(x.grottoInfo && typeof x.grottoInfo === 'object' && Object.values(x.grottoInfo).some(v => String(v || '').trim()));
  const jumps=[['reader-text', isGrotto ? '题记录文' : '录文'],...(hasGrottoSection?[['reader-grotto','石窟形制与造像']]:[]),...(relations.length?[['reader-relations','关联条目']]:[]),['reader-media','图像'],['reader-intro','简介'],
    ['reader-info','基本信息'],...(bibliography?[['reader-bibliography','著录文献']]:[]),['reader-location','所在位置']];
  if(!IS_PUBLIC)jumps.push(['reader-review','审核与溯源']);
  const nav=jumps.map(([id,label])=>`<button data-reader-jump="${id}" aria-controls="${id}">${label}</button>`).join('');
  return `${header('reader')}
    <main class="reader-page"><div class="reader-shell">
      ${navigation}
      <div class="reader-layout">
        <nav class="reader-index" aria-label="条目目录">
          <button class="index-toggle" aria-expanded="false" aria-controls="entry-sections">
            <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 5h2m3 0h13M3 12h2m3 0h13M3 19h2m3 0h13"/></svg>目录
          </button>
          <div id="entry-sections">${nav}</div>
        </nav>
        <article class="reader-article">
          <header class="reader-hero" id="reader-title" tabindex="-1">
            <div class="reader-heading"><h1>${escDisplay(x.title)}</h1><span class="reader-id-chip">${esc(x.id)}</span></div>
            <p class="reader-sub">${summary}</p>
          </header>
          <div class="reader-grid${x.images?.length?'':' no-plate'}">
            <section class="reader-text" id="reader-text" tabindex="-1">${transcriptPanel(x, face, siblings, relations)}</section>
            <section class="reader-intro" id="reader-intro" tabindex="-1">
              <h2 class="reader-section-title">简介</h2>
              <div id="intro-content" class="transcript-body${(Object.hasOwn(x,'intro')?Boolean(String(x.intro||'').trim()):Boolean(x.transcripts?.length))?'':' empty'}">${Object.hasOwn(x,'intro')?formattedIntroText(x.intro):(x.transcripts?.length?'':'<p>暂无简介</p>')}</div>
            </section>
            <div class="reader-details">
              <section class="reader-info" id="reader-info" tabindex="-1">
                <h2 class="reader-section-title">基本信息</h2>
                <div class="meta-groups">${detailGroups(x)}</div>
              </section>
              ${bibliography ? `<section class="reader-bibliography" id="reader-bibliography" tabindex="-1">
                <h2 class="reader-section-title">著录文献</h2>
                <div class="meta-groups">${bibliography}</div>
              </section>` : ''}
            </div>
            <div class="reader-aside">
              <section class="reader-media-card" id="reader-media" tabindex="-1">
                <div class="reader-gallery">${imageGallery(x)}</div>
              </section>
              <section class="reader-map-card" id="reader-location" tabindex="-1">
                <h2 class="reader-section-title">所在位置</h2>
                <div class="location-layout">
                  <div class="location-map" id="location-map"></div>
                  <div>
                    <dl class="coord-meta">
                      <div><dt>${refPlaceDt}</dt><dd>${escDisplay(refPlaceLabel)}</dd></div>
                      <div><dt>定位精度</dt><dd>${esc(precisionGroup(x))}</dd></div>
                      ${origPlaceLine}
                      ${dualCoord?`<div><dt>坐标角色</dt><dd>${esc(x.coordRole||'待核')}</dd></div>`:''}
                      ${coordStatus}
                    </dl>
                    <p class="coord-explain">${escDisplay(coordExplain)}</p>
                    <div class="coord-actions">
                      <a class="outline-button" href="${url('map',{entry:x.id})}">在大地图中查看</a>
                      ${dualCoord?`<span class="coord-copy-pair">
                        ${located?'<button class="outline-button" id="copy-coord">复制现存坐标</button>':''}
                        <button class="outline-button" id="copy-orig-coord">复制原址坐标</button>
                      </span>`:located?'<button class="outline-button" id="copy-coord">复制坐标</button>':''}
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </div>
          ${reviewSections}
        </article>
      </div>
    </div></main>`;
}
let readerEvents;
function initReader(x){
  readerEvents=new AbortController();
  const {signal}=readerEvents;
  initGallery(x,signal);
  initTranscript(x);
  if(IS_PUBLIC) Corrections.bind(x);
  setupMap('location-map',[x],'location',x);
  const rail=document.querySelector('.reader-index');
  const toggle=rail.querySelector('.index-toggle');
  const closeIndex=()=>toggle.setAttribute('aria-expanded','false');
  toggle.onclick=()=>{
    toggle.setAttribute('aria-expanded',String(toggle.getAttribute('aria-expanded')!=='true'));
    markSection();
  };
  rail.onkeydown=event=>{
    if(event.key==='Escape'){closeIndex();toggle.focus();}
  };
  rail.onfocusout=event=>{if(!rail.contains(event.relatedTarget))closeIndex();};
  document.querySelector('.reader-page').onpointerdown=event=>{
    if(!rail.contains(event.target))closeIndex();
  };
  const links=[...rail.querySelectorAll('[data-reader-jump]')];
  const sections=links.map(link=>document.getElementById(link.dataset.readerJump));
  // Near the page bottom several headings may share the same scroll position.
  let jumpTarget = null;
  links.forEach((button,i)=>{
    button.onclick=()=>{
      closeIndex();
      sections[i].focus({preventScroll:true});
      sections[i].scrollIntoView({block:'start'});
      jumpTarget = {index:i, y:window.scrollY};
      markSection();
    };
  });
  function markSection(){
    if(jumpTarget && jumpTarget.y !== window.scrollY)jumpTarget = null;
    if(!rail.querySelector('#entry-sections').offsetWidth)return;
    const atEnd=window.scrollY>0&&window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-1;
    let current=0,closest=-Infinity;
    for(let i=1;i<links.length;i++){
      if(!links[i].offsetWidth)continue;
      const top=sections[i].getBoundingClientRect().top;
      if(top>closest&&(top<=95||atEnd)){current=i;closest=top;}
    }
    if(jumpTarget && links[jumpTarget.index].offsetWidth)current = jumpTarget.index;
    links.forEach((link,i)=>{
      if(i===current)link.setAttribute('aria-current','location');
      else link.removeAttribute('aria-current');
    });
  }
  window.addEventListener('scroll',markSection,{passive:true,signal});
  window.addEventListener('resize',markSection,{signal});
  markSection();
  function bindCopy(id,[lat,lon]){
    const button=document.getElementById(id);
    if(!button)return;
    const label=button.textContent;
    let reset;
    button.onclick=async()=>{
      try{
        await navigator.clipboard.writeText(`${lon}, ${lat}`);
        button.textContent='已复制';
      }catch{
        button.textContent='复制失败';
      }
      clearTimeout(reset);
      reset=setTimeout(()=>button.textContent=label,1600);
    };
  }
  bindCopy('copy-coord',mapCoordinate(x));
  bindCopy('copy-orig-coord',[x.origLat,x.origLon]);
}
function aboutPage() {
  const withImages=db.items.filter(x=>(x.images||[]).length).length;
  const withText=db.items.filter(hasBody).length;
  const multiText=db.items.filter(x=>(x.transcripts||[]).filter(t=>(t.body||'').trim()).length>=2).length;
  const withDate=db.items.filter(x=>x.year||x.notBefore||x.notAfter).length;
  const withSize=db.items.filter(x=>x.heightCm||x.widthCm||x.depthCm).length;
  const dualCoord=db.items.filter(x=>x.origLat&&x.origLon).length;
  const precision=Object.fromEntries(precisionOptions.map(level=>[level,db.items.filter(x=>precisionGroup(x)===level).length]));
  const withCoord=db.total-(precision['未定位']||0);
  return `${header('about')}<main class="about-page"><div class="about-intro"><h1>关于数据库</h1><p>本站收录今山西省晋城市六区县（城区、泽州县、高平市、阳城县、陵川县、沁水县）范围内的历代碑碣、墓志、造像、摩崖、经幢、匾额及建筑构件刻铭，时间自魏晋延续至当代。数据库以已出版的地方金石文献与文物普查资料为基础，经过跨书比对、去重合并、地点核查与分类整理，尽量将每通石刻的题名、年代、实物信息、现存地、录文与图版归拢在一处，方便查检与核对。</p></div><div class="about-stats"><div><strong>${fmt(db.total)}</strong><span>碑刻条目</span></div><div><strong>${fmt(withText)}</strong><span>条目有录文</span></div><div><strong>${fmt(withImages)}</strong><span>条目有图版</span></div><div><strong>${fmt(withCoord)}</strong><span>条目已定位</span></div></div><div class="about-grid"><section class="about-card"><h2>资料来源与整理</h2><p>条目主要汇集自《三晋石刻大全》（晋城六县区卷）、《晋城文物通览》、《泽州碑刻大全》、《高平金石志》、《三晋石刻总目·晋城市卷》、《晋城金石志》、《晋城佛教金石录》、《沁水碑刻搜编》、《阳城汤庙碑拓文选》、《陵川历代碑文选》及《中国文物地图集·山西分册》等十余种金石与文物文献。</p><p>整理过程中，对跨书重复著录的条目逐一比对合并，剔除混入的古遗址本体、金属器、砖刻等非石刻记录，并从寺庙、墓葬卷目中补录了附属刻石。同一通石刻的碑阳、碑阴、碑侧通过载体编号彼此关联；不同文献所收录文并列保留（当前有 ${fmt(multiText)} 条收录两版及以上录文），方便读者对照。部分录文经 OCR 识别校理，若与原碑有出入，请以图版和原书为准；尚未找到可靠录文或图版的条目，页面均如实注明。</p></section><section class="about-card"><h2>分类、年代与实物信息</h2><p>条目不再以笼统的“碑碣”一概而论，而是按<strong>形制</strong>（地面立碑、嵌壁刻石、一般碑碣、墓志葬具、匾额楹联、造像、摩崖、经幢石塔、建筑构件等）与<strong>题材</strong>（寺庙宗教、诗文题咏、墓葬哀祭、公共营建、公牍规约、革命纪念、学校科举、德政旌表等）分开归类，并借助实景照片对立碑与嵌壁状态作了逐条核判。</p><p>年代同时著录原碑纪年与公历起止年份，便于跨朝代检索与排序（当前 ${fmt(withDate)} 条已定年代）。实物信息将分散在各书中的尺度整理为高、宽、厚与部件说明（当前 ${fmt(withSize)} 条有结构化尺寸），材质与保存状况归入统一口径，同时保留原书表述。</p></section><section class="about-card"><h2>地点核查与地图阅读</h2><p>条目均已对照现行行政区划核查，并将建筑群（寺院／庙宇）与单体殿宇、遗址分开著录，尽量避免同名异村或邻近同庙在地图上分裂为多个点位。</p><p>地图按证据所能支持的程度分四档展示：参考坐标代表资料支持的地点范围，并非每块碑石的实测点位；未定位条目仅按区县统计。已移藏或出土搬迁的石刻，在条目页同时标示现存地与原址两处坐标（当前共 ${fmt(dualCoord)} 条）。</p><ul>${precisionOptions.map(level=>`<li><span>${level}</span><strong>${fmt(precision[level])} 条</strong></li>`).join('')}</ul><a href="#/map" class="about-link">浏览地图</a></section><section class="about-card"><h2>检索、纠错与版本说明</h2><p>检索支持简繁体通用，可按题名、地点、录文关键词查找，并配合县区、朝代、形制、题材、存佚状态与定位精度组合筛选；地图支持多种底图切换，条目页提供图版缩放、多版录文切换与坐标复制。</p><p>${IS_PUBLIC?'公开展示版仅呈现可公开的条目字段、录文与图版预览。':'审核版保留著录来源、坐标判定依据、考证核查记录与图版复核状态，供内部逐条检查。'}如发现题名、年代、地点、录文有误，或掌握未收录的石刻与现场照片，可在本地预览环境通过条目页的“信息纠错”“补充照片”或“新增石刻”入口提交线索，经核对后并入主库。</p><p>数据更新日期：${esc(db.updated||'未注明')}。</p><a href="#/search" class="about-link">检索条目</a></section></div></main>`;
}

function cleanupMap() { if(map){map.remove();map=null;} tileLayer=undefined;mapLayers=[];mapLabels=[]; }
const osmAttribution=label=>`<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener" title="OpenStreetMap" aria-label="© OpenStreetMap">© ${label}</a>`;
const osmCredit=osmAttribution('OpenStreetMap');
const tdtCredit='<a href="https://www.tianditu.gov.cn/" target="_blank" rel="noopener">© 天地图</a>';
let supportsVector;
function canRenderVector(){
  if(!window.maplibregl || !L.maplibreGL)return false;
  if(supportsVector===undefined){
    const gl=document.createElement('canvas').getContext('webgl2');
    supportsVector=!!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return supportsVector;
}
function baseNotice(message){
  const el=document.getElementById('base-status');
  if(el){delete el.dataset.pause;el.textContent=message;}
}
function mapLabelFont(){
  return getComputedStyle(map.getContainer()).getPropertyValue('--page-font').trim();
}

function mountBasemap(){
  baseNotice('');
  let style=mapKind==='full'&&mapStyle?mapStyle:defaultMapStyle();
  if(mapKind==='result')style='OSM';
  if(style.startsWith('天地图')&&(!hasTdt()||tdtPaused()))style='OSM';
  if(tileLayer && map.hasLayer(tileLayer))map.removeLayer(tileLayer);
  const relief=style==='relief';
  if(style.startsWith('天地图')){
    const owner=map;
    let checking=false;
    const active=()=>map===owner&&tileLayer===current&&owner.hasLayer(current);
    const batches=[];
    function watchedTile(id){
      const layer=makeTdtTile(id);
      let errors=0,loaded=0;
      layer.on('loading',()=>{errors=loaded=0});
      layer.on('tileload',()=>loaded++);
      layer.on('tileerror',async event=>{
        if(!active())return;
        errors++;
        if(checking)return;
        if(errors>3){if(!loaded)pauseTianditu(false);return}
        checking=true;
        // Image errors hide HTTP status. Inspect one failed WMTS response per burst.
        const controller=new AbortController();
        const timer=setTimeout(()=>controller.abort(),3500);
        let daily=false,limited=false;
        try{
          const response=await fetch(event.tile.src,{credentials:'omit',signal:controller.signal});
          limited=response.status===429;
          if(!response.ok||!response.headers.get('content-type')?.startsWith('image/')){
            const body=(await response.text()).slice(0,4096);
            daily=/配额|额度|日.{0,12}(超限|上限|用尽)|访问量.{0,10}(超|限)|quota.{0,20}(exceed|exhaust)|daily limit/i.test(body);
          }
        }catch{/* Cross-origin responses may be opaque. */}
        finally{clearTimeout(timer);checking=false}
        if(!active())return;
        if(daily||limited||batches.some(failed=>failed()))pauseTianditu(daily);
        else baseNotice('部分天地图瓦片加载失败。');
      });
      batches.push(()=>errors>=3&&!loaded);
      return layer;
    }
    const imagery=style==='天地图影像';
    const current=tileLayer=tiandituVector(watchedTile,imagery);
    current.addTo(map);
    return;
  }
  const owner=map;
  const resultMap=mapKind==='result';
  let vector, timer;
  tileLayer=undefined;
  function fallback(){
    if(map!==owner || tileLayer!==vector)return;
    clearTimeout(timer);
    if(resultMap){
      // 检索页不切换到其他底图，保留已加载的矢量瓦片和碑刻标记。
      const el=owner.getContainer();
      if(!el.querySelector('.result-base-status')){
        const status=L.DomUtil.create('div','result-base-status',el);
        status.setAttribute('role','status');
        status.textContent='OSM 底图加载失败';
      }
      return;
    }
    if(vector && owner.hasLayer(vector))owner.removeLayer(vector);
    baseNotice('矢量底图暂不可用，当前显示 OSM 栅格。');
    tileLayer=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
      maxZoom:19,attribution:mapKind==='location'?osmCredit:osmCredit+' · 栅格'
    }).addTo(owner);
  }
  try{
    if(!canRenderVector())return fallback();
    const baseStyle=jinchengStyle();
    if(relief){
      baseStyle.sources.dem={type:'raster-dem',url:'https://tiles.mapterhorn.com/tilejson.json',encoding:'terrarium',tileSize:512,maxzoom:12};
      baseStyle.layers=baseStyle.layers.filter(l=>['ocean','water_polygons','rivers','streams','admin'].includes(l.id)||l.type==='symbol'&&!['poi','roads'].includes(l.id));
      baseStyle.layers.unshift(
        {id:'paper',type:'background',paint:{'background-color':'#eeeade'}},
        {id:'relief',type:'hillshade',source:'dem',paint:{
          'hillshade-shadow-color':'#536862','hillshade-highlight-color':'#fffdf5',
          'hillshade-accent-color':'#a49b84','hillshade-exaggeration':.55}}
      );
    }
    const credit=relief?'<a href="https://mapterhorn.com/attribution">© Mapterhorn</a> · '+osmCredit:osmCredit;
    vector=L.maplibreGL({style:baseStyle,attributionControl:resultMap?false:{customAttribution:credit},
      localIdeographFontFamily:mapLabelFont()});
    tileLayer=vector;
    vector.addTo(owner);
    const gl=vector.getMaplibreMap();
    let failures=0;
    timer=setTimeout(fallback,18000);
    vector.once('remove',()=>clearTimeout(timer));
    gl.on('sourcedata',e=>{
      if(e.sourceId===(relief?'dem':'osm') && e.tile && e.tile.state==='loaded'){
        clearTimeout(timer);
        if(resultMap)owner.getContainer().querySelector('.result-base-status')?.remove();
        failures=0;
      }
    });
    gl.on('error',e=>{
      if(e.sourceId===(relief?'dem':'osm') && ++failures>=3)fallback();
    });
  }catch(error){
    console.warn('OSM 矢量底图初始化失败',error);
    fallback();
  }
}
// 全级别地名按屏幕像素排版。MapLibre 的层级比 Leaflet 小一级。
function tdtLabelStyle(){
  const label=(id,sourceLayer,minzoom,classes,size,color,along=false)=>({
    id,type:'symbol',source:'openmaptiles','source-layer':sourceLayer,minzoom,
    ...(classes?{filter:['in',['get','class'],['literal',classes]]}:{}),
    layout:{
      'text-field':['coalesce',['get','name:zh'],['get','name:zh-Hans'],['get','name'],''],
      'text-font':['Noto Sans Regular'],'text-size':size,'text-padding':6,
      'text-max-width':9,'symbol-placement':along?'line':'point',
      ...(along?{'symbol-spacing':360,'text-max-angle':25}:{})
    },
    paint:{'text-color':color,'text-halo-color':'rgba(255,254,249,.98)','text-halo-width':1.6}
  });
  const scale=(...stops)=>['interpolate',['linear'],['zoom'],...stops];
  const layers=[
    label('shops','poi',15,null,13,'#665749'),
    label('roads','transportation_name',12,null,scale(12,12,16,14),'#65574a',true),
    label('sites','poi',12,['park','place_of_worship','attraction','museum','hospital','school','cemetery','college','university','railway','stadium'],14,'#38695c'),
    label('neighbourhoods','place',12,['hamlet','neighbourhood','quarter','isolated_dwelling','locality'],14,'#504d45'),
    label('streams','waterway',8,['river'],13,'#3d7095',true),
    label('lakes','water_name',7,['lake','reservoir'],13,'#3d7095'),
    label('villages','place',10,['village','suburb'],scale(10,13,14,15),'#5a574f'),
    {...label('tdt-poi','poi',12,null,14,'#38695c'),source:'tdtPlaces'},
    label('towns','place',7,['town'],scale(7,13,11,16),'#474640'),
    label('cities','place',4,['city'],scale(4,14,9,18),'#333734'),
    label('provinces','place',3,['state','province'],16,'#746b62'),
    label('countries','place',0,['country'],16,'#585750')
  ];
  layers.at(-2).maxzoom=7;
  layers.at(-1).maxzoom=5;
  layers.push({id:'tdt-names',source:'tdtNames',type:'symbol',
    layout:{'text-field':['get','name'],'text-font':['Noto Sans Regular'],
      'symbol-sort-key':['get','rank'],'text-padding':5,
      'text-size':['match',['get','rank'],0,17,1,15,14]},
    paint:{'text-color':['match',['get','rank'],0,'#353934',1,'#474640','#555249'],
      'text-halo-color':'rgba(255,254,249,.98)','text-halo-width':1.6}});
  for(const item of layers){
    if(item.id==='tdt-poi'){
      delete item['source-layer'];
      item.paint['text-color']=['case',['get','village'],'#494741','#286555'];
      item.layout['text-radial-offset']=1.2;
    }
    if(item.id==='roads')item.layout['text-field']=['coalesce',['get','name:zh'],['get','name'],['get','ref'],''];
    if(item.id==='shops')item.filter=['!',layers.find(l=>l.id==='sites').filter];
    if(['shops','sites','tdt-poi','neighbourhoods','villages','towns','cities'].includes(item.id)){
      item.layout['text-variable-anchor']=['center','top','bottom','right','left'];
      item.layout['text-radial-offset']??=.95;
    }
  }
  // Transparent symbols reserve space for Leaflet badges in MapLibre's collision index.
  layers.push({id:'badges',type:'symbol',source:'badges',
    layout:{'text-field':['get','box'],'text-font':['Noto Sans Regular'],
      'text-size':['get','size'],'text-allow-overlap':true,'text-padding':3},
    paint:{'text-opacity':0}});
  return {version:8,sources:{
    tdtNames:{type:'geojson',data:{type:'FeatureCollection',features:[]}},
    tdtPlaces:{type:'geojson',data:{type:'FeatureCollection',features:[]}},
    badges:{type:'geojson',data:{type:'FeatureCollection',features:[]}},
    openmaptiles:{type:'vector',url:'https://tiles.openfreemap.org/planet'}},
    glyphs:'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',layers};
}

// GeoWTFS PTLD v5: 19 字节头，后接 SDK 的 PBPOITile；只读取点注记。
function decodePlaceTile(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  if(view.getUint32(0)!==0x50544c44||bytes[4]!==5)throw Error('地名瓦片格式不支持');
  const end=19+view.getUint32(15,true);
  if(end>bytes.length)throw Error('地名瓦片不完整');
  const decoder=new TextDecoder(),features=[];
  function fields(start,limit,accept){
    let pos=start;
    function integer(){
      let value=0;
      for(let shift=0;shift<70&&pos<limit;shift+=7){
        const b=bytes[pos++];
        value+=(b&127)*2**shift;
        if(b<128)return value;
      }
      throw Error('地名编码异常');
    }
    while(pos<limit){
      const tag=integer(),wire=tag&7;
      if(wire===0){accept(tag>>>3,integer());continue}
      const length=wire===2?integer():wire===1?8:wire===5?4:-1;
      if(length<0||pos+length>limit)throw Error('地名字段异常');
      accept(tag>>>3,pos,pos+length);
      pos+=length;
    }
  }
  fields(19,end,(field,start,stop)=>{
    if(field!==4)return;
    let name,lon,lat,type;
    fields(start,stop,(id,a,b)=>{
      if(id===2)name=decoder.decode(bytes.subarray(a,b)).trim();
      if(id===3&&b-a>=16){lon=view.getFloat64(a,true);lat=view.getFloat64(a+8,true)}
      if(id===4)type=a;
    });
    if(type===0&&name&&Math.abs(lon)<=180&&Math.abs(lat)<=90){
      const rank=/[省市区县旗]$/.test(name)?0:/[乡镇]$/.test(name)?1:2;
      features.push({type:'Feature',properties:{name,rank},geometry:{type:'Point',coordinates:[lon,lat]}});
    }
  });
  return features;
}

// 经纬度网格不同于墨卡托底图。仅请求可见范围，限制大屏单次请求量。
function placeTiles(bounds,zoom){
  let level=zoom===13||zoom===14?zoom:Math.min(15,zoom-1);
  const limit=zoom===13||zoom===14?32:16;
  while(level>0){
    const n=2**level,step=360/n;
    const left=Math.floor((bounds.getWest()+180)/step),right=Math.ceil((bounds.getEast()+180)/step);
    const top=Math.max(0,Math.floor((90-bounds.getNorth())/step)),bottom=Math.min(n/2,Math.ceil((90-bounds.getSouth())/step));
    if((right-left)*(bottom-top)<=limit||level===1){
      const tiles=[];
      for(let x=left;x<right;x++)for(let y=top;y<bottom;y++)tiles.push([level,((x%n)+n)%n,y].join(','));
      return tiles;
    }
    level--;
  }
  return [];
}
const placeCache=new Map(),searchViews=[];
async function loadPlaceNames(bounds,zoom,signal){
  const queue=placeTiles(bounds,zoom),unique=new Map();
  let failures=0;
  async function worker(){
    while(queue.length&&!signal.aborted){
      const tile=queue.shift();
      let points=placeCache.get(tile);
      if(!points){
        try{
          const url=tdtUrl('names/'+tile,'https://t0.tianditu.gov.cn/mapservice/GetTiles?lxys='+tile+'&VERSION=1.0.0');
          const response=await fetch(url,{signal,credentials:'omit'});
          if(!response.ok)throw Error();
          points=decodePlaceTile(new Uint8Array(await response.arrayBuffer()));
          if(placeCache.size>=160)placeCache.delete(placeCache.keys().next().value);
          placeCache.set(tile,points);
        }catch{failures++;continue}
      }
      for(const f of points){
        const [x,y]=f.geometry.coordinates;
        if(bounds.contains([y,x]))unique.set(f.properties.name+'@'+x+','+y,f);
      }
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  return {features:[...unique.values()],failures};
}
// 天地图检索按视窗和关键词返回地点，不向服务发送碑刻记录。
async function fetchTdtPlaces(bounds,level,signal,terms,viewport){
  const mapBound=[bounds.getWest(),bounds.getSouth(),bounds.getEast(),bounds.getNorth()].map(n=>n.toFixed(4)).join(',');

  const places=new Map();
  let succeeded=false;
  async function search(keyWord){
    const hit=searchViews.find(v=>v.term===keyWord&&v.bounds.contains(viewport)&&level-v.level<2);
    if(hit){
      for(const [id,f] of hit.points)places.set(id,f);
      succeeded=true;
      return;
    }
    const points=new Map();
    const postStr=JSON.stringify({queryType:2,keyWord,mapBound,level,start:0,count:100,show:1});
    const query=new URLSearchParams({postStr});
    const response=await fetch(tdtUrl('search?'+query,'https://api.tianditu.gov.cn/v2/search?type=query&'+query),{signal,credentials:'omit'});
    if(!response.ok)throw Error('地名服务不可用');
    const data=await response.json();
    if(String(data.status?.infocode??'1000')!=='1000')throw Error('地名检索失败');
    succeeded=true;
    for(const poi of data.pois||[]){
      const [lon,lat]=String(poi.lonlat||'').trim().split(/[,\s]+/).map(Number);
      const name=poi.name?.trim();
      if(!name||!Number.isFinite(lat)||!Number.isFinite(lon)||!bounds.contains([lat,lon]))continue;
      const village=/村$/.test(name);
      if(!village&&!/(?:庙|寺|公园|学校|医院|小学|中学|大学|学院|卫生院|博物馆|遗址|景区)$/.test(name))continue;
      const id=name+'@'+lon.toFixed(3)+','+lat.toFixed(3);
      points.set(id,{type:'Feature',properties:{name,village},geometry:{type:'Point',coordinates:[lon,lat]}});
    }
    for(const [id,f] of points)places.set(id,f);
    searchViews.unshift({term:keyWord,level,bounds,points});
    if(searchViews.length>40)searchViews.pop();
  }
  // 每次至多两个并发，切换视图时立即停止。
  for(let i=0;i<terms.length&&!signal.aborted;i+=2){
    await Promise.allSettled(terms.slice(i,i+2).map(search));
    if(!succeeded)throw Error('地名服务不可用');
  }
  return {type:'FeatureCollection',features:[...places.values()]};
}

function tiandituVector(watchedTile,imagery){
  const group=L.layerGroup([watchedTile(imagery?'img':'vec')]);
  function labelsUnavailable(){
    if(mapKind==='location')group.addLayer(watchedTile('cva'));
    else baseNotice('矢量标注暂不可用，当前仅显示底图。');
  }
  if(!canRenderVector()){labelsUnavailable();return group}
  // OpenFreeMap 的矢量标注需要注明 OpenMapTiles 和 OpenStreetMap。
  const osmLabel=mapKind==='location'?osmAttribution('OSM'):osmCredit;
  const credit='<span class="vector-credit"><a href="https://openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> · '+osmLabel+'</span>';
  let vector, timer, failed=false;
  const owner=map;
  group.reserveLabels=()=>{
    if(!vector||map!==owner)return;
    const source=vector.getMaplibreMap()?.getSource('badges');
    if(!source)return;
    const features=mapLayers.map(marker=>{
      const {iconAnchor:[x,y],iconSize:[w,h]}=marker.options.icon.options;
      const pixel=owner.latLngToContainerPoint(marker.getLatLng()).add([w/2-x,h/2-y]);
      const {lng,lat}=owner.containerPointToLatLng(pixel);
      return {type:'Feature',geometry:{type:'Point',coordinates:[lng,lat]},
        properties:{box:w>h?'口口口':'口',size:w>h?35:w-1}};
    });
    if(mapKind==='location')owner.eachLayer(layer=>{
      if(layer instanceof L.CircleMarker){
        const {lng,lat}=layer.getLatLng();
        features.push({type:'Feature',properties:{box:'口',size:22},geometry:{type:'Point',coordinates:[lng,lat]}});
      }
    });
    source.setData({type:'FeatureCollection',features});
  };
  let pending,request;
  let originalFilters;
  let visible=mapKind!=='location';
  const observer=visible||!window.IntersectionObserver?null:new IntersectionObserver(([entry])=>{
    visible=entry.isIntersecting;
    schedule();
  });
  if(!observer)visible=true;
  function stopLoading(){
    clearTimeout(pending);
    request?.abort();
    request=null;
  }
  function schedule(){
    stopLoading();
    if(!vector||!visible||failed||!owner.hasLayer(group))return;
    const level=Math.min(owner.getZoom(),18);
    const current=vector,gl=current.getMaplibreMap();
    if(!gl?.getSource('tdtNames'))return;
    const bounds=owner.getBounds();
    const terms=level>=15?['庙','寺','公园','学校','医院']:level>=13?['庙','寺']:[];
    if(!terms.length)gl.getSource('tdtPlaces').setData({type:'FeatureCollection',features:[]});
    pending=setTimeout(async()=>{
      const controller=request=new AbortController(),signal=controller.signal;
      const timerId=setTimeout(()=>controller.abort(),9500);
      const active=()=>request===controller&&vector===current&&!signal.aborted;
      let names=[],pois=[];
      function draw(){
        if(!active())return;
        const labels=new Set(names.map(f=>f.properties.name));
        const extra=pois.filter(f=>!labels.has(f.properties.name));
        gl.getSource('tdtPlaces').setData({type:'FeatureCollection',features:extra});
      }
      const places=loadPlaceNames(bounds,level,signal).then(result=>{
        if(!active())return;
        names=result.features;
        gl.getSource('tdtNames').setData({type:'FeatureCollection',features:names});
        const exclude=names.length?['!', ['in',['coalesce',['get','name:zh'],['get','name:zh-Hans'],['get','name'],''],['literal',[...new Set(names.map(f=>f.properties.name))]]]]:null;
        for(const id of ['villages','towns','cities','neighbourhoods','provinces','countries']){
          const filter=originalFilters.get(id);
          gl.setFilter(id,exclude?['all',filter,exclude]:filter);
        }
        draw();
      });
      const search=terms.length?fetchTdtPlaces(bounds.pad(.16),level,signal,terms,bounds).then(data=>{
        pois=data.features;
        draw();
      }):null;
      await Promise.allSettled([places,search]);
      if(active())draw();
      clearTimeout(timerId);
    },600);
  }
  function addVector(){
    let current;
    const fallback=()=>{
      if(!owner.hasLayer(group)||vector!==current)return;
      failed=true;
      clearTimeout(timer);
      stopLoading();
      vector=null;
      if(current)group.removeLayer(current);
      labelsUnavailable();
    };
    try{
      const style=tdtLabelStyle();
      if(imagery){
        for(const layer of style.layers){
          if(layer.id==='badges')continue;
          layer.paint['text-color']='#fff';
          layer.paint['text-halo-color']='rgba(28,34,30,.92)';
        }
      }
      originalFilters=new Map(style.layers.map(l=>[l.id,l.filter]));
      current=vector=L.maplibreGL({style,interactive:false,
        attributionControl:{customAttribution:credit},fadeDuration:0,
        localIdeographFontFamily:mapLabelFont()});
      group.addLayer(current);
      current.getContainer().classList.add('tdt-overview');
      const gl=current.getMaplibreMap();
      timer=setTimeout(fallback,12000);
      gl.once('load',()=>{
        if(current!==vector)return;
        clearTimeout(timer);
        group.reserveLabels();
        schedule();
      });
      // 单张地图瓦片的偶发失败不应中断全部矢量标注。
      let errors=0;
      gl.on('sourcedata',e=>{if(e.sourceId==='openmaptiles'&&e.tile?.state==='loaded')errors=0});
      gl.on('error',e=>{if(!e.tile||++errors>=3)fallback()});
      gl.on('webglcontextlost',fallback);
    }catch{fallback()}
  }
  group.on('add',()=>{
    observer?.observe(owner.getContainer());
    owner.on('movestart',stopLoading);
    owner.on('moveend',schedule);
    addVector();
  });
  group.on('remove',()=>{
    observer?.disconnect();
    owner.off('movestart',stopLoading);
    owner.off('moveend',schedule);
    clearTimeout(timer);
    clearTimeout(pending);
    request?.abort();
    request=null;
    vector=null;

  });
  return group;
}

function makeTdtTile(layer){
  return L.tileLayer(tdtUrl(layer+'/{z}/{x}/{y}',`https://t{s}.tianditu.gov.cn/${layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`),{className:layer==='vec'?'tdt-vector':layer==='cva'?'tdt-labels':'',subdomains:'01234567',maxNativeZoom:18,maxZoom:19,attribution:tdtCredit});
}
let tileLayer = null;
function median(values){
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted.length?sorted[Math.floor((sorted.length-1)/2)]:null;
}
function groupCenter(items, county='', mode='search'){
  let points=items.filter(x=>activeHasCoord(x,mode)&&activePrecision(x,mode)!=='未定位');
  if(!points.length&&county)points=db.items.filter(x=>activeCounty(x,mode)===county&&activeHasCoord(x,mode)&&activePrecision(x,mode)!=='未定位');
  if(!points.length)points=items.filter(x=>activeHasCoord(x,mode));
  return points.length?[median(points.map(x=>activeCoordinate(x,mode)[0])),median(points.map(x=>activeCoordinate(x,mode)[1]))]:[35.50,112.85];
}
function administrativeCenter(group, mode='search'){
  if(group.level==='county'||group.level==='unlocated')return adminSeats?.county[group.county]||groupCenter(group.items,group.county,mode);
  if(group.level==='town')return adminSeats?.town[group.county]?.[group.label]||groupCenter(group.items,group.county,mode);
  return groupCenter(group.items,group.county,mode);
}
function mapStage(zoom){return zoom<11?'county':zoom<13?'town':zoom<16?'village':'point';}
function groupDescriptor(x,stage,mode='search'){
  const county=activeCounty(x,mode)||'县区未详',town=activeTown(x,mode).trim(),village=activeVillage(x,mode).trim();
  const tier=activePrecision(x,mode),hasC=activeHasCoord(x,mode),refLabel=activeRefLabel(x,mode);
  if(stage==='county')return {key:JSON.stringify(['county',county]),label:county,level:'county',county};
  if(tier==='未定位')return {key:JSON.stringify(['unlocated',county]),label:`${county}·未定位`,level:'unlocated',county};
  if(stage==='town'){
    if(town&&adminSeats?.town[county]?.[town])return {key:JSON.stringify(['town',county,town]),label:town,level:'town',county};
    if(tier==='具体地点'&&hasC){
      const [lat,lon]=activeCoordinate(x,mode);
      return {key:JSON.stringify(['point',lat,lon]),label:refLabel||'具体地点',level:'point',county};
    }
    if(tier==='村级参考'&&hasC){
      const [lat,lon]=activeCoordinate(x,mode);
      return {key:JSON.stringify(['village-point',county,lat,lon]),label:village||refLabel||'村级参考点',level:'village',county};
    }
    return {key:JSON.stringify(['unlocated',county]),label:`${county}·未定位`,level:'unlocated',county};
  }
  if(tier==='具体地点'&&hasC){
    const [lat,lon]=activeCoordinate(x,mode);
    return {key:JSON.stringify(['point',lat,lon]),label:refLabel||'具体地点',level:'point',county};
  }
  if(tier==='乡镇参考')return town&&adminSeats?.town[county]?.[town]
    ?{key:JSON.stringify(['town',county,town]),label:town,level:'town',county}
    :{key:JSON.stringify(['unlocated',county]),label:`${county}·未定位`,level:'unlocated',county};
  if(stage==='village'||tier==='村级参考'){
    if(hasC){
      const [lat,lon]=activeCoordinate(x,mode);
      return {key:JSON.stringify(['village-point',county,lat,lon]),label:village||refLabel||'村级参考点',level:'village',county};
    }
    if(town&&adminSeats?.town[county]?.[town])return {key:JSON.stringify(['village-unknown',county,town]),label:town,level:'town',county};
    return {key:JSON.stringify(['unlocated',county]),label:`${county}·未定位`,level:'unlocated',county};
  }
  const [lat,lon]=activeCoordinate(x,mode);
  return {key:JSON.stringify(['point',lat,lon]),label:refLabel||'具体地点',level:'point',county};
}
function nextGroupZoom(stage,items,mode='search'){
  if(stage==='county')return 11;
  if(stage==='town'&&items.some(x=>['村级参考','具体地点'].includes(activePrecision(x,mode))))return 13;
  if(stage==='village'&&items.some(x=>activePrecision(x,mode)==='具体地点'))return 16;
  return null;
}
function groupPopup(group, mode='search'){
  const ranked=[...group.items].sort((a,b)=>{
    const score=searchTerms.length ? matchScores.get(b)-matchScores.get(a) : 0;
    return score || sortYear(a)-sortYear(b) || a.id.localeCompare(b.id);
  });
  const links=ranked.slice(0,100).map(x=>{
    const lost=x.status==='不存'?'<span class="cluster-lost">（不存）</span>':'';
    const reloc=hasDistinctOrigCoord(x)?`<em class="reloc-tag">${mode==='map'&&mapCoordMode==='original'?'原址':'移藏'}</em>`:'';
    const sub=group.sharedReference?` · ${esc([activeTown(x,mode),activeVillage(x,mode)].filter(Boolean).join(' · '))}`:'';
    return `<a target="_blank" rel="noopener" href="${esc(recordLink(x))}">${escDisplay(x.title||'无题名碑刻')}${reloc} <small>${esc(x.id)}${sub}</small>${lost}</a>`;
  }).join('');
  return `<div class="map-tooltip"><strong>${escDisplay(group.label)}：${fmt(group.items.length)} 条</strong>${group.sharedReference?'<p class="shared-reference-note">这些记录共用参考坐标，村名和归属以各条记录为准。</p>':''}<div class="cluster-list">${links}${group.items.length>100?`<span>其余 ${fmt(group.items.length-100)} 条可在检索结果中查看。</span>`:''}</div></div>`;
}
function villageGroupLabel(group, mode='search'){
  const names=group.items.map(x=>villageIdentity(activeVillage(x,mode))).filter(Boolean);
  const towns=new Set(group.items.map(x=>String(activeTown(x,mode)||'').trim()).filter(Boolean));
  const known=new Set(names);
  // Some source places repeat the final 镇 from the township, e.g. 北石店镇镇北石店村.
  // Resolve the prefix only when another record at this very point supplies the shorter name.
  const town=towns.size===1?[...towns][0]:'';
  const displayNames=names.map(name=>town.endsWith('镇')&&name.startsWith('镇')&&known.has(name.slice(1))?name.slice(1):name);
  const identities=new Set(displayNames);
  group.sharedReference=identities.size>1||towns.size>1;
  if(group.sharedReference)return '共用参考点';
  const counts=new Map();
  for(const name of displayNames)counts.set(name,(counts.get(name)||0)+1);
  return [...counts].sort((a,b)=>b[1]-a[1]||a[0].length-b[0].length)[0]?.[0]||group.label;
}
function normalizeExactLandmark(x, mode='search'){
  let raw=activeRefLabel(x,mode).trim();
  if(raw.includes('/'))raw=raw.split('/').pop().trim();
  raw=raw.replace(/[（(][^）)]*[）)]/g,'').replace(/(?:院内|内|正殿.*|后殿.*|前殿.*|大雄宝殿.*|后院.*|前院.*|西廊.*|东廊.*|鼓楼.*|碑厅.*|中央殿.*|西山墙.*|东山墙.*|正门.*|东石柱|西石柱|石柱)$/,'').trim();
  let core=raw.replace(/^(?:晋城市|城区|泽州县|高平市|阳城县|陵川县|沁水县)(?!(?:博物馆|纪念馆|文庙|碑林|陵园))|^县城(?:西北隅|东南隅|东北隅|西南隅|内)?/,'');
  core=core.replace(/^[\u4e00-\u9fa5]{1,6}(?:街道办事处|街道|镇|乡)/,'').replace(/^[\u4e00-\u9fa5]{1,6}(?:社区|村)/,'');
  const m=(core||raw).match(/([\u4e00-\u9fa5]{1,10}?(?:博物馆|纪念馆|文庙|寺|庙|观|宫|祠|庵|禅院|院|塔|石窟|窟|洞|桥|阁|楼|亭|堂|堡|碑林|陵园|遗址|旧址|书院|学校))/);
  if(m){
    const name=m[1].replace(/^(?:县城|村内|村东|村西|村南|村北|山麓|山上|山顶)/,'');
    if(name.length>=2)return name;
  }
  const t=String(x.temple||'').trim().replace(/^(?:县城(?:西北隅|内)?|[\u4e00-\u9fa5]{1,5}[镇乡村])/,'');
  if(t.length>=2)return t;
  return raw;
}
const GENERIC_EXACT_NAMES=new Set(['玉皇庙','关帝庙','汤帝庙','成汤庙','汤王庙','二仙庙','东岳庙','天齐庙','龙王庙','五龙庙','三教堂','三官庙','土地庙','大庙','祖师庙','玄帝庙','真武庙','佛堂','观音堂','观音庙','炎帝庙','神农庙','崔府君庙','府君庙','白龙庙','老爷庙','老君庙','圣母庙','娘娘庙','财神庙','药王庙','马王庙','虫王庙','大王庙','卫公庙','仙师庙','观音阁','文昌阁','魁星阁','三官阁','祖师阁','春秋阁','玄帝阁','白衣阁','南阁','北阁','东阁','西阁']);
function formatExactEntityName(entity, village){
  const e=String(entity||'').trim();
  if(!e)return '';
  const v=String(village||'').trim().replace(/(?:自然村|行政村|社区|村)$/,'');
  if(GENERIC_EXACT_NAMES.has(e)&&v&&v.length>=2&&!e.startsWith(v))return `${v}${e}`;
  return e;
}
function exactPlaceLabel(items, mode='search'){
  const isOrig=mode==='map'&&mapCoordMode==='original';
  if(!isOrig){
    // 1. 优先展示所属【寺院／庙宇】
    const templeCounts=new Map();
    for(const x of items){
      const t=formatExactEntityName(x.temple,activeVillage(x,mode));
      if(t)templeCounts.set(t,(templeCounts.get(t)||0)+1);
    }
    const [tBest,tCount]=[...templeCounts].sort((a,b)=>b[1]-a[1]||a[0].length-b[0].length)[0]||[];
    if(tBest&&(items.length===1||tCount>=Math.ceil(items.length/2)))return tBest;

    // 2. 仅当无所属寺院时，展示独立单体【遗址／建筑】（如观音阁、博物馆、烈士陵园等）
    const siteCounts=new Map();
    for(const x of items){
      if(String(x.temple||'').trim())continue;
      const s=formatExactEntityName(x.site,activeVillage(x,mode));
      if(s)siteCounts.set(s,(siteCounts.get(s)||0)+1);
    }
    const [sBest,sCount]=[...siteCounts].sort((a,b)=>b[1]-a[1]||a[0].length-b[0].length)[0]||[];
    if(sBest&&(items.length===1||sCount>=Math.ceil(items.length/2)))return sBest;
    if(tBest&&tCount>=2)return `${tBest}等`;
  }
  // 3. 回退至参考地点或规范化地标名
  const labels=items.map(x=>activeRefLabel(x,mode).trim()).filter(Boolean);
  const counts=new Map();
  for(const label of labels)counts.set(label,(counts.get(label)||0)+1);
  const [best,count]=[...counts].sort((a,b)=>b[1]-a[1]||a[0].length-b[0].length)[0]||[];
  if(best&&count>=Math.ceil(items.length/2))return best;
  if(items.length===1)return activeRefLabel(items[0],mode)||'具体地点';
  const normCounts=new Map();
  for(const x of items){
    const n=normalizeExactLandmark(x,mode);
    if(n)normCounts.set(n,(normCounts.get(n)||0)+1);
  }
  const [nBest,nCount]=[...normCounts].sort((a,b)=>b[1]-a[1]||a[0].length-b[0].length)[0]||[];
  if(nBest&&nCount>=Math.ceil(items.length/2))return nBest;
  if(nBest&&nCount>=2)return `${nBest}等`;
  return best||'具体地点';
}
function fitResultPage(){
  const located=mapItems.filter(x=>hasCoord(x)&&precisionGroup(x)!=='未定位');
  const bounds=L.latLngBounds(located.map(mapCoordinate));
  const padding=L.point(46,54);
  let zoom=located.length?16:10;
  // 县、乡聚合点可能在原始坐标范围之外，缩小时也要容纳新层级的标记。
  while(true){
    for(const group of markerGroups(zoom,'search').values()){
      bounds.extend(group.clusterCenter||administrativeCenter(group,'search'));
    }
    const next=map.getBoundsZoom(bounds,false,padding.multiplyBy(2));
    if(next>=zoom)break;
    zoom=next;
  }
  map.fitBounds(bounds,{padding,maxZoom:zoom,animate:false});
}
function setupMap(elementId, items, kind, focus) {
  const el=document.getElementById(elementId); if(!el||typeof L==='undefined') return;
  mapKind=kind; mapItems=items;
  const opts={zoomControl:false,preferCanvas:true,minZoom:2,maxZoom:19};
  map=L.map(el,opts);
  map.attributionControl.setPrefix(false);
  // Leaflet 在图层来源间自动插入逗号，只替换分隔文本，保留来源链接。
  if(kind!=='result'){
    const credits=map.attributionControl.getContainer();
    const separator=new MutationObserver(()=>{
      for(const node of credits.childNodes){
        if(node.nodeType===Node.TEXT_NODE&&node.data===', ')node.data=' · ';
      }
    });
    separator.observe(credits,{childList:true});
    map.once('unload',()=>separator.disconnect());
  }
  const focusCenter=focus?(precisionGroup(focus)==='未定位'?adminSeats?.county[focus.county]||groupCenter([],focus.county):mapCoordinate(focus)):null;
  if(kind==='location') map.setView(focusCenter,precisionGroup(focus)==='未定位'?10:coarse(focus)?12:15);
  else if(focus) map.setView(focusCenter,precisionGroup(focus)==='未定位'?11:13);
  else if(kind==='result'){
    map.attributionControl.addAttribution(osmCredit);
    fitResultPage();
    map.on('resize',fitResultPage);
  }
  else if(mapViewport && mapViewport.kind===kind) map.setView(mapViewport.center,mapViewport.zoom);
  else {
    const sidebar=kind==='full'&&!sidebarState.map.collapsed?document.querySelector('.map-sidebar'):null;
    const inset=sidebar?sidebar.offsetWidth+40:0;
    map.fitBounds([[35.20,111.89],[36.04,113.63]],{paddingTopLeft:[16+inset,16],paddingBottomRight:[16,16]});
  }
  const owner=map;
  function mountWhenReady(){
    // MapLibre caches glyphs on first draw. Wait for the map typeface before drawing labels.
    const mount=()=>{
      clearTimeout(timeout);
      if(map!==owner || tileLayer)return;
      mountBasemap();
      tileLayer?.reserveLabels?.();
    };
    const timeout=setTimeout(mount,1500);
    if(document.fonts)document.fonts.load('400 14px "Source Han Sans SC"','晋城').then(mount,mount);
    else mount();
  }
  if(kind==='location'&&window.IntersectionObserver){
    const onScreen=new IntersectionObserver(([entry])=>{
      if(!entry.isIntersecting||map!==owner)return;
      onScreen.disconnect();
      mountWhenReady();
    });
    owner.once('unload',()=>onScreen.disconnect());
    onScreen.observe(el);
  }else mountWhenReady();
  const zoom=L.control.zoom({position:'bottomright',zoomInTitle:'放大',zoomOutTitle:'缩小'}).addTo(map);
  if(kind==='full'){
    const tools=document.querySelector('.map-tools');
    tools.append(zoom.getContainer());
    const attribution=map.attributionControl.getContainer();
    const measure=()=>tools.style.setProperty('--credit-height',attribution.offsetHeight+'px');
    measure();
    if(window.ResizeObserver){
      const observer=new ResizeObserver(measure);
      observer.observe(attribution);
      map.once('unload',()=>observer.disconnect());
    }
  }
  if(kind==='location') {
    const precColor=precisionGroup(focus)==='具体地点'?'#a5130e':precisionGroup(focus)==='村级参考'?'#2c6e63':'#617480';
    if(precisionGroup(focus)==='未定位'){
      const lost=focus.status==='不存';
      L.circleMarker(focusCenter,{radius:10,color:lost?precColor:'#fff',weight:2,dashArray:lost?'4 3':undefined,fillColor:lost?'#fff':precColor,fillOpacity:1}).addTo(map).bindPopup(`${escDisplay(focus.title)}：未定位，按${esc(focus.county)}定位展示。`);
    }else{
      const lost=focus.status==='不存';
      const isDual=hasDistinctOrigCoord(focus);
      const curLabel=escDisplay(focus.referencePlace||focus.place||focus.title);
      const curMarker=L.circleMarker(focusCenter,{radius:9,color:lost?precColor:'#fff',weight:2,dashArray:lost?'4 3':undefined,fillColor:lost?'#fff':precColor,fillOpacity:1}).addTo(map).bindPopup(`${isDual?'现存地点：':''}${curLabel}（${esc(precisionGroup(focus))}）`);
      if(isDual) curMarker.bindTooltip(`现存：${curLabel}`,{permanent:true,direction:'top',offset:[0,-8],className:'dual-point-label current'});
    }
    if(hasDistinctOrigCoord(focus)){
      const origLatLng=[focus.origLat,focus.origLon];
      const origLabel=escDisplay(focus.originalPlace||'原址');
      const origMarker=L.circleMarker(origLatLng,{radius:8,color:'#fff',weight:2,fillColor:'#2b6cb0',fillOpacity:.95}).addTo(map).bindPopup(`原址地点：${origLabel}`);
      origMarker.bindTooltip(`原址：${origLabel}`,{permanent:true,direction:'bottom',offset:[0,8],className:'dual-point-label orig'});
      if(precisionGroup(focus)!=='未定位'){
        L.polyline([origLatLng,focusCenter],{color:'#2b6cb0',weight:2,dashArray:'4 5',opacity:.75}).addTo(map);
        map.fitBounds([origLatLng,focusCenter],{padding:[40,40],maxZoom:15,animate:false});
      }
    }
  } else {
    renderMarkers();
    map.on('moveend',renderMarkers);
    if(focus){
      const precColor=precisionGroup(focus)==='具体地点'?'#a5130e':precisionGroup(focus)==='村级参考'?'#2c6e63':'#617480';
      const popup=`<strong>${escDisplay(focus.title)}</strong><br>${esc(precisionGroup(focus))}<br><a target="_blank" rel="noopener" href="${esc(recordLink(focus))}">查看条目详情</a>`;
      // 从条目跳转而来的高亮只跟随本次弹窗，不参与点簇渲染。
      const owner=map, focusZoom=owner.getZoom();
      const lost=focus.status==='不存';
      const highlight=precisionGroup(focus)==='未定位'?null:L.circleMarker(focusCenter,{
        radius:12,color:lost?precColor:'#76100c',weight:3,dashArray:lost?'5 4':undefined,
        fillColor:lost?'#fff':precColor,fillOpacity:lost?1:.9,interactive:false
      }).addTo(owner);
      const detail=L.popup().setLatLng(focusCenter).setContent(popup);
      const clearOnZoomOut=()=>{if(owner.getZoom()<focusZoom)detail.remove()};
      owner.on('zoomend',clearOnZoomOut);
      detail.once('remove',()=>{
        owner.off('zoomend',clearOnZoomOut);
        highlight?.remove();
      });
      detail.openOn(owner);
    }
  }
  setTimeout(()=>map&&map.invalidateSize(),80);
}
function urbanClusterLabel(items, mode='search'){
  const refs=items.map(x=>(activeRefLabel(x,mode)||activeVillage(x,mode)||activeTown(x,mode)||'').trim()).filter(Boolean);
  const unique=new Set(refs);
  if(unique.size===1)return refs[0];
  const counts=new Map();
  for(const name of refs)counts.set(name,(counts.get(name)||0)+1);
  const top=[...counts].sort((a,b)=>b[1]-a[1]||a[0].length-b[0].length)[0]?.[0];
  return top?`城区 · ${top}一带`:'城区聚集点';
}
function clusterUrbanItems(items, zoom, mode='search'){
  const radius=zoom<13?54:44;
  const sorted=[...items].sort((a,b)=>{const [la,oa]=activeCoordinate(a,mode),[lb,ob]=activeCoordinate(b,mode);return (oa-ob)||(la-lb);});
  const clusters=[];
  for(const item of sorted){
    const [lat,lon]=activeCoordinate(item,mode);
    const pt=map.project([lat,lon],zoom);
    let best=null,bestDist=radius;
    for(const c of clusters){
      const d=Math.hypot(pt.x-c.px,pt.y-c.py);
      if(d<bestDist){bestDist=d;best=c;}
    }
    if(best){
      const n=best.items.length;
      best.px=(best.px*n+pt.x)/(n+1);
      best.py=(best.py*n+pt.y)/(n+1);
      best.latSum+=lat;
      best.lonSum+=lon;
      best.items.push(item);
      if(best.status!==(item.status||'未知'))best.status='混合';
    }else{
      clusters.push({px:pt.x,py:pt.y,latSum:lat,lonSum:lon,items:[item],status:item.status||'未知'});
    }
  }
  return clusters.map((c,idx)=>{
    const hasExact=c.items.some(x=>activePrecision(x,mode)==='具体地点');
    const hasVillage=c.items.some(x=>activePrecision(x,mode)==='村级参考');
    const level=hasExact?'point':hasVillage?'village':'town';
    const center=[c.latSum/c.items.length,c.lonSum/c.items.length];
    const coords=new Set(c.items.map(x=>activeCoordinate(x,mode).join(',')));
    return {
      key:`urban-cluster-${zoom}-${idx}`,
      baseKey:`urban-cluster-${zoom}-${idx}`,
      label:urbanClusterLabel(c.items,mode),
      level,
      county:'城区',
      status:c.status,
      items:c.items,
      urbanCluster:true,
      multiPoint:coords.size>1,
      sharedReference:coords.size>1,
      clusterCenter:center,
    };
  });
}
function markerGroups(zoom,mode){
  const stage=mapStage(zoom),groups=new Map();
  const urbanPool=[];
  for(const item of mapItems) {
    if(activeCounty(item,mode)==='城区'&&zoom>=11&&zoom<15&&activeHasCoord(item,mode)&&activePrecision(item,mode)!=='未定位'){
      urbanPool.push(item);
      continue;
    }
    const descriptor=groupDescriptor(item,stage,mode);
    const status=item.status||'未知',key=descriptor.key;
    if(!groups.has(key))groups.set(key,{...descriptor,baseKey:descriptor.key,status,items:[]});
    else if(groups.get(key).status!==status)groups.get(key).status='混合';
    groups.get(key).items.push(item);
  }
  for(const group of groups.values()){
    if(group.level==='point')group.label=exactPlaceLabel(group.items,mode);
    if(group.level==='village')group.label=villageGroupLabel(group,mode);
  }
  if(urbanPool.length){
    for(const uc of clusterUrbanItems(urbanPool,zoom,mode)) groups.set(uc.key,uc);
  }
  return groups;
}

function resultZoomCenter(group,zoom,mode,fallback){
  // 城区会在新层级重新聚合，按记录追踪，不能沿用旧点簇的编号。
  const members=new Set(group.items),targets=[];
  for(const child of markerGroups(zoom,mode).values()){
    const count=child.items.reduce((n,item)=>n+Number(members.has(item)),0);
    if(!count)continue;
    const center=child.clusterCenter||administrativeCenter(child,mode);
    targets.push({point:map.project(center,zoom),count,level:child.level});
  }
  const located=targets.filter(t=>t.level!=='unlocated');
  const points=located.length?located:targets;
  if(!points.length)return fallback;
  const bounds=L.bounds(points.map(t=>t.point)),mid=bounds.getCenter();
  const size=map.getSize(),span=bounds.getSize();
  // 分屏时若无法容纳全部子簇，优先跟随包含原记录最多的子簇。
  if(span.x>size.x-72||span.y>size.y-72){
    points.sort((a,b)=>b.count-a.count||a.point.distanceTo(mid)-b.point.distanceTo(mid));
    return map.unproject(points[0].point,zoom);
  }
  return map.unproject(mid,zoom);
}

function renderMarkers() {
  if(!map||mapKind==='location')return;
  mapLayers.forEach(layer=>map.removeLayer(layer));mapLayers=[];
  const zoom=map.getZoom(),mode=mapKind==='full'?'map':'search';
  if(mapKind==='full')mapViewport={kind:mapKind,center:map.getCenter(),zoom};
  const bounds=map.getBounds().pad(.15),stage=mapStage(zoom);
  const groups=markerGroups(zoom,mode);
  const occupied=[];
  const priority={存在:2,混合:2,未知:1,不存:0};
  for(const group of [...groups.values()].sort((a,b)=>(priority[b.status]??0)-(priority[a.status]??0)||Number(a.level==='point')-Number(b.level==='point'))) {
    const center=group.clusterCenter||administrativeCenter(group,mode);
    if(!bounds.contains(center)&&!group.items.some(x=>activeHasCoord(x,mode)&&activePrecision(x,mode)!=='未定位'&&bounds.contains(activeCoordinate(x,mode))))continue;
    const exactPoint=group.level==='point'&&!group.urbanCluster,small=exactPoint||group.urbanCluster||['town','village','unlocated'].includes(group.level);
    const compactCounty=mapKind==='result'&&!small;
    const diameter=group.items.length<10?24:group.items.length<100?28:32;
    const size=small?diameter:compactCounty?66:group.level==='county'?80:100,height=small?size:compactCounty?40:group.level==='county'?48:44;
    const point=map.latLngToContainerPoint(center);
    const step=compactCounty?44:Math.max(16,Math.round(Math.max(size,height)*.52));
    // 地图浏览页的区县框居中对准政府驻地，即使相互重叠也不移位。
    const offsets=mapKind==='full'&&group.level==='county'?[[0,0]]:[[0,0],[0,step],[0,-step],[step,0],[-step,0],[step,step],[-step,-step],[step,-step],[-step,step]];
    const overlap=([dx,dy])=>occupied.reduce((sum,b)=>sum+Math.max(0,Math.min(point.x+dx+size/2,b.x+b.w/2)-Math.max(point.x+dx-size/2,b.x-b.w/2))*Math.max(0,Math.min(point.y+dy+height/2,b.y+b.h/2)-Math.max(point.y+dy-height/2,b.y-b.h/2)),0);
    const allowedOverlap=small?size*height*.5:0;
    const shift=offsets.find(v=>overlap(v)<=allowedOverlap)||offsets.reduce((best,v)=>overlap(v)<overlap(best)?v:best,offsets[0]);
    occupied.push({x:point.x+shift[0],y:point.y+shift[1],w:size,h:height});
    const label=group.level==='point'?'':group.level==='unlocated'?'未定位':group.label;
    const iconAnchor=[size/2-shift[0],height/2-shift[1]];
    const townAggregate = stage==='town' && group.level==='town' && !group.urbanCluster;
    const statusSuffix=group.status==='不存'?'（不存）':'';
    const layer=L.marker(center,{zIndexOffset:(priority[group.status]??0)*1000,icon:L.divIcon({className:'',html:`<div class="admin-cluster ${group.level} ${townAggregate?'town-summary':''} ${mapKind==='result'?'compact':''} ${group.status==='不存'?'lost':''}" title="${escDisplay(group.label)}${statusSuffix}"><span>${escDisplay(label)}</span><strong>${fmt(group.items.length)}</strong></div>`,iconSize:[size,height],iconAnchor})});
    if(small)layer.bindTooltip(`${escDisplay(group.label)}${statusSuffix}：${fmt(group.items.length)} 条`,{direction:'top',offset:[0,-size/2-2]});
    layer.on('click',()=>{
      layer.setZIndexOffset(10000+(++raisedMarkerOrder));
      const next=group.urbanCluster
        ? (group.multiPoint&&zoom<15?Math.min(15,zoom+2):null)
        : (exactPoint?null:nextGroupZoom(stage,group.items,mode));
      if(next&&zoom<next){
        const target=mapKind==='result'?resultZoomCenter(group,next,mode,center):center;
        map.setView(target,next);
      }else layer.bindPopup(groupPopup(group,mode),{maxWidth:350,maxHeight:300}).openPopup();
    });
    layer.addTo(map);mapLayers.push(layer);
  }
  tileLayer?.reserveLabels?.();
}

function bindCommon() {
  const menu=document.getElementById('menu-toggle');
  menu?.addEventListener('click',()=>{const nav=document.getElementById('site-nav');nav.classList.toggle('open');menu.setAttribute('aria-expanded',String(nav.classList.contains('open')));});
  const main=document.querySelector('.catalog-search');
  if(main)bindSearchForm(main);
  document.getElementById('header-search')?.addEventListener('submit',event=>{
    event.preventDefault();
    goSearch(searchUrl(event.target.elements.q.value.trim(),'all',filters,1,{}));
  });
  const wrap=document.querySelector('[data-sidebar]');
  if(wrap)bindSidebar(wrap);
  const chooser=document.getElementById('base-style');
  const keyPanel=document.getElementById('tianditu-key-panel');
  function selectMapStyle(style){
    if(style.startsWith('天地图')&&(!hasTdt()||tdtPaused()))style='OSM';
    mapStyle=style;
    for(const button of chooser.querySelectorAll('[data-base]')){
      button.setAttribute('aria-pressed',String(button.dataset.base===style));
    }
    if(keyPanel)keyPanel.hidden=true;
    if(map)mountBasemap();
  }
  function editKey(style){
    pendingTiandituStyle=style;
    if(!keyPanel)return;
    keyPanel.hidden=false;
    keyPanel.reset();
    document.getElementById('tianditu-key').focus();
  }
  if(chooser){
    refreshBaseOptions();
    const tools=chooser.closest('.map-tools');
    const toggles=tools.querySelectorAll('[aria-controls]');
    function showPanel(active){
      for(const button of toggles){
        const open=button===active;
        button.setAttribute('aria-expanded',String(open));
        document.getElementById(button.getAttribute('aria-controls')).hidden=!open;
      }
    }
    for(const button of toggles){
      button.onclick=()=>showPanel(button.getAttribute('aria-expanded')==='true'?null:button);
    }
    tools.addEventListener('keydown',event=>{
      if(event.key!=='Escape')return;
      const open=tools.querySelector('[aria-expanded="true"]');
      showPanel(null);
      open?.focus();
    });
    chooser.onclick=event=>{
      const button=event.target.closest('button[data-base]');
      if(!button||button.disabled||button.getAttribute('aria-pressed')==='true')return;
      const style=button.dataset.base;
      if(style.startsWith('天地图')&&!hasTdt())editKey(style);
      else selectMapStyle(style);
    };
    if(keyPanel)document.getElementById('key-settings').onclick=()=>editKey(mapStyle.startsWith('天地图')?mapStyle:'天地图');
  }
  keyPanel?.addEventListener('submit',async event=>{
    event.preventDefault();
    const key=String(new FormData(keyPanel).get('key')||'').trim();
    if(!key)return;
    if(IS_PUBLIC||!/^[A-Za-z0-9_-]{16,128}$/.test(key)){
      keyPanel.querySelector('p').textContent='请检查天地图 Key 格式。';
      return;
    }
    const changed=key!==reviewKey;
    reviewKey=key;
    keyPanel.reset();
    document.getElementById('key-settings').title='更换天地图 Key';
    if(changed){
      tdtPause={};
      try{localStorage.removeItem(pauseStorage)}catch{}
      refreshBaseOptions();
    }
    selectMapStyle(pendingTiandituStyle||'天地图');
  });
  document.getElementById('tianditu-key-cancel')?.addEventListener('click',()=>{keyPanel.hidden=true;pendingTiandituStyle='';});
}
function render() {
  if(!db)return;
  readerEvents?.abort();
  if(map)cleanupMap();
  const path=decodeURIComponent((location.hash.replace(/^#\/?/,'').split('?')[0]||''));
  const p=param();
  if(!path.startsWith('entry/'))entryOrder=null;
  if(path==='new'&&IS_PUBLIC&&location.host==='127.0.0.1:8876'){
    app.innerHTML=header('search')+'<main class="new-page"></main>';
    bindCommon();
    NewEntry.mount(document.querySelector('.new-page'),p.get('q')||'');
    return;
  }
  if(path.startsWith('search')||path==='map') {
    const isMap=path==='map';
    const previous=document.querySelector(isMap?'.map-sidebar':'.search-sidebar');
    if(!previous)sidebarState[isMap?'map':'search'].collapsed=narrowSidebar?.matches??false;
    const scroll=previous?.scrollTop||0;
    const focus=previous?.contains(document.activeElement)?document.activeElement:null;
    if(!isMap) {
      const form=document.getElementById('results-search');
      const keepInput=form && JSON.stringify(searchOptions)===JSON.stringify(readOptions(p)) && searchTerm===(p.get('q')||'') && searchField===(p.get('field')||'all');
      renderSearch(p);
      if(keepInput) {
        const next=document.getElementById('results-search');
        next.elements.q.value=form.elements.q.value;
        next.elements.field.value=form.elements.field.value;
        next.elements.q.placeholder=form.elements.q.placeholder;
      }
    }else {
      applySearch(p);
      if(!p.has('linked') && !p.has('status') && !p.has('precision'))setMapDefaults();
      const x=db.items.find(v=>v.id===p.get('entry'));
      if(x){filters.statuses.add(x.status);filters.precision.add(precisionGroup(x));}
      const base=p.get('base');
      if(base){
        mapStyle=baseStyles.some(([id])=>id===base)&&(!base.startsWith('天地图')||hasTdt()&&!tdtPaused())?base:'';
        history.replaceState(null,'',mapUrl());
      }
      app.innerHTML=mapPage();
      bindCommon();
      setupMap('full-map',filtered('map'),'full',x);
    }
    const sidebar=document.querySelector('.filters');
    sidebar.scrollTop=scroll;
    if(focus){
      const target=focus.id?document.getElementById(focus.id):[...sidebar.querySelectorAll('input,button')].find(el=>
        focus.dataset.filter ? el.dataset.filter===focus.dataset.filter && el.value===focus.value :
        focus.dataset.coordMode && el.dataset.coordMode===focus.dataset.coordMode);
      target?.focus({preventScroll:true});
    }
  }
  else if(path.startsWith('entry/')) {
    const x=db.items.find(v=>v.id===path.slice(6));
    app.innerHTML=reader(x,x?entryNavigation(x,p):'');
    bindCommon();
    if(x)initReader(x);
  }
  else if(path==='about'||path==='upload'||path==='proofread') {app.innerHTML=aboutPage();bindCommon();}
  else {
    searchTerm='';searchField='all';resultView='list';currentPage=1;sortMode='relevance';
    prepareSearch({});
    Object.values(filters).forEach(set=>set.clear());
    app.innerHTML=home();bindCommon();
  }
}

const fetchJson=async path=>{const r=await fetch(path);if(!r.ok)throw Error(`${path}：HTTP ${r.status}`);if(path.endsWith('.gz')){const bytes=new Uint8Array(await r.arrayBuffer());if(bytes[0]===31&&bytes[1]===139){if(!('DecompressionStream' in window))throw Error('浏览器不支持数据解压，请更新浏览器');return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text());}return JSON.parse(new TextDecoder().decode(bytes));}return r.json();};
Promise.all([fetchJson('data.json'),fetchJson('admin_seats.json'),loadMapKey()]).then(async([data,seats])=>{if(data.parts){const parts=await Promise.all(data.parts.map(fetchJson));data.items=parts.flat();}db=data;adminSeats=seats;db.items.forEach(indexRecord);render();window.addEventListener('scroll',syncSearchSidebar,{passive:true});window.addEventListener('resize',syncSearchSidebar);window.addEventListener('hashchange',()=>{render();window.scrollTo(0,0);});}).catch(err=>{app.innerHTML=`<div class="loading">数据载入失败：${esc(err.message)}。请刷新重试。</div>`;});
