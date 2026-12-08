const path=require('node:path');
const assert=require('node:assert/strict');
const storage=require('../miniprogram/services/storage');
const root=path.resolve(__dirname,'..');
async function boot(mode='demo', {seed={}, beforeLaunch}={}) {
 require('../miniprogram/config').transport='http';
 require('../miniprogram/config').apiBase='https://api.example.test';
 const legacy=new Map(Object.entries(seed));
 if(mode!==null)legacy.set('superjlu.mode',mode);
 const encrypted=new Map(),writes=[];
 const calls=[];
 global.wx={
  canIUse:()=>true,
  getStorageInfo:({success})=>success({keys:[...legacy.keys(),...encrypted.keys()]}),
  getStorage:({key,encrypt,success,fail})=>{
   const data = (encrypt ? encrypted : legacy).get(key);
   if(data===undefined)fail({errMsg:'getStorage:fail data not found'});
   else success({data:structuredClone(data)});
  },
  setStorage:({key,data,encrypt,success,fail})=>{
   assert.equal(encrypt,true);
   const size=v=>Buffer.byteLength(JSON.stringify(v));
   const occupied=[...encrypted].reduce((n,[k,v])=>n+(k===key?0:size(v)),0);
   if(size(data)>700000 || occupied+size(data)>7100000)return fail({errMsg:'setStorage:fail quota'});
   writes.push({key,encrypt});
   encrypted.set(key,structuredClone(data));success({});
  },
  removeStorage:({key,success})=>{legacy.delete(key);encrypted.delete(key);success({});},
  getDeviceInfo:()=>({platform:'devtools'}),showToast:v=>calls.push(['toast',v]),showModal:v=>calls.push(['modal',v]),
  navigateTo:v=>calls.push(['navigate',v]),switchTab:v=>calls.push(['tab',v]),stopPullDownRefresh(){},
  setClipboardData:v=>{calls.push(['clipboard',v]);if(v.success)v.success({});},chooseMessageFile:v=>calls.push(['choose',v]),
  login(){throw new Error('Unexpected network login in offline test');},
  request(){throw new Error('Unexpected network request in offline test');}
 };
 let app;
 global.App=x=>{app=x;};
 const file=path.join(root,'miniprogram/app.js');delete require.cache[require.resolve(file)];require(file);
 global.getApp=()=>app;
 if(beforeLaunch)beforeLaunch();
 await app.onLaunch();
 return {app,storage,calls,legacy,encrypted,writes};
}
function page(name){
 let result;global.Page=x=>{result=x;};
 const file=path.join(root,'miniprogram/pages',name,'index.js');delete require.cache[require.resolve(file)];require(file);
 result.data=structuredClone(result.data);
 result.setData=function(update){Object.assign(this.data,update);};
 return result;
}
const event=(dataset={},value='')=>({currentTarget:{dataset},detail:{value}});
module.exports={boot,page,event,root};
