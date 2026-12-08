const api = require('./services/api');
const store = require('./services/store');
const storage = require('./services/storage');
const config = require('./config');
const ui = require('./utils/ui');
App({
  globalData: { mode: 'real', snapshot: null, offline: false, schoolLoggedIn: false },
  onLaunch() {
    this.ready = this.restore().catch(error => {
      this.startupError = error;
      ui.error(error);
    });
    return this.ready;
  },
  async restore() {
    this.startupError = null;
    await storage.init();
    const mode = await storage.get('mode') === 'demo' ? 'demo' : 'real';
    const snapshot = await store.read(mode);
    this.globalData = { mode, snapshot, offline: false, schoolLoggedIn: false };
    if(mode==='real'&&snapshot.connectionSource!=='phone-browser'&&['direct','hybrid'].includes(config.transport)) {
      api.reset();
      // Anonymous reachability check only; never submit credentials at startup.
      this.checkSchoolNetwork().catch(ui.error);
    }
  },
  checkSchoolNetwork() {
    const task = (async () => {
      if(config.transport==='hybrid' && !await storage.get('hybridConsent')) {
        return {ok:false,message:'请先在绑定页面同意云端认证隐私说明，再检测校园网连接'};
      }
      return require('./services/direct').probe();
    })().catch(error=>({ok:false,message:error.message,code:error.code})).then(result=>{
      if(this.globalData.directNetworkCheck===task)this.globalData.directNetwork=result;
      return result;
    });
    this.globalData.directNetworkCheck=task;
    return task;
  },
  async setMode(mode) {
    const snapshot = await store.read(mode);
    await storage.set('mode', mode);
    api.reset();
    this.globalData = { mode, snapshot, offline: false, schoolLoggedIn: false };
  },
  async importSnapshot(snapshot) {
    await store.replace(snapshot);
    api.reset();
    this.globalData = { mode: 'real', snapshot, offline: false, schoolLoggedIn: false };
  },
  async load(refresh = false) {
    await this.ready;
    if (this.startupError) throw this.startupError;
    const state = this.globalData;
    if (state.mode === 'demo') return state.snapshot;
    if(config.transport==='browser' || state.snapshot.connectionSource==='phone-browser'){
      if(refresh){const e=new Error('请在手机 Safari 重新读取学校数据后导入');e.code='PHONE_BROWSER_REQUIRED';throw e;}
      return state.snapshot;
    }
    try {
      const data = refresh ? await api.sync() : await api.request('/api/data', 'GET');
      const session = await api.request('/api/session', 'GET');
      if (state !== this.globalData) return this.globalData.snapshot;
      if (!['direct','hybrid'].includes(config.transport)) await store.write('real', data);
      state.schoolLoggedIn = !!session.logged_in;
      state.snapshot = data;
      state.offline = false;
      return data;
    } catch (error) {
      state.offline = !!state.snapshot.updated;
      if (error.code === 'SCHOOL_SESSION_EXPIRED') state.schoolLoggedIn = false;
      if (!refresh) return this.globalData.snapshot;
      throw error;
    }
  }
});
