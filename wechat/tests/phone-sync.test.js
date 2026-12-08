const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs');
const {boot,page,event}=require('./helpers');
const {parse}=require('../miniprogram/services/phone-sync');
const {calculate,selection}=require('../miniprogram/utils/grades');
const {examList}=require('../miniprogram/utils/academic');
const {createGradeRules}=require('../miniprogram/vendor/core');
const bookmark=require('../miniprogram/data/phone-bookmark');
const {matrix,examples,groupRows,statusMatrix}=require('../../packages/core/test/jwxt/plan-matrix.cjs');
const origin='https://iedu.jlu.edu.cn';
function fixture(){const t=new Date().toISOString();return {version:1,origin,capturedAt:t,data:{courses:[{name:'测试课程',teacher:'测试教师',location:'教一101',weekday:1,start:1,end:2,weeks:[1,2]}],grades:[],exams:[],calendar:{},periods:{},completion:null,updated:t,module_updated:{courses:t},failures:[]}};}
const encode=p=>'SUPERJLU-PHONE-1\n'+JSON.stringify(p);
function browserHarness({badOrigin=false,denyTerm=false,denyGrades=false,exams=[],grades=[],term='2026-2027-1',calendarRows,examsByTerm,schoolRows}={}){
 const all=[],requests=[],alerts=[],copies=[];
 function element(tag){const e={tag,children:[],setAttribute(){},appendChild(v){this.children.push(v);if(v.tag==='iframe')queueMicrotask(()=>v.onload());return v;},remove(){this.removed=true;},focus(){},select(){}};all.push(e);return e;}
 const document={createElement:element,documentElement:element('html'),getElementById:id=>all.find(e=>e.id===id&&!e.removed)};
 const rows={dqxnxq:[{DM:term}],cxxszhxqkb:[{KCM:'测试课程',SKXQ:1,KSJC:1,JSJC:2,SKZC:'110',SKJS:'测试教师/123',JASMC:'教一101',XH:'private-student-id'}],
  xscjcx:[{KCM:'测试课程',XF:3,ZCJ:'90',XFJD:4,XNXQDM:'2026-2027-1',XH:'private-student-id'}],cxxsksap:[{KCM:'测试考试',KSSJMS:'2026-10-18 08:00-10:00',XNXQDM:'2026-2027-1'}],
  cxxljc:[{XQKSRQ:'2026-09-01',ZZC:20,ZJXZC:18}],jc:[{DM:1,XXXQ:'01',KSSJ:'08:00',JSSJ:'08:45'}],rxylgpacxcx:[{PJJD:'3.90'}],
  grpyfacx:[{XH:'private-student-id',PYFADM:'private-plan-id',PYFAMC:'测试培养方案'}],cxxsscfa:[{XH:'private-student-id',PYFADM:'private-plan-id',YQXF:150,WCXF:90}],cxscfakz:[{KZM:'必修',YQXF:60,WCXF:30}],cxscfakzkc:[{KCM:'测试课程',KCDM:'code',XF:3,ZCJ:'90'}]};
 rows.cxxsksap.push(...exams);rows.xscjcx.push(...grades);
 Object.assign(rows,schoolRows);
 if(calendarRows===null)delete rows.cxxljc;else if(calendarRows)rows.cxxljc=calendarRows;
 const context={document,location:{origin:badOrigin?'https://example.test':origin,pathname:'/jwapp/sys/wdkb/*default/index.do'},navigator:{clipboard:{writeText:async v=>copies.push(v)}},alert:v=>alerts.push(v),URLSearchParams,AbortController,Date,console,setTimeout,clearTimeout,queueMicrotask,
  fetch:async(url,options)=>{
   requests.push({url,options});const key=url.split('/').pop().slice(0,-3);
   const requestTerm=key==='cxxsksap'?JSON.parse(new URLSearchParams(options.body).get('requestParamStr')).XNXQDM:undefined;
   const result=examsByTerm&&requestTerm?examsByTerm[requestTerm]||[]:rows[key];
   const status=denyGrades&&key==='xscjcx'?401:key==='cxxljc'&&!result?404:200;
   return {ok:status===200,status,text:async()=>JSON.stringify(denyTerm&&key==='dqxnxq'?{code:'#E2140100001',msg:'非法的页面跳转.'}:{datas:{[key]:{rows:result||[],totalSize:(result||[]).length}}})};
  }};
 return {all,requests,alerts,copies,async run(){await vm.runInNewContext(decodeURIComponent(bookmark.slice('javascript:'.length)).replace(/^void/,''),context);}};
}
test('generated Safari bookmark reads school-only live endpoints and exports selected academic data through a user click',async()=>{
 const h=browserHarness();await h.run();assert.ok(h.requests.length>=10);assert.ok(h.requests.every(r=>r.url.startsWith(origin+'/jwapp/sys/')&&r.options.credentials==='same-origin'&&r.options.referrer.startsWith(origin+'/jwapp/sys/')));
 const area=h.all.find(e=>e.tag==='textarea');assert.ok(area);assert.equal(area.value.includes('private-student-id'),false);assert.equal(area.value.includes('private-plan-id'),false);assert.equal(h.copies.length,0);
 assert.equal(JSON.parse(area.value.slice('SUPERJLU-PHONE-1\n'.length)).bookmarkVersion,4);
 const result=parse(area.value);assert.equal(result.snapshot.courses[0].name,'测试课程');assert.equal(result.snapshot.grades.length,1);assert.equal(result.snapshot.exams.length,1);assert.equal(result.snapshot.calendar.first_monday,'2026-08-31');assert.deepEqual(result.snapshot.failures,[]);
 assert.equal(result.preview.bookmarkOutdated,false);
 await h.all.find(e=>e.tag==='button'&&e.textContent.startsWith('复制本次')).onclick();assert.equal(h.copies[0],area.value);
});
test('Safari bookmark refuses other origins and never exports a rejected school response as success',async()=>{
 const other=browserHarness({badOrigin:true});await other.run();assert.equal(other.requests.length,0);assert.equal(other.alerts.length,1);
 const denied=browserHarness({denyTerm:true});await denied.run();assert.equal(denied.all.some(e=>e.tag==='textarea'),false);assert.ok(denied.all.some(e=>String(e.textContent).includes('#E2140100001')));assert.equal(denied.copies.length,0);
});
test('a failed optional browser module is explicitly empty while successful courses remain importable',async()=>{
 const h=browserHarness({denyGrades:true});await h.run();const result=parse(h.all.find(e=>e.tag==='textarea').value);assert.equal(result.snapshot.courses.length,1);assert.equal(result.snapshot.grades.length,0);assert.ok(result.snapshot.failures.includes('grades'));
});
test('R16-2 / R16-4：随包书签读取与导入后，培养方案筛选和课组学分一致',async t=>{
 const {calls}=await boot('real');
 for(const entry of [...examples,...matrix,...statusMatrix])await t.test(entry.title,async()=>{
  const h=browserHarness({schoolRows:{xscjcx:entry.grades,cxscfakzkc:entry.plan,cxscfakz:groupRows,cxxszhxqkb:entry.slots??[]}});
  await h.run();
  const sync=page('browser-sync');
  wx.getClipboardData=o=>o.success({data:h.all.find(e=>e.tag==='textarea').value});
  sync.paste();
  assert.ok(sync.data.preview,sync.data.error);
  sync.agree(event({},['local']));
  sync.apply();
  await calls.findLast(c=>c[0]==='modal')[1].success({confirm:true});
  const plan=page('plan');
  await plan.onShow();
  assert.deepEqual(plan.data.courses.map(c=>[c.code,c.status,c.score]),entry.expected);
  for(const status of plan.data.filters.slice(1)){
   plan.filter(event({filter:status}));
   assert.deepEqual(plan.data.courses.map(c=>c.code),entry.expected.filter(([,value])=>value===status).map(([code])=>code));
  }
  const earned=entry.expected.filter(([,status])=>status==='已修').length*2,other=entry.otherEarned??0;
  const inProgress=entry.expected.filter(([,status])=>status==='在修').length*2;
  const groups=plan.data.groups.map(g=>[g.name,g.earned,g.inProgress]);
  assert.deepEqual(groups,[['专业必修',earned-other,inProgress],['公共必修',other,0]]);
 });
});
test('R16-3：学业完成接口只给平铺课组，微信导入后与 App 父子课组学分一致',async()=>{
 const {createSuperJLU}=await import('../../packages/core/src/index.ts');
 const {makeHost,makeSchool}=await import('../../packages/core/test/app/fake.ts');
 const {host}=makeHost(),{client,responses}=makeSchool();
 const replay=require('../../tests/fixtures/replay/replay.json');
 const recorded=Object.assign({},...Object.values(replay).map(({datas})=>datas));
 const parents=recorded.kzcx.rows;
 const flat=parents.map(({KZH,KZM,YQXF,WCXF})=>KZH==='G2'
  ? {KZH,KZM:'学业完成接口的劳动教育',YQXF,WCXF:1}
  : {KZH,KZM,YQXF,WCXF}).reverse();
 const schoolRows={grpyfacx:recorded.cxscfa.rows,cxxsscfa:recorded.cxscfa.rows,
  kzcx:parents,cxscfakz:flat,cxscfakzkc:recorded.cxscfakzkc.rows,xscjcx:[]};
 Object.assign(responses,schoolRows);
 const app=createSuperJLU(host,{client});
 const synced=await app.sync.all();
 assert.deepEqual([synced.plan.status,synced.completion.status],['ok','ok']);
 const credits=g=>[g.name,g.earned,g.inProgress];
 const allGroups=groups=>groups.flatMap(g=>[credits(g),...allGroups(g.children)]);
 const expected=[['通识教育',5,2],['思政类课程',5,0],['劳动教育',1,2],['专业核心',4,0],['核心-必修',4,0]];
 const appGroups=allGroups(app.state.get().completion.groups).filter(([name])=>name!=='其他课程');
 assert.deepEqual(appGroups,expected);

 const {calls}=await boot('real');
 const h=browserHarness({schoolRows});
 await h.run();
 const sync=page('browser-sync');
 wx.getClipboardData=o=>o.success({data:h.all.find(e=>e.tag==='textarea').value});
 await sync.paste();
 sync.agree(event({},['local']));
 sync.apply();
 await calls.findLast(c=>c[0]==='modal')[1].success({confirm:true});
 const plan=page('plan');
 await plan.onShow();
 assert.deepEqual(plan.data.groups.map(credits),appGroups);
 const treeRequests=h.requests.filter(r=>r.url.endsWith('/kzcx.do'));
 assert.equal(treeRequests.length,1);
 assert.equal(treeRequests[0].url,origin+'/jwapp/sys/xsfacx/modules/pyfacxepg/kzcx.do');
 assert.deepEqual(JSON.parse(new URLSearchParams(treeRequests[0].options.body).get('querySetting')),
  [{name:'PYFADM',value:recorded.cxscfa.rows[0].PYFADM,linkOpt:'AND',builder:'equal'}]);
});

