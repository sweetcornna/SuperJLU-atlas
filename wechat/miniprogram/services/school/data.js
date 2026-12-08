// Field mappings and read-only endpoints ported from the pinned SuperJLU modules (MIT).
const {parseScore,parseGrades,parseExam,normalizePlan,planNodes,mergePlanNodes,renderPlanGroups,resolvePlanCourses,validDay,addDays,weekdayOf,localISO,inExamTermBoundary,precedingTerm,examStatus,pendingExam}=require('../../vendor/offline');
const {failure,resolveUrl,parseUrl}=require('./http'),{decode,attr}=require('./cas');
const s=v=>v===null||v===undefined?'':String(v).trim().replace(/^(-?\d+)\.0$/,'$1');
const number=v=>s(v)!==''&&Number.isFinite(Number(v))?Number(v):null;
const pick=(r,keys)=>{for(const k of keys)if(s(r[k]))return s(r[k]);return '';};
const passed=v=>/^(通过|合格|已修|已完成|是|true|1)$/.test(s(v))||parseScore(v)>=60;
const stopsRead=e=>['SCHOOL_SESSION_EXPIRED','LOGIN_CANCELLED','SCHOOL_DATA_LIMIT','UNTRUSTED_REDIRECT'].includes(e.code);
function course(r){
  const name=s(r.KCM),weekday=Number(r.SKXQ),start=Number(r.KSJC),end=Number(r.JSJC),weeks=[];
  [...s(r.SKZC)].forEach((x,i)=>{if(x==='1')weeks.push(i+1);});
  if(!name||!weeks.length||!Number.isInteger(weekday)||weekday<1||weekday>7||!Number.isInteger(start)||!Number.isInteger(end)||start<1||end<start||end>20)return null;
  return {name,code:s(r.KCH)||undefined,classId:s(r.JXBID)||undefined,
    teacher:[...new Set(s(r.SKJS).split(',').map(x=>x.split('/')[0].trim()).filter(Boolean))].join(','),location:s(r.JASMC)||'待定',weekday,start,end,weeks};
}
function grades(rows) {
  return parseGrades(rows).map(g=>({
    name:g.name,credit:g.credit,score:g.scoreText,term:g.term,nature:g.nature,jw_point:g.reportedPoint,
    code:g.code,category:g.category,retake:g.retake
  }));
}
function date(v) {let m=/(\d{4})[-/.年]?(\d{2})[-/.月]?(\d{2})/.exec(s(v));if(!m)return '';const d=m[1]+'-'+m[2]+'-'+m[3];return validDay(d)?d:'';}
function time(v) {const m=/^(\d{1,2}):?(\d{2})(?::\d{2})?$/.exec(s(v));return m&&+m[1]<24&&+m[2]<60?m[1].padStart(2,'0')+':'+m[2]:'';}
function calendar(r,term) {
  const start=date(r.XQKSRQ);if(!start)throw failure('学校校历缺少有效开始日期','SCHOOL_FORMAT_CHANGED');
  return {term,start_date:start,first_monday:addDays(start,1-weekdayOf(start)),total_weeks:Number(r.ZZC)||0,teaching_weeks:Number(r.ZJXZC)||0};
}
function periods(rows) {
  const useful=rows.filter(r=>!['0','否','false'].includes(s(r.SFSY))),counts={};useful.forEach(r=>{const c=s(r.XXXQ);counts[c]=(counts[c]||0)+1;});
  const campus=Object.keys(counts).sort((a,b)=>counts[b]-counts[a])[0],out={};
  for(const r of useful.filter(r=>s(r.XXXQ)===campus)){const i=Number(r.DM||r.PX||s(r.MC).replace(/\D/g,'')),a=time(r.KSSJ),b=time(r.JSSJ);if(i&&a&&b&&!out[i])out[i]=[a,b];}return out;
}
function completion(summary,plan,rows) {
  const required=number(summary.YQXF)===null?number(plan.ZSYQXF):number(summary.YQXF),earned=number(summary.WCXF)===null?number(plan.YWCXF):number(summary.WCXF);
  return {plan:s(summary.PYFAMC)||s(plan.PYFAMC),required,earned,groups:rows.map(g=>{
    const required=number(g.YQXF),earned=number(g.WCXF);return {name:s(g.KZM)||s(g.KCXZDM_DISPLAY)||'未命名课组',required,earned,passed:passed(g.SFTG),missing:required!==null&&earned!==null?Math.max(0,required-earned):null};
  })};
}
function applyPlanCredits(groups, rows, treeRows, courses) {
  const namedRows = rows.map((row, i) => ({...row, KZH: s(row.KZH) || `wechat:${i}`, KZM: groups[i].name}));
  const completed = new Map(namedRows.map((row, i) => [row.KZH, groups[i].passed]));
  const nodes = mergePlanNodes(planNodes(treeRows), planNodes(namedRows));
  const {groups: byCode} = renderPlanGroups(nodes, courses);
  return nodes.map(node => {
    const {name, earned: total, inProgress} = byCode.get(node.code);
    const {required} = node, earned = total || node.earned;
    const missing = required !== null && earned !== null ? Math.max(0, required - earned) : null;
    return {name, required, earned, inProgress, missing, passed: completed.get(node.code) === true || missing === 0};
  });
}
class SchoolData {
  constructor(client){this.client=client;this.context={};this.roomMeta=null;}
  async refresh(previous) {
    const c=this.client;c.requireLogin();const data=JSON.parse(JSON.stringify(previous)),failures=[],updated={...data.module_updated};let successes=0,studentId='';
    const step=async(key,fn)=>{try{data[key]=await fn();updated[key]=new Date().toISOString();successes++;}catch(e){if(stopsRead(e))throw e;failures.push(key);}};
    await c.enter('wdkb');
    const terms=await c.query('wdkb','modules/jshkcb/dqxnxq.do',{},'dqxnxq');
    const term=terms[0]&&s(terms[0].DM);if(!term)throw failure('学校未返回当前学期，请稍后重试','SCHOOL_FORMAT_CHANGED');
    let schoolCourses=data.courses||[];
    await step('courses',async()=>{
      schoolCourses=(await c.query('wdkb','modules/xskcb/cxxszhxqkb.do',{XNXQDM:term},'cxxszhxqkb')).map(course).filter(Boolean);
      return schoolCourses.map(({classId,...slot})=>slot);
    });
    await step('calendar',async()=>{const bits=term.split('-'),xq=bits.pop(),r=await c.query('wdkb','modules/xskcb/cxxljc.do',{XN:bits.join('-'),XQ:xq},'cxxljc');return calendar(r[0]||{},term);});
    await step('periods',async()=>{const p=periods(await c.query('wdkb','modules/jshkcb/jc.do',{},'jc'));if(!Object.keys(p).length)throw failure('学校未返回节次时间');return p;});
    await step('grades',async()=>{
      await c.enter('cjcx');const querySetting=JSON.stringify([{name:'SFYX',caption:'是否有效',linkOpt:'AND',builderList:'cbl_m_List',builder:'m_value_equal',value:'1',value_display:'是'},{name:'SHOWMAXCJ',caption:'显示最高成绩',linkOpt:'AND',builderList:'cbl_m_List',builder:'m_value_equal',value:'0',value_display:'否'}]);
      let rows=await c.query('cjcx','modules/cjcx/xscjcx.do',{querySetting,'*order':'-XNXQDM,-KCH,-KXH'},'xscjcx',true);
      if(!rows.length)rows=await c.query('cjcx','modules/cjcx/xscjcx.do',{querySetting:'[]','*order':'-XNXQDM,-KCH,-KXH'},'xscjcx',true);
      studentId=rows.length?s(rows[0].XH):'';return grades(rows);
    });
    await step('exams',async()=>{
      await c.enter('studentWdksapApp');
      const read=async term=>{
        let rows;
        try{rows=await c.query('studentWdksapApp','WdksapController/cxxsksap.do',{requestParamStr:JSON.stringify({XNXQDM:term,'*order':'-KSRQ,-KSSJMS'})},'cxxsksap');}
        catch(e){if(stopsRead(e))throw e;rows=await c.query('studentWdksapApp','modules/wdksap/wdksap.do',{XNXQDM:term},'wdksap');}
        return rows.map(row=>{
          const originalTerm=s(row.XNXQDM)||term;
          const exam=parseExam(row,originalTerm);
          const day=exam&&!exam.date&&date(row.KSSJMS);
          return day?parseExam({...row,KSRQ:day},originalTerm):exam;
        }).filter(Boolean);
      };
      const current=await read(term),items=new Map(current.map(exam=>[exam.id,exam]));
      const at=localISO(new Date()),day=at.slice(0,10),prior=precedingTerm(term);
      const start=data.calendar&&data.calendar.term===term?data.calendar.first_monday:null;
      const pending=exam=>pendingExam(examStatus(exam,at),exam.date,day);
      const knownTerm=previous.calendar&&previous.calendar.term;
      if(prior&&(inExamTermBoundary(term,day,start,knownTerm)||(previous.exams||[]).some(exam=>exam.term===prior&&pending(exam)))){
        for(const exam of await read(prior))if(pending(exam)&&!items.has(exam.id))items.set(exam.id,exam);
      }
      return [...items.values()].map(exam=>({name:exam.name,date:exam.date||'',start:exam.start||'',end:exam.end||'',
        location:exam.place,seat:exam.seat||'',kind:exam.kind||'',term:exam.term}));
    });
    await step('official_gpa',async()=>{
      await c.enter('cjcx');const rows=await c.query('cjcx','modules*cjcx/rxylgpacx/rxylgpacxcx.do',{pageSize:'10',pageNumber:'1'},'rxylgpacxcx');
      const r=rows[0]||{},labels={ZGCJGPA:'官方GPA（最高成绩）',PJJD:'平均绩点',JQPJF:'加权平均分',GPA:'官方GPA',PPJDCX:'平均学分绩点（初修）',PPJDZG:'平均学分绩点（最高）'};
      const items=Object.keys(labels).filter(k=>s(r[k])).map(k=>({label:labels[k],value:s(r[k])}));if(!items.length)throw failure('学校未提供官方汇总绩点');return {items};
    });
    let plan={},summary={},groupRows=[];
    await step('completion',async()=>{
      await c.enter('xsfacx');const p=await c.query('xsfacx','modules/pyfacxepg/grpyfacx.do',{},'grpyfacx');plan=p[0]||{};
      await c.enter('xywccx');const r=await c.query('xywccx','modules/xywccx/cxxsscfa.do',{SCLBDM:'04','*order':'-CZSJ'},'cxxsscfa');summary=r[0]||{};
      const context={XH:s(summary.XH||plan.XH),PYFADM:s(summary.PYFADM||plan.PYFADM),BYNJDM:s(summary.BYNJDM)||'-',SCLBDM:s(summary.SCLBDM)||'04'};
      this.context=context;if(context.XH&&context.PYFADM)groupRows=await c.query('xywccx','modules/xywccx/cxscfakz.do',context,'cxscfakz');
      if(!Object.keys(summary).length&&!Object.keys(plan).length)throw failure('学校未提供学业完成数据');return completion(summary,plan,groupRows);
    });
    await step('plan_courses',async()=>{
      if(!this.context.XH||!this.context.PYFADM)throw failure('学校未提供个人培养方案参数');
      await c.enter('xywccx');
      const rows=await c.query('xywccx','modules/xywccx/cxscfakzkc.do',this.context,'cxscfakzkc',true);
      const planGrades=(data.grades||[]).map(({code,name,score,term})=>({code,name,scoreText:score,term}));
      const courses=resolvePlanCourses(normalizePlan(rows),planGrades,schoolCourses).filter(({course})=>course.name);
      if(data.completion&&!failures.includes('completion')){
        const querySetting=JSON.stringify([{name:'PYFADM',value:s(plan.PYFADM)||this.context.PYFADM,linkOpt:'AND',builder:'equal'}]);
        let treeRows=[];
        try{
          await c.enter('xsfacx');
          treeRows=await c.query('xsfacx','modules/pyfacxepg/kzcx.do',{querySetting},'kzcx',true);
        }catch(e){if(stopsRead(e))throw e;}
        data.completion.groups=applyPlanCredits(data.completion.groups,groupRows,treeRows,courses);
      }
      return {courses:courses.map(({course:{name,code,credit,group,nature},term,score,status})=>({name,code,credit,group,nature,term,score,status}))};
    });
    if(!successes)throw failure('本次未能同步任何模块，请稍后重试');
    const year=/^(19\d{2}|20\d{2})\d+$/.exec(this.context.XH||studentId);
    if(year)data.cohort=Number(year[1]);
    return {...data,updated:new Date().toISOString(),failures,module_updated:updated,first_monday:(data.calendar||{}).first_monday||''};
  }
  async notices(body) {
    const routes={'csw-xytz':['https://csw.jlu.edu.cn/index/xytz_.htm','软件学院'],'ccst-xytz':['https://ccst.jlu.edu.cn/xwzx/xytz.htm','计算机学院'],'179577':['https://oa.jlu.edu.cn/defaultroot/PortalInformation!jldxList.action?channelId=179577&startPage=1','校内通知']};
    const target=routes[body.category];if(!target)throw failure('未知通知来源','INVALID_INPUT');
    const r=await this.client.http.request(target[0]);if(r.status!==200)throw failure('学校通知暂时无法访问');
    const html=String(r.body),items=[],seen=new Set();
    const blocks=body.category==='179577'?[html]:html.match(/<li\b[^>]*>[\s\S]*?<\/li>/gi)||[];
    for(const block of blocks)for(const m of block.matchAll(/<a\b([^>]+)>([\s\S]*?)<\/a>/gi)) {
      const href=attr(m[1],'href');if(!(/info\/\d+\/\d+\.htm/.test(href)||/PortalInformation!getInformation.action\?/.test(href)))continue;
      let url;try{url=resolveUrl(href,target[0]);}catch(e){continue;}if(parseUrl(url).host!==parseUrl(target[0]).host||seen.has(url))continue;
      const title=decode(attr(m[1],'title')||m[2].replace(/<[^>]*>/g,'')).trim();if(!title||body.keyword&&!title.includes(body.keyword))continue;
      const d=/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(block);seen.add(url);items.push({id:url,title,url,dept:target[1],time:body.category==='179577'?'':d?d[1]+'-'+d[2].padStart(2,'0')+'-'+d[3].padStart(2,'0'):''});
    }
    return {items:items.slice(0,50),hint:items.length?'':'未取得通知条目，学校页面可能需要单独登录或已调整结构'};
  }
  async roomMetadata() {
    if(this.roomMeta)return this.roomMeta;const c=this.client;await c.enter('kxjas');
    const r=await c.http.request('https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjscx.do?*json=1');
    if(r.status!==200)throw failure('空教室查询元数据暂不可用');let obj;try{obj=typeof r.body==='string'?JSON.parse(r.body):r.body;}catch(e){throw failure('空教室查询参数需要适配学校当前版本','SCHOOL_FORMAT_CHANGED');}
    const controls=[];const walk=v=>{if(!v||typeof v!=='object')return;if(Array.isArray(v))return v.forEach(walk);if(typeof v.name==='string'&&/^[A-Z][A-Z0-9_]{1,30}$/.test(v.name))controls.push(v);Object.values(v).forEach(walk);};walk(obj);
    if(!controls.length)throw failure('未取得空教室查询参数，已停止查询','SCHOOL_FORMAT_CHANGED');this.roomMeta=controls;return controls;
  }
  async buildings(campus) {
    const meta=await this.roomMetadata(),control=meta.find(x=>/教学楼|楼宇|建筑物/.test(s(x.caption))),url=control&&(control.url||control.dict);
    if(!url||typeof url!=='string')return {buildings:[]};
    const base='https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjscx.do',target=resolveUrl(url,base);
    if(parseUrl(target).host!=='iedu.jlu.edu.cn'||!/\.do(?:\?|$)/.test(target))throw failure('教学楼字典地址异常');
    const r=await this.client.http.request(target+(target.includes('?')?'&':'?')+'XXXQDM='+encodeURIComponent(campus));
    let obj;try{obj=typeof r.body==='string'?JSON.parse(r.body):r.body;}catch(e){return {buildings:[]};}
    const rows=Array.isArray(obj)?obj:obj&&Array.isArray(obj.rows)?obj.rows:[];return {buildings:rows.slice(0,300).map(r=>({code:s(r.id||r.DM),name:s(r.name||r.MC)})).filter(r=>r.code&&r.name)};
  }
  async rooms(body) {
    if(!/^(01|02|03|04|05|06)$/.test(s(body.campus))||!validDay(body.date)||!/^\d{1,2}(?:-\d{1,2})?$/.test(body.periods))throw failure('请选择有效的校区、日期和节次','INVALID_INPUT');
    const [a,b]=body.periods.split('-').map(Number),end=b||a;if(a<1||a>end||end>14)throw failure('节次必须在 1–14 之间','INVALID_INPUT');
    const minimum=Number(body.seat_min)||0;if(!Number.isInteger(minimum)||minimum<0||minimum>2000)throw failure('座位数应为 0–2000 的整数','INVALID_INPUT');
    const meta=await this.roomMetadata(),names=new Set(meta.map(x=>x.name)),choose=(keys)=>keys.find(k=>names.has(k));
    const camp=choose(['XXXQDM','XXXQ','XQDM']),day=choose(['KXRQ','RQ','CXRQ']),period=choose(['JC','JCDM','KSJC']);
    if(!camp||!day||!period)throw failure('学校空教室参数与当前版本不同，已停止查询','SCHOOL_FORMAT_CHANGED');
    const values={[camp]:body.campus,[day]:body.date,[period]:Array.from({length:end-a+1},(_,i)=>a+i).join(',')};
    const building=choose(['JXLDM','JZWDM','LH']);if(body.building&&building)values[building]=body.building;
    const querySetting=Object.keys(values).map(name=>({name,value:values[name],linkOpt:'AND',builder:'equal'}));
    values.querySetting=JSON.stringify(querySetting);const rows=await this.client.query('kxjas','modules/kxjscx/cxkxjs.do',values,'cxkxjs',true);
    return {rooms:rows.map(r=>({name:pick(r,['JASMC','JSMC','MC']),building:pick(r,['JXLDM_DISPLAY','JZWDM_DISPLAY','JXLMC']),campus:pick(r,['XXXQDM_DISPLAY','XXXQ_DISPLAY']),seats:pick(r,['SKZWS','ZWS','ZWS1','JASRL']),kind:pick(r,['JASLXDM_DISPLAY','JSLXDM_DISPLAY','JASLX']),free_periods:body.periods})).filter(r=>r.name&&(!minimum||number(r.seats)!==null&&number(r.seats)>=minimum))};
  }
}
module.exports={SchoolData,course,grades,calendar,periods,completion};
