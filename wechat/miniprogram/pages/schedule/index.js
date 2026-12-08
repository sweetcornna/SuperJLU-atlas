const a = require('../../utils/academic');
const ui = require('../../utils/ui');
const storage = require('../../services/storage');
Page({
  data: { week:1, layout:'week', days:[], courses:[], periods:[], conflicts:[] },
  async onShow() {
    const app = getApp();
    await app.ready;
    if(app.startupError)return;
    const s = app.globalData;
    this.snapshot = s.snapshot || {};
    const monday = a.firstMonday(this.snapshot, await storage.get('monday.'+s.mode));
    this.timetable = a.schedule(this.snapshot, monday);
    const current = this.timetable.weekOf(a.iso()), maxWeeks = this.timetable.weeks || 20;
    this.setData({ mode:s.mode, current, maxWeeks, week:Math.max(1,Math.min(current,maxWeeks)), hasMonday:!!monday });
    this.render();
  },
  render() {
    const week=this.data.week;
    const courses=this.timetable.week(week).map((c,i)=>({
      ...c, id:i, weekdayLabel:'周'+a.weekdays[c.weekday-1],
      style:'grid-column:'+(c.weekday+1)+';grid-row:'+c.start+'/span '+(c.end-c.start+1)+';',
      color:'tone'+(i%5)
    }));
    const conflicts=courses.filter((c,i)=>courses.some((b,j)=>i!==j && c.weekday===b.weekday && c.start<=b.end && b.start<=c.end)).map(c=>c.name);
    const starts = new Map(this.timetable.periods.map(p=>[p.n,p.start]));
    this.setData({ days:this.timetable.days(week), courses,
      periods:Array.from({length:Math.max(11,...courses.map(c=>c.end))},(_,i)=>({n:i+1,time:starts.get(i+1)||''})),
      conflicts:[...new Set(conflicts)], empty:!courses.length });
  },
  changeWeek(e) {
    const week=this.data.week+Number(e.currentTarget.dataset.delta);
    if(week>=1 && week<=this.data.maxWeeks) { this.setData({week});this.render(); }
  },
  thisWeek() { this.setData({week:Math.max(1,Math.min(this.data.current,this.data.maxWeeks))});this.render(); },
  layout(e) { this.setData({ layout:e.currentTarget.dataset.layout }); },
  detail(e) {
    const c=this.data.courses[Number(e.currentTarget.dataset.id)];
    wx.showModal({ title:c.name, content:c.weekdayLabel+' · '+c.time+'\n'+c.location+'\n教师：'+c.teacher+'\n周次：'+c.weeks.join('、'), showCancel:false });
  },
  go:ui.go
});