test('R16-1：书签有单科绩点、没有分数时可预览并导入整份数据',async()=>{
 const h=browserHarness({grades:[{KCM:'单科绩点课程',XF:2,XFJD:3.3},{KCM:'零绩点课程',XF:1,XFJD:0}]});
 await h.run();
 const raw=h.all.find(e=>e.tag==='textarea').value;
 const {app,calls}=await boot('real');
 const sync=page('browser-sync');
 wx.getClipboardData=o=>o.success({data:raw});
 sync.paste();
 assert.ok(sync.data.preview,sync.data.error);
 assert.deepEqual([sync.data.preview.courses,sync.data.preview.grades,sync.data.preview.exams],[1,3,1]);
 sync.agree(event({},['local']));
 sync.apply();
 await calls.findLast(c=>c[0]==='modal')[1].success({confirm:true});
 assert.equal(sync.data.imported,true);
 const {courses,grades,exams}=app.globalData.snapshot;
 assert.deepEqual([courses.length,exams.length],[1,1]);
 assert.deepEqual(grades.slice(1).map(g=>[g.name,g.scoreText,g.reportedPoint]),[['单科绩点课程','',3.3],['零绩点课程','',0]]);
 const packet=JSON.parse(raw.slice('SUPERJLU-PHONE-1\n'.length));
 const invalidPoint=structuredClone(packet);
 invalidPoint.data.grades[1].jw_point=-1;
 assert.throws(()=>parse(encode(invalidPoint)),/数值字段/);
 const missingPoint=structuredClone(packet);
 delete missingPoint.data.grades[1].jw_point;
 assert.throws(()=>parse(encode(missingPoint)),/成绩缺少分数或单科绩点/);
 packet.data.grades[1].name='';
 assert.throws(()=>parse(encode(packet)),/成绩缺少课程/);
});
for(const calendar of ['可读','空','缺失'])test(`R12-3：校历${calendar} × 微信书签`,async t=>{
 const autumn='2026-2027-1',spring='2026-2027-2';
 const ended={KCM:'秋季考试',KSSJMS:'2027-01-19 08:00-10:00'};
 const makeup={KCM:'秋季补考',KSSJMS:'2027-01-26 08:00-10:00'};
 const {app,calls}=await boot('real');
 const sync=page('browser-sync'),exams=page('exams');
 for(const [phase,date,term,expectedTerms,expected] of [
  ['切换前','2027-01-17',autumn,[autumn],[['秋季考试',autumn],['秋季补考',autumn]]],
  ['切换后六周内','2027-01-20',spring,[autumn,spring],[['秋季补考',autumn],['春季考试',spring]]],
  ['六周后',calendar==='可读'?'2027-04-06':'2027-04-13',spring,[spring],[['春季考试',spring]]]
 ])await t.test(phase,async sub=>{
  sub.mock.timers.enable({apis:['Date'],now:Date.parse(date+'T04:00:00Z')});
  const calendarRows=calendar==='缺失'?null:calendar==='空'?[]:[{XQKSRQ:term===autumn?'2026-09-07':'2027-02-22',ZZC:20}];
  const h=browserHarness({term,calendarRows,examsByTerm:{[autumn]:term===autumn?[ended,makeup]:[ended,makeup,makeup],[spring]:[{KCM:'春季考试',KSSJMS:'2027-05-08 08:00-10:00'}]}});
  await h.run();
  const raw=h.all.find(e=>e.tag==='textarea').value;
  wx.getClipboardData=o=>o.success({data:raw});
  await sync.paste();
  assert.equal(sync.data.preview.exams,expected.length);
  assert.ok(h.all.some(e=>String(e.textContent).includes(`考试 ${expected.length} 条`)));
  const requests=h.requests.filter(r=>r.url.endsWith('/cxxsksap.do')).map(r=>JSON.parse(new URLSearchParams(r.options.body).get('requestParamStr')).XNXQDM);
  assert.deepEqual(requests.sort(),expectedTerms);
  sync.agree(event({},['local']));
  sync.apply();
  await calls.findLast(c=>c[0]==='modal')[1].success({confirm:true});
  await exams.onShow();
  assert.deepEqual(exams.data.items.map(e=>[e.name,e.term]),expected);
  assert.equal(app.globalData.snapshot.exams.length,expected.length);
 });
});
test('C9 微信考试：书签导入只公布日期的考试，考试当天在默认列表显示时间待定',async t=>{
 const at=Date.parse('2026-10-18T23:59:00+08:00');
 t.mock.timers.enable({apis:['Date'],now:at});
 const h=browserHarness({exams:[{KCM:'只公布日期',KSRQ:'2026-10-18',XNXQDM:'2026-2027-1'}]});
 await h.run();
 const {app,calls}=await boot('real');
 const sync=page('browser-sync');
 wx.getClipboardData=o=>o.success({data:h.all.find(e=>e.tag==='textarea').value});
 await sync.paste();
 assert.equal(sync.data.preview.exams,2);
 sync.agree(event({},['local']));
 sync.apply();
 await calls.findLast(c=>c[0]==='modal')[1].success({confirm:true});
 const exams=page('exams');
 await exams.onShow();
 assert.deepEqual(exams.data.items.map(e=>[e.name,e.countdown,e.dateLabel]),[['只公布日期','时间待定','2026-10-18']]);
 const saved=app.globalData.snapshot.exams.find(e=>e.name==='只公布日期');
 assert.deepEqual([saved.date,saved.start,saved.end],['2026-10-18','','']);
 t.mock.timers.setTime(at+60000);
 exams.render();
 assert.deepEqual(exams.data.items,[]);
 exams.past();
 assert.equal(exams.data.items.find(e=>e.name==='只公布日期').countdown,'已结束');
});
test('C9 微信考试：旧书签的午夜占位兼容，真实午夜考试仍显示时间',()=>{
 const p=fixture();
 p.data.module_updated.exams=p.capturedAt;
 p.data.exams=[{name:'旧书签只公布日期',start:'2026-10-18T00:00',end:''},
  {name:'真实午夜考试',start:'2026-10-18T00:00',end:'2026-10-18T01:00'}];
 const {snapshot}=parse(encode(p));
 const now=Date.parse('2026-10-18T10:00:00+08:00');
 for(const exams of [snapshot.exams,p.data.exams]){
  const items=examList(exams,now);
  assert.deepEqual(items.map(e=>[e.name,e.past,e.countdown,e.dateLabel]),[
   ['旧书签只公布日期',false,'时间待定','2026-10-18'],['真实午夜考试',true,'已结束','2026-10-18  00:00'],
  ]);
 }
 const invalid=structuredClone(p);
 invalid.data.exams=[{name:'日期无效',date:'2026-02-30'}];
 assert.throws(()=>parse(encode(invalid)),/考试日期无效/);
});
test('C8-4 微信：书签读取、导入和成绩页保留 0 学分，但绩点仍排除',async()=>{
 const h=browserHarness({grades:[{KCM:'新生研讨课',XF:0,XSZCJMC:'通过'},{KCM:'无效学分',XF:-1,XSZCJMC:'通过'}]});
 await h.run();
 const raw=h.all.find(e=>e.tag==='textarea').value;
 assert.deepEqual(JSON.parse(raw.split('\n')[1]).data.grades.map(g=>[g.name,g.credit]),[['测试课程',3],['新生研讨课',0]]);
 const {app,calls}=await boot('real');
 const sync=page('browser-sync');
 wx.getClipboardData=o=>o.success({data:raw});
 await sync.paste();
 assert.equal(sync.data.preview.grades,2);
 sync.agree(event({},['local']));
 sync.apply();
 await calls.findLast(c=>c[0]==='modal')[1].success({confirm:true});
 const grades=page('grades');
 await grades.onShow();
 assert.deepEqual(grades.data.visible.map(g=>[g.name,g.creditLabel,g.counted]),[['测试课程','3 学分',true],['新生研讨课','0 学分',false]]);
 const rows=app.globalData.snapshot.grades,rules=createGradeRules(),prefs={gpaRule:'auto',cohort:null};
 assert.deepEqual(calculate(rows,selection(rows),rules,prefs),calculate(rows.slice(0,1),selection(rows),rules,prefs));
});
test('phone packet validation rejects stale, oversized, malformed and incomplete snapshots without executing text',()=>{
 const p=fixture();assert.equal(parse(encode(p)).preview.courses,1);
 const stale=structuredClone(p);stale.capturedAt=new Date(Date.now()-31*60000).toISOString();assert.throws(()=>parse(encode(stale)),/30 分钟/);
 const future=structuredClone(p);future.capturedAt=new Date(Date.now()+6*60000).toISOString();assert.throws(()=>parse(encode(future)),/设备时间/);
 assert.throws(()=>parse(bookmark),/完整结果/);assert.throws(()=>parse('SUPERJLU-PHONE-1\n'+'x'.repeat(1024*1024)),/完整结果/);
 const malformed=structuredClone(p);malformed.data.courses[0].weekday=8;assert.throws(()=>parse(encode(malformed)),/数值/);
 const missing=structuredClone(p);missing.data.module_updated={};assert.throws(()=>parse(encode(missing)),/没有成功读取课表/);
 const extra=structuredClone(p);extra.secret='private-token';extra.data.courses[0].student='private-id';assert.equal(JSON.stringify(parse(encode(extra))).includes('private-'),false);
});
test('C10-4：无版本或低版本书签显示升级提示，仍可确认导入',async()=>{
 const {app,storage,calls}=await boot('real');const p=page('browser-sync'),old={courses:[{name:'old account'}],grades:[{name:'old grade'}],updated:'old'};await storage.set('cache.real',old);await storage.set('selection.real',{old:true});
 const markup=readFileSync(require.resolve('../miniprogram/pages/browser-sync/index.wxml'),'utf8');
 assert.ok(markup.includes('wx:if="{{preview.bookmarkOutdated}}">书签已更新，请替换书签后重新同步成绩、考试和培养方案'));
 for(const bookmarkVersion of [undefined,1,2,3]){
  wx.getClipboardData=o=>o.success({data:encode({...fixture(),bookmarkVersion})});
  p.paste();assert.equal(p.data.preview.bookmarkOutdated,true);assert.equal(p.data.preview.courses,1);
 }
 assert.equal((await storage.get('cache.real')).updated,'old');p.apply();assert.match(p.data.error,/同意/);
 p.agree(event({},['local']));p.apply();assert.equal((await storage.get('cache.real')).updated,'old');await calls.findLast(c=>c[0]==='modal')[1].success({confirm:true});
 assert.equal(app.globalData.snapshot.courses[0].name,'测试课程');assert.equal(app.globalData.snapshot.grades.length,0);assert.equal(app.globalData.schoolLoggedIn,false);assert.equal(await storage.get('selection.real'),undefined);assert.equal(p.packet,null);
 assert.equal(calls.findLast(c=>c[0]==='clipboard')[1].data,'');assert.match(p.data.clipboardStatus,/已清除/);
 const data=await app.load();assert.equal(data.connectionSource,'phone-browser');await assert.rejects(app.load(true),e=>e.code==='PHONE_BROWSER_REQUIRED');
 p.done();assert.equal(calls.at(-1)[1].url,'/pages/schedule/index');
});
test('reopening imported phone data needs no cloud, CAS session, or automatic clipboard access',async()=>{
 const {app,storage,calls}=await boot('real');await storage.set('cache.real',parse(encode(fixture())).snapshot);const config=require('../miniprogram/config');config.transport='hybrid';
 try{await app.onLaunch();assert.equal(app.globalData.directNetworkCheck,undefined);const data=await app.load();assert.equal(data.courses.length,1);const profile=page('profile');await profile.onShow();await profile.refresh();assert.equal(calls.at(-1)[1].url,'/pages/browser-sync/index');}finally{config.transport='http';}
});
test('R5: cancelling a confirmed preview clears its clipboard text with an empty write', async () => {
 const {calls}=await boot('real');
 const p=page('browser-sync');
 wx.getClipboardData=o=>o.success({data:encode(fixture())});
 await p.paste();
 p.agree(event({},['local']));
 p.apply();
 await calls.findLast(c=>c[0]==='modal')[1].success({confirm:false,cancel:true});
 assert.deepEqual(calls.filter(c=>c[0]==='clipboard').map(c=>c[1].data), ['']);
 assert.equal(p.packet,null);
});
test('R5: iOS refusal to write empty text leaves an actionable message', async () => {
 await boot('real');
 const p=page('browser-sync');
 wx.getDeviceInfo=()=>({platform:'ios'});
 wx.getClipboardData=o=>o.success({data:encode(fixture())});
 wx.setClipboardData=o=>{assert.equal(o.data,'');o.fail();};
 await p.paste();
 await p.cancel();
 assert.match(p.data.clipboardStatus,/iOS.*复制一段无敏感信息/);
});
test('R5: leaving a pending preview clears it and leaves a later copied school URL intact', async () => {
 const {calls}=await boot('real');
 wx.getClipboardData=o=>o.success({data:encode(fixture())});
 const first=page('browser-sync');
 first.paste();
 first.onUnload();
 assert.equal(calls.findLast(c=>c[0]==='clipboard')[1].data,'');
 const second=page('browser-sync');
 second.paste();
 second.copySchool();
 second.onUnload();
 assert.match(calls.findLast(c=>c[0]==='clipboard')[1].data,/^https:/);
});
test('phone import rejects failed modules that contain records or claim to have been read', () => {
 const p=fixture();
 p.data.calendar={term:'合成学期',first_monday:'2026-09-07',total_weeks:20,teaching_weeks:16};
 p.data.failures=['calendar'];
 assert.throws(()=>parse(encode(p)),/未标明读取时间/);
 p.data.module_updated.calendar=p.capturedAt;
 assert.throws(()=>parse(encode(p)),/同时标记/);
});
test('phone packet variations preserve grade identities and date-only exams and ignore unrecognized fields', () => {
 const {makeGrades}=require('../miniprogram/vendor/core');
 for(let i=0;i<64;i++){
  const p=fixture(),grade={name:'课程'+i+'📚',credit:i/4,term:'2026-2027-1',score:String(40+i%61),nature:'必修',jw_point:i%2?3:null,student:'private'};
  const day=new Date(Date.UTC(2028,0,i+1)).toISOString().slice(0,10);
  p.data.grades=[grade,{...grade,score:'良好'}];
  p.data.module_updated.grades=p.capturedAt;
  p.data.exams=[{name:'考试'+i,...(i%2?{date:day}:{start:day+'T00:00'})}];
  p.data.module_updated.exams=p.capturedAt;
  p.data.cohort=2000+i;
  p.bookmarkVersion=[undefined,1,2,3,4][i%5];
  const {snapshot,preview}=parse(encode(p));
  assert.equal(preview.bookmarkOutdated,i%5<4);
  const expected=makeGrades(p.data.grades.map(g=>({name:g.name,credit:g.credit,term:g.term,scoreText:g.score,nature:g.nature,reportedPoint:g.jw_point})));
  assert.deepEqual(snapshot.grades.map(g=>g.key),expected.map(g=>g.key));
  const [exam]=examList(snapshot.exams,Date.parse(day+'T23:59:00+08:00'));
  assert.deepEqual([exam.dateLabel,exam.countdown,exam.past],[day,'时间待定',false]);
  assert.equal(snapshot.cohort,2000+i);
  assert.equal(JSON.stringify(snapshot).includes('private'),false);
 }
});
