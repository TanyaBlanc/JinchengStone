// Run with node check_search.mjs. No server or network access required.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = path=>readFileSync(new URL('./dist/'+path,import.meta.url),'utf8');
const context=vm.createContext({document:{getElementById:()=>null},URLSearchParams});
vm.runInContext(read('vendor/opencc/characters.js'),context);
const source=read('app.js').split('\nconst fetchJson=')[0];
vm.runInContext(source,context);
const rows=[
  {title:'重修玉皇庙碑记',county:'泽州县',town:'金村镇',village:'寺南庄村',dating:'清嘉庆年间',period:'清',notBefore:1800,notAfter:1810,images:[{}],transcripts:[{body:'万方，咸宁。'}]},
  {title:'玉黄庙',county:'陵川县',town:'金村镇',village:'寺北庄村',dating:'清乾隆十五年',period:'清',year:1750,place:'寺南庄村旧址',transcripts:[{body:'嘉庆年间'}]},
  {title:'玉皇廟',county:'泽州县',dating:'北宋大中祥符三年'},
  {title:'玉皇庙',county:'高平市',year:1800}
];
rows.forEach(context.indexRecord);
assert.deepEqual([...context.resolveCounties('')],[]);
assert.deepEqual([...context.resolveCounties('澤州')],['泽州县']);
assert.deepEqual([...context.resolveCounties('泽州县、陽城縣')],['泽州县','阳城县']);
assert.equal(context.resolveCounties('无此县'),null);
const boundary={town:'高都镇与金村镇交界（具体属地待核）'};
context.indexRecord(boundary);
assert(!context.matchesPlace(boundary,'town','金村镇'));
assert(context.matchesPlace(rows[0],'town','金村'));
function query(q,settings={},field='title'){
  context.applySearch(new URLSearchParams({q,field,...settings}));
  return Array.from(context.sortItems(rows.filter(context.relevant)),row=>rows.indexOf(row));
}
// Fuzzy matching is on by default. Disabling it still matches script variants.
const exact={fuzzy:'0'};
const fuzzy={fuzzy:'1'};
assert.deepEqual(query('玉皇庙',exact),[0,2,3]);
assert.deepEqual(query('玉皇廟',exact),[0,2,3]);
assert.equal(context.highlight('玉皇庙','title'),'<mark>玉皇庙</mark>');
assert.equal(context.highlight('玉黄庙','title'),'玉黄庙');
assert.deepEqual(query('玉黄庙',exact),[1]);
assert.equal(context.searchParams().get('fuzzy'),'0');
assert.deepEqual(query('玉皇庙'),[0,2,3,1]);
assert.deepEqual(query('玉皇廟'),[0,2,3,1]);
assert.deepEqual(query('玉黄庙'),[1,0,2,3]);
assert.equal(context.searchParams().has('fuzzy'),false);
assert.deepEqual(query('万方咸宁',exact,'text'),[]);
assert.deepEqual(query('万方咸宁',{},'text'),[0]);
assert.deepEqual(query('萬方',{},'text'),[0]);
assert.match(context.excerptFor(rows[0]),/<mark>万方<\/mark>/);
assert.deepEqual(query('澤州',{},'place'),[0,2]);
assert.deepEqual(query('',{exclude:'玉皇廟'}),[1]);
assert.deepEqual(query('',{town:'金村鎮',village:'寺南莊',reign:'嘉慶',from:'1801'}),[0]);
assert.deepEqual(query('',{village:'寺南庄村',...fuzzy}),[0]);
assert.deepEqual(query('',{reign:'嘉庆'}),[0]);
assert.deepEqual(query('',{reign:'乾隆'}),[1]);
assert.deepEqual(query('',{reign:'大中'}),[]);
assert.deepEqual(query('',{reign:'大中祥符'}),[2]);
assert.deepEqual(query('',{reign:'嘉慶',from:'1811'}),[]);
assert.deepEqual(query('',{town:'金村',village:'寺北',reign:'嘉庆'}),[]);
assert.deepEqual(query('玉皇庙',fuzzy),[0,2,3,1]);
assert.deepEqual(query('玉黄庙',fuzzy),[1,0,2,3]);
assert.deepEqual(query('玉皇',fuzzy),[0,2,3]);
assert.deepEqual(query('万方咸宁',fuzzy,'text'),[0]);
assert.deepEqual(query('',{title:'重修',place:'泽州',text:'万方',from:'1810',hasText:'1',hasImage:'1'}),[0]);
assert.deepEqual(query('',{from:'1811'}),[]);
assert.deepEqual(query('',{from:'1800',to:'1800',exclude:'重修'}),[3]);
assert.deepEqual(query('咸宁',{},'place'),[]);
for(const input of ['重玉皇庙','重修玉黄庙','重修玉皇帝庙','重修玉庙皇']){
  assert(context.findFolded('重修玉皇庙',input),input);
}
assert(!context.findFolded('重修玉皇庙','重建玉黄庙'));
assert(!context.findFolded('重修\0玉皇庙','重修玉皇庙'));
assert.equal(context.highlight('<img>','title'),'《img》');
// An entry must follow the filtered order across the 20-item page boundary.
const records=Array.from({length:24},(_,i)=>({
  id:'JC-'+i,title:'玉皇庙',year:1600+i,county:i===1?'城区':'泽州县'
}));
records.forEach(context.indexRecord);
context.records=records;
vm.runInContext('db={items:records}',context);
const params=new URLSearchParams({county:'泽州县',title:'玉皇廟',sort:'year-desc'});
const entry=i=>context.entryNavigation(records[i],params);
assert.match(entry(23),/class="entry-step prev" aria-disabled="true"/);
assert.match(entry(4),/href="#\/entry\/JC-3\?[^"]*sort=year-desc" rel="next"/);
assert.match(entry(3),/href="#\/search\?[^"]*sort=year-desc&amp;page=2"/);
assert.match(entry(3),/href="#\/entry\/JC-4\?[^"]*" rel="prev"/);
assert.match(entry(2),/href="#\/entry\/JC-0\?[^"]*" rel="next"/);
assert.match(entry(0),/class="entry-step next" aria-disabled="true"/);
console.log('Search checks passed');
