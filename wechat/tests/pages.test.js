const test=require('node:test'),assert=require('node:assert/strict');
const {boot,page,event}=require('./helpers');
test('all 12 pages initialize with bundled demo data',async()=>{
 await boot();
 for(const name of ['home','schedule','grades','campus','profile','exams','rooms','plan','notices','login','privacy','browser-sync']){
  const p=page(name);if(p.onShow)await p.onShow();
  assert.ok(p.data || name==='privacy',name);
  if(p.onUnload)p.onUnload();
 }
});
test('new installs default to real mode with no fabricated user data',async()=>{
 const {app}=await boot(null);
 assert.equal(app.globalData.mode,'real');assert.equal(app.globalData.snapshot.courses.length,0);assert.equal(app.globalData.snapshot.grades.length,0);
});
test('week controls, list layout and detail use real page handlers',async()=>{
 await boot();const p=page('schedule');await p.onShow();p.setData({week:1});p.render();
 p.changeWeek(event({delta:-1}));assert.equal(p.data.week,1);
 p.changeWeek(event({delta:1}));assert.equal(p.data.week,2);
 p.layout(event({layout:'list'}));assert.equal(p.data.layout,'list');
 assert.ok(p.data.courses.length);p.detail(event({id:0}));
});
test('search does not change aggregate and selection saves independently',async()=>{
 const {storage}=await boot();const p=page('grades');await p.onShow();const before=p.data.summary.average;
 p.search(event({},'数学'));assert.equal(p.data.summary.average,before);assert.ok(p.data.visible.length<p.grades.length);
 const key=p.data.visible[0].key;await p.toggle(event({key}));assert.equal(p.selected[key],false);
 assert.equal((await storage.get('selection.demo')).values[key],false);assert.equal(await storage.get('selection.real'),undefined);
});
test('import preview keeps official grades and uses the shared grade rule',async()=>{
 const {storage}=await boot();const p=page('grades');await p.onShow();const count=p.grades.length;
 await storage.set('import.demo',[{key:'import1',name:'导入课程',score:'90',credit:3,point:null}]);await p.showImport();
 assert.equal(p.data.summary.gpa,'4.000');assert.equal(p.grades.length,1);
 await p.school();assert.equal(p.grades.length,count);assert.equal(p.data.source,'school');
});
test('room demo filters seat capacity, validation retains no bogus real data',async()=>{
 await boot();const p=page('rooms');await p.onShow();p.seats(event({},'100'));await p.query();assert.equal(p.data.rooms.length,1);assert.equal(p.data.rooms[0].seats,120);
 p.seats(event({},'3000'));await p.query();assert.equal(p.data.busy,false);
});
test('program course status filter operates on bundled rows',async()=>{
 await boot();const p=page('plan');await p.onShow();p.filter(event({filter:'在修'}));assert.ok(p.data.courses.length);assert.ok(p.data.courses.every(c=>c.status==='在修'));
});
test('privacy consent is required before school credentials are submitted',async()=>{
 await boot();const p=page('login');await p.start();assert.match(p.data.error,/隐私/);assert.equal(p.started,undefined);
});
test('school login failure clears password and displays error',async()=>{
 const {storage}=await boot('real');const p=page('login');p.setData({agreed:true,username:'test',password:'never-store'});
 const api=require('../miniprogram/services/api'),old=api.request;
 api.request=async()=>{throw new Error('network unavailable');};
 try{await p.start();assert.equal(p.data.password,'');assert.equal(p.data.busy,false);assert.match(p.data.error,/network/);assert.equal(await storage.get('consent'),true);}
 finally{api.request=old;}
});
test('real offline cache remains real and never changes to demo',async()=>{
 const {app}=await boot('real');app.globalData.snapshot={courses:[],grades:[],updated:'2026-10-15'};
 const d=await app.load();assert.equal(d.updated,'2026-10-15');assert.equal(app.globalData.mode,'real');assert.equal(app.globalData.offline,true);
});
test('configured CloudRun transport opens the binding page without an HTTP endpoint', async () => {
 const { calls } = await boot('real');
 const config = require('../miniprogram/config');
 const previous = { ...config };
 Object.assign(config, { transport:'cloudrun', apiBase:'', cloudEnv:'fixture-env', cloudService:'fixture-service' });
 try {
  const p = page('profile');
  await p.onShow();
  assert.equal(p.data.ready, true);
  p.connect();
  assert.equal(calls.at(-1)[1].url, '/pages/login/index');
 } finally { Object.assign(config, previous); }
});
test('rule and cohort preferences persist, and automatic switching uses the core cohort table', async () => {
 const { storage } = await boot('real', { seed: { 'superjlu.cache.real': {
  courses:[], cohort:2025, grades:[{ name:'合成成绩', score:'90', credit:3, jw_point:2.2 }]
 } } });
 const config = require('../miniprogram/config');
 const p = page('grades');
 await p.onShow();
 assert.equal(p.data.summary.gpa, '4.000');
 await p.rule(event({}, '2'));
 assert.match(p.data.summary.note, /暂未启用/);
 config.newGpaRule = { cohorts: { from: 2025 }, scores: [[90, 3.8], [0, 0]] };
 try {
  await p.onShow();
  assert.equal(p.data.summary.gpa,'3.800');
  await p.rule(event({},'0'));
  await p.cohort(event({},'2024'));
  assert.equal(p.data.summary.gpa,'4.000');
  assert.deepEqual(await storage.get('prefs.real'),{gpaRule:'auto',cohort:2024});
  await p.onShow();
  assert.equal(p.data.prefs.cohort,2024);
  await p.cohort(event({},''));
  assert.equal(p.data.summary.gpa,'3.800');
  await p.rule(event({},'3'));
  assert.equal(p.data.summary.gpa,'2.200');
 } finally { delete config.newGpaRule; }
});

test('file picker sends raw bytes to core and persists the resulting grades separately', async () => {
 const { storage } = await boot();
 const p = page('grades');
 await p.onShow();
 const academic = p.schoolGrades;
 const buffer = Uint8Array.from(Buffer.from('课程,学分,成绩\n测试课程,3,91')).buffer;
 let reading;
 wx.chooseMessageFile = options => {
  assert.deepEqual(options.extension,['csv','xls','xlsx']);
  options.success({tempFiles:[{name:'成绩.csv',path:'fake.csv',size:buffer.byteLength}]});
 };
 wx.getFileSystemManager = () => ({readFile(options){
  assert.equal(options.encoding,undefined);
  reading=options.success({data:buffer});
 }});
 p.importFile();
 await reading;
 assert.equal(p.data.source,'import');
 assert.equal(p.schoolGrades,academic);
 assert.equal((await storage.get('import.demo')).grades[0].name,'测试课程');
 assert.equal(p.data.summary.gpa,'4.000');
});

test('legacy phone-grade selections and saved schemes still follow their original grade keys', async () => {
 const oldKey = JSON.stringify(['2020','同名','必修',3]);
 const {storage} = await boot('real',{seed:{
  'superjlu.cache.real':{courses:[],grades:[{key:oldKey,name:'同名',score:'90',credit:3,term:'2020',nature:'必修'}]},
  'superjlu.selection.real':{[oldKey]:false},
  'superjlu.schemes.real':[{name:'旧方案',keys:[oldKey]}]
 }});
 const p=page('grades');
 await p.onShow();
 const key=p.data.visible[0].key;
 assert.notEqual(key,oldKey);
 assert.equal(p.data.visible[0].checked,false);
 await p.useScheme(event({i:0}));
 assert.equal(p.data.visible[0].checked,true);
 assert.equal((await storage.get('selection.real')).values[key],true);
});
