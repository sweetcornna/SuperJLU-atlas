const ui=require('../../utils/ui'),sync=require('../../services/phone-sync');
const clipboardHelp = '若设备不允许写入空内容，请复制一段无敏感信息的文字覆盖剪贴板。';
Page({
 data:{agreed:false,error:'',preview:null,imported:false,busy:false,clipboardStatus:''},
 agree(e){this.setData({agreed:e.detail.value.includes('local')});},
 copySchool(){this.copy('https://iedu.jlu.edu.cn/jwapp/sys/wdkb/*default/index.do');},
 copyScript(){this.copy(require('../../data/phone-bookmark'));},
 copy(data){
  wx.setClipboardData({data,success:()=>{this.clipboardPending=false;this.setData({clipboardStatus:''});}});
 },
 paste(){
  if(this.data.busy)return;
  this.packet=null;this.setData({error:'',preview:null,imported:false,busy:true,clipboardStatus:''});
  wx.getClipboardData({
   success:r=>{
    this.clipboardPending=String(r.data).startsWith(sync.prefix);
    if(this.closed){this.clearClipboard();return;}
    try{const parsed=sync.parse(r.data);this.packet=parsed.snapshot;this.setData({preview:parsed.preview});}
    catch(e){this.setData({error:e.message});}
    this.setData({busy:false});
   },
   fail:()=>{if(!this.closed)this.setData({busy:false,error:'未能读取剪贴板，请允许本次粘贴后重试'});}
  });
 },
 apply(){
  if(this.data.busy)return;
  if(!this.data.agreed)return this.setData({error:'请先同意仅在本机保存本人教务数据'});
  if(!this.packet)return this.setData({error:'请先粘贴并预览本次结果'});
  const packet=this.packet,p=this.data.preview;
  try{sync.captureTime(packet.updated);}catch(e){return this.setData({error:e.message});}
  this.setData({busy:true});
  wx.showModal({title:'导入本次学校数据',content:'课程 '+p.courses+' 条，成绩 '+p.grades+' 条，考试 '+p.exams+' 条。将替换本机原有教务缓存及计算选择；本次失败的模块保持空白。请确认这些数据属于本人。',confirmText:'确认导入',success:async r=>{
    if(this.closed)return;
    if(!r.confirm)return this.cancel();
    try{
      sync.captureTime(packet.updated);
    }catch(e){this.setData({busy:false,error:e.message});return;}
    try{
      await getApp().importSnapshot(packet);
      this.packet=null;
      const clearing=this.clearClipboard();
      if(!this.closed)this.setData({imported:true,error:'',preview:null});
      await clearing;
    }catch(e){if(!this.closed)this.setData({error:'本机保存失败：'+e.message+'。可重新确认导入。'});}
    finally{if(!this.closed)this.setData({busy:false});}
  },fail:()=>this.setData({busy:false})});
 },
 done(){wx.switchTab({url:'/pages/schedule/index'});},
 cancel(){
  this.packet=null;
  this.setData({preview:null,error:'',busy:false});
  return this.clearClipboard();
 },
 clearClipboard(){
  if(!this.clipboardPending)return;
  this.clipboardPending=false;
  return new Promise(resolve=>wx.setClipboardData({
   data:'',
   success:()=>{if(!this.closed)this.setData({clipboardStatus:'已清除剪贴板中的教务结果。'});resolve();},
   fail:()=>{
    const platform=wx.getDeviceInfo().platform;
    const note=(platform==='ios'?'iOS 上微信可能无法写入空剪贴板。':'微信未能清除剪贴板。')+clipboardHelp;
    if(this.closed)wx.showToast({title:'请复制其他文字覆盖教务结果',icon:'none'});
    else this.setData({clipboardStatus:note});
    resolve();
   }
  }));
 },
 onUnload(){this.closed=true;this.packet=null;this.clearClipboard();},
 go:ui.go
});
