// 更多：账号（登录 / 验证教务会话 / 退出）、校园服务一键直达、网络与连接、提醒与小组件、外观、数据（导出/导入课表修改、iCal）、
// 演示模式、检查更新、关于（原作者署名与原仓库链接、开源许可、非官方声明）、隐私说明。
// 进入本页不发任何网络请求；所有联网动作都由用户点击触发，失败只给出提示、不抛到外层。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CampusLink, Prefs } from '../../types.ts';
import { state, ctx, navMode, info, hasCap, today, clock, scopeOf } from '../../app/context.ts';
import { goTab, push, intent } from '../../app/nav.ts';
import { lookupRoute } from '../../app/router.ts';
import { textSize, setTextSize } from '../../app/fontScale.ts';
import { TEXT_SIZES } from '../../app/textScale.ts';
import { toast } from '../../app/toast.ts';
import { icsSkippedNote } from '../../app/files.ts';
import type { PageProps } from '../../app/tabs.tsx';
import { PageHeader, ListGroup, ListRow, Segmented, Switch, Card, BrandMark, Button, Banner, Badge, EmptyState, Skeleton, Spinner, Icon, openSheet, openMenu } from '../../components/index.ts';
import { adoptCss } from '../login/css.ts';
import { classify } from '../login/errors.ts';
import sharedCss from '../login/shared.css' with { type: 'text' };
import css from './more.css' with { type: 'text' };
import { pendingExams } from '../exams/logic.ts';
import { accountLine, legacyNote, reminderCoverage, b64ToUtf8, fileName, importSummary, networkVerdict, overlayCount, previewBackup, REMINDER_OPTIONS, reminderLabel, utf8ToB64, widgetGuide, type BackupTerm, type NetItem } from './logic.ts';

adoptCss('pages-b', sharedCss as string);
adoptCss('more', css as string);

export const ATLAS_REPO = 'https://github.com/sweetcornna/SuperJLU-atlas';
export const ORIGINAL_REPO = 'https://github.com/Runa-Asahi/SuperJLU';
const fail = (e: unknown) => { toast(classify(e).text, { kind: 'error' }); };
const openUrl = (u: string) => ctx.host.open.url(u).catch(fail);
const openLogin = (o?: { reason?: 'expired' }) => import('../login/index.tsx').then(m => m.openLogin(o)).catch(fail);
const ROUTE_OPTS = [{ value: 'direct' as const, label: '校园网直连' }, { value: 'webvpn' as const, label: '校外 WebVPN' }];
const setPref = <K extends keyof Prefs>(k: K, v: Prefs[K]) => ctx.app.settings.set(k, v).catch(fail);

/** Android 原生「小组件与后台设置」页（添加小组件、国产 ROM 自启动/后台引导）。约定见 bridge/PROTOCOL.md §5.1。 */
export const ANDROID_SETTINGS_URL = 'superjlu://android-settings';
async function openAndroidSettings() {
  try { await ctx.host.open.url(ANDROID_SETTINGS_URL); }
  catch { location.assign('/android-settings'); } // 尚未实现上面这条 open.url 的 Android 宿主：主框导航到 /android-settings，由 WebAssets 拦截
}

// ---------- 账号 ----------
function AccountCard() {
  const st = state.value;
  const [checking, setChecking] = useState(false);
  async function verify() {
    setChecking(true);
    try {
      const s = await ctx.app.auth.check();
      if (s === 'ok') toast('教务会话有效', { kind: 'ok' });
      else toast('教务会话已失效，请重新登录', { kind: 'error', action: { label: '重新登录', run: () => void openLogin({ reason: 'expired' }) } });
    } catch (e) { fail(e); } finally { setChecking(false); }
  }
  return (
    <Card class="account-card">
      <span class="avatar" aria-hidden="true">{st.demo ? '演示' : st.account?.name?.slice(-2) ?? '未'}</span>
      <div class="account-text">
        <strong class="t-title3">{st.demo ? '演示模式' : st.account ? st.account.name ?? st.account.username : '未登录'}</strong>
        <span class="t-footnote ink2">{accountLine(st)}</span>
      </div>
      <div class="account-actions">
        {st.demo ? <Button size="sm" onClick={() => void ctx.app.demo.exit().catch(fail)}>退出演示</Button>
          : !st.account ? <Button variant="primary" size="sm" icon="user" onClick={() => void openLogin()}>登录</Button>
          : <>
            {/* ui-B12：按钮文字始终是「验证教务会话」，验证中只换成转圈，结果用提示告知 */}
            <Button size="sm" icon="check" loading={checking} onClick={verify}>验证教务会话</Button>
            <Button variant="plain" size="sm" icon="logout" onClick={openLogout}>退出登录</Button>
          </>}
      </div>
    </Card>
  );
}

function openLogout() {
  openSheet({ title: '退出登录', content: close => <LogoutForm close={() => close()} /> });
}
function LogoutForm({ close }: { close(): void }) {
  const st = state.value;
  const saved = !!st.account && st.savedAccounts.includes(st.account.username);
  const [forget, setForget] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try { await ctx.app.auth.logout({ forgetPassword: forget }); close(); toast(forget ? '已退出，并删除了保存的密码' : '已退出登录'); }
    catch (e) { fail(e); setBusy(false); }
  }
  return (
    <div class="stack">
      <p class="t-callout ink2">退出后不再同步教务数据，需要重新登录才能继续同步。</p>
      {saved && (
        <div class="inline">
          <label class="grow t-callout" for="logout-forget">同时删除保存的密码<span class="note sub">下次登录需要重新输入密码</span></label>
          <Switch id="logout-forget" label="同时删除保存的密码" checked={forget} onChange={setForget} />
        </div>
      )}
      <div class="actions">
        <Button onClick={close}>取消</Button>
        <Button variant="danger" icon="logout" loading={busy} onClick={run}>退出登录</Button>
      </div>
    </div>
  );
}

// ---------- 校园服务 ----------
function CampusGroup() {
  const st = state.value;
  const [busy, setBusy] = useState<string | null>(null);
  const links = ctx.app.campus.links();
  const vpn = st.prefs.route === 'webvpn';
  async function jump(l: CampusLink) {
    if (busy) return;
    // 需要登录票据（sso）或要经 WebVPN 改写时才找核心；演示/未登录时直接打开原始地址（核心在这两种情况下不会给票据）
    const viaCore = !st.demo && !!st.account && (l.sso || (l.needsVpnOffCampus && vpn));
    if (!viaCore) { await openUrl(l.url); return; }
    setBusy(l.id);
    try {
      const r = await ctx.app.campus.jump(l.id);
      await ctx.host.open.url(r.url);
      if (r.viaVpn) toast('已通过 WebVPN 打开 ' + l.name);
    } catch (e) {
      const f = classify(e);
      toast(f.kind === 'session-expired' ? '没能自动登录「' + l.name + '」，可以直接打开后手动登录' : f.text, { kind: 'error', action: { label: '直接打开', run: () => void openUrl(l.url) } });
    } finally { setBusy(null); }
  }
  if (!links.length) return null;
  return (
    <ListGroup header="校园服务" footer={vpn ? '当前为校外 WebVPN：需要校内网络的服务会经 WebVPN 打开。' : '标有「校外需 WebVPN」的服务，在校外请先在「网络与连接」里切换到 WebVPN。'}>
      {links.map(l => (
        <ListRow key={l.id} icon={l.sso ? 'link' : 'globe'} title={l.name} onClick={() => void jump(l)}
          subtitle={<>{l.desc}{l.needsVpnOffCampus && !vpn && <span class="campus-tag"> · 校外需 WebVPN</span>}</>}
          trailing={busy === l.id ? <Spinner size={18} label={'正在打开' + l.name} /> : <Icon name="external" size="sm" />} />
      ))}
    </ListGroup>
  );
}

// ---------- 网络与连接 ----------
function RouteSeg() {
  const r = state.value.prefs.route;
  return <div class="more-seg"><Segmented label="连接方式" value={r} options={ROUTE_OPTS} onChange={v => void ctx.app.network.setRoute(v).catch(fail)} /></div>;
}

// ---------- 提醒与小组件 ----------
/** 开启要发通知的功能（上课提醒、锁屏显示下一节课 AN9-1）前请求通知权限；没有权限时提示去系统设置并返回 false，调用方不保存开启。 */
async function notifyAllowed() {
  const p = await ctx.host.notify.permission(true).catch(() => 'denied' as const);
  // Linux 的 'default' = 宿主无法查询（Flatpak 通知门户没有权限查询接口，拒绝只在投递时才知道）：照常保存，提示一句。
  // 其他平台的 'default' = 用户关掉了授权框没选：和拒绝一样不保存（否则提醒永远不会响）。
  const unknown = p === 'default' && info.value.platform === 'linux';
  if (p !== 'granted' && !unknown) { toast('没有通知权限：请在系统设置里允许 SuperJLU 发送通知', { kind: 'error' }); return false; }
  if (unknown) toast('无法确认通知权限；如果到时收不到提醒，请在系统设置里允许 SuperJLU 发送通知');
  return true;
}
async function pickReminder(anchor: Element | null) {
  const cur = state.value.prefs.classReminderMinutes;
  const v = await openMenu<string>(anchor, REMINDER_OPTIONS.map(m => ({ value: String(m), label: reminderLabel(m), checked: m === cur })), '上课提醒');
  if (v === undefined) return;
  const m = v === 'null' ? null : Number(v);
  if (m !== null && !(await notifyAllowed())) return;
  await setPref('classReminderMinutes', m);
}
/** 锁屏显示下一节课（Android 常驻通知）：Android 13 起新装默认没有通知权限，开启前先请求，关闭不需要。 */
async function setLockscreen(on: boolean) {
  if (on && !(await notifyAllowed())) return;
  await setPref('lockscreenNextClass', on);
}

// ---------- 数据 ----------
async function saveText(name: string, mime: string, text: string) {
  try {
    if (hasCap('file-save')) {
      const r = await ctx.host.file.save({ name, mime, data: utf8ToB64(text) });
      if (r === 'saved') toast('已保存 ' + name, { kind: 'ok' });
      else if (r === 'shared') toast('已分享 ' + name, { kind: 'ok' });
      return r;
    }
    await ctx.host.clipboard.write(text);
    toast('这个平台不能直接保存文件，内容已复制到剪贴板', { kind: 'ok' });
  } catch (e) { fail(e); return 'cancelled'; }
}
/** 课表修改备份：文件名沿用 v1 的 superjlu-schedule-edits 前缀，旧版用户一眼认得。 */
function overlayDoc(): string | null {
  try {
    const doc = ctx.app.schedule.exportOverlay();
    if (!overlayCount(doc)) { toast('还没有个人课表修改：手动添加、修改或隐藏课程后再导出'); return null; }
    return doc;
  } catch (e) { fail(e); return null; }
}
function exportOverlay() {
  const doc = overlayDoc();
  if (doc) void saveText(`superjlu-schedule-edits-${today.value.replace(/-/g, '')}.json`, 'application/json', doc);
}
function copyOverlay() {
  const doc = overlayDoc();
  if (doc) void ctx.host.clipboard.write(doc).then(() => toast('备份文本已复制，可以粘贴到另一台设备的「导入课表修改」', { kind: 'ok' }), fail);
}
function exportIcs() {
  const st = state.value;
  if (!st.slots.length) { toast('还没有课表：先登录同步，或手动添加课程'); return; }
  try {
    const skipped: string[] = [];
    const ics = ctx.app.schedule.exportIcs({ reminderMinutes: st.prefs.classReminderMinutes ?? 0, onSkipped: s => skipped.push(s.name) }); // 关 = 0：省略时核心默认带 15 分钟闹钟（C8-6）
    void saveText(fileName('课表', today.value, 'ics'), 'text/calendar', ics).then(r => { const note = r !== 'cancelled' && icsSkippedNote(skipped); if (note) toast(note, { ms: 8000 }); });
  } catch (e) { fail(e); }
}
function openImport() { openSheet({ title: '导入课表修改', content: close => <ImportForm close={() => close()} /> }); }
const termLabel = (t: BackupTerm) => (t.current ? (state.value.calendar?.termName || t.term) + '（当前学期）' : '学期 ' + t.term);
function ImportForm({ close }: { close(): void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [result, setResult] = useState<{ total: number; title: string; issues: string[] } | null>(null);
  const canPick = hasCap('file-pick') && typeof ctx.host.file.pick === 'function';
  const preview = useMemo(() => {
    if (!text.trim()) return null;
    let mine = '';
    try { mine = ctx.app.schedule.exportOverlay(); } catch { /* 读不到本机修改时按"没有已有修改"预览 */ }
    return previewBackup(text, mine, state.value.calendar?.termId ?? null);
  }, [text]);
  async function pick() {
    try {
      const f = await ctx.host.file.pick!({ accept: ['.json', 'application/json', 'text/plain'], maxBytes: 2_000_000 });
      if (f) { setText(b64ToUtf8(f.data)); setErr(''); setResult(null); }
    } catch (e) { fail(e); }
  }
  async function run() {
    const t = text.trim();
    if (!t) { setErr('请先选择备份文件，或把备份内容粘贴到这里'); return; }
    if (preview && 'error' in preview) { setErr(preview.error); return; }
    setBusy(true); setErr(''); setResult(null);
    const scope = scopeOf(state.peek());
    try {
      const r = await ctx.app.schedule.importOverlay(t);
      // UI9-2：按本次实际写入的条数（含其他学期）判断写入成功；写入了就用这次导入的撤销替换旧提示（部分导入也一样），撤销只在同一档案与学期执行（UI9-1）
      const s = importSummary(r, state.peek().calendar?.termId ?? null);
      if (s.total) toast(s.text, { kind: 'ok', key: 'overlay-undo', action: { label: '撤销', run: () => { if (scope === scopeOf(state.peek())) void ctx.app.schedule.overlay({ op: 'undo' }).then(() => toast('已撤销这次导入'), fail); } } });
      if (s.total && !r.issues.length) { close(); return; }
      setResult({ total: s.total, title: s.title, issues: r.issues });
    } catch (e) { setErr(classify(e).text); } finally { setBusy(false); }
  }
  const ok = preview && !('error' in preview) ? preview : null;
  const replaced = ok ? ok.terms.filter(t => t.existing > 0) : [];
  return (
    <div class="stack">
      <p class="t-callout ink2">导入旧版或其他设备上「导出课表修改」得到的备份（superjlu-schedule-edits.json，或旧版复制的备份文本）。</p>
      {canPick && <Button icon="file" onClick={pick}>选择备份文件</Button>}
      <label class="field" for="import-text">
        <span class="field-label t-footnote">{canPick ? '或粘贴备份内容' : '粘贴备份内容'}</span>
        <textarea id="import-text" class="field-input" value={text} spellcheck={false} aria-invalid={err || (preview && 'error' in preview) ? 'true' : undefined} aria-describedby="import-msg"
          onInput={e => { setText((e.currentTarget as HTMLTextAreaElement).value); setErr(''); setResult(null); }} />
        <span id="import-msg" class="field-msg t-footnote" role={err || (preview && 'error' in preview) ? 'alert' : undefined}>{err || (preview && 'error' in preview ? preview.error : '')}</span>
      </label>
      {ok && !result && (
        <Banner kind={replaced.length ? 'warn' : 'info'} title={`将导入 ${ok.total} 项修改`}>
          <span class="sub">{[ok.adds && `新增课程 ${ok.adds}`, ok.edits && `修改 ${ok.edits}`, ok.hides && `隐藏 ${ok.hides}`, ok.other && `其他 ${ok.other}`].filter(Boolean).join(' · ')}</span>
          <ul class="import-issues">
            {ok.terms.map(t => <li key={t.term}>{termLabel(t)}：{t.count} 项{t.existing ? `；本机这个学期已有 ${t.existing} 项修改，导入后以备份为准替换` : '；本机这个学期没有修改，直接加入'}</li>)}
          </ul>
          <span class="sub">其他学期的修改不受影响。导入后可以撤销一次。</span>
        </Banner>
      )}
      {result && (
        <Banner kind={result.total ? 'warn' : 'error'} title={result.title}>
          {result.issues.length ? <ul class="import-issues">{result.issues.slice(0, 5).map((x, i) => <li key={i}>{x}</li>)}{result.issues.length > 5 && <li>另有 {result.issues.length - 5} 条</li>}</ul> : '备份里没有可导入的修改。'}
        </Banner>
      )}
      <div class="actions">
        <Button onClick={close}>{result?.total ? '完成' : '取消'}</Button>
        <Button variant="primary" icon="download" loading={busy} disabled={!ok || !!result} onClick={run}>{ok ? `导入 ${ok.total} 项` : '导入'}</Button>
      </div>
    </div>
  );
}

// ---------- 检查更新 ----------
function UpdateGroup() {
  const st = state.value, i = info.value;
  const [checking, setChecking] = useState(false);
  if (i.platform === 'ios' || i.platform === 'wechat') return null; // App Store / 小程序由平台负责更新
  const off = st.prefs.updateChannel === 'off';
  async function check() {
    setChecking(true);
    try { const u = await ctx.app.update.check(); if (!u) toast('已是最新版本', { kind: 'ok' }); }
    catch (e) { toast('暂时无法检查新版本：' + classify(e).text, { kind: 'error' }); }
    finally { setChecking(false); }
  }
  return (
    <ListGroup header="更新" footer="检查更新只会匿名读取 GitHub 上公开的发布信息。">
      {st.update && !off && (
        <div class="row-pad"><Banner kind="info" title={'发现新版本 ' + st.update.latest} action={{ label: '前往下载', run: () => void openUrl(st.update!.url) }}>{st.update.notes || '前往发布页查看更新内容。'}</Banner></div>
      )}
      <div class="more-row-switch">
        <label class="t-body" for="more-update">自动检查新版本</label>
        <Switch id="more-update" label="自动检查新版本" checked={!off} onChange={v => void setPref('updateChannel', v ? 'stable' : 'off')} />
      </div>
      <ListRow icon="sync" title="检查更新" value={checking ? <Spinner size={18} label="正在检查" /> : '当前 ' + (i.appVersion || '开发版')} disabled={off || checking} onClick={check}
        {...(off ? { subtitle: '已关闭检查更新' } : {})} />
      <ListRow icon="external" title="发布页" subtitle="SuperJLU Atlas · GitHub Releases" onClick={() => void openUrl(ATLAS_REPO + '/releases')} />
    </ListGroup>
  );
}

/** 手机「学习」里的考试入口：待考数随分钟时钟重算（UI8-6，与考试页同口径）；只有这一行订阅时钟。 */
function ExamsRow() {
  const n = pendingExams(state.value.exams, clock.value).length;
  return <ListRow icon="exams" title="考试" value={n || undefined} chevron onClick={() => goTab('exams')} />;
}

// ---------- 根页 ----------
function MorePage(_: PageProps) {
  const st = state.value, i = info.value;
  // 深链：superjlu://more/network | about | privacy | widgets（渲染时读取 intent 以订阅它）
  const pending = intent.value;
  useEffect(() => {
    if (!pending || pending.tab !== 'more') return;
    intent.value = null;
    const name = pending.path[0];
    if (name && lookupRoute(routes, name)) push({ name }); // UI4-P2-3：不用 `in`（会命中 __proto__ / toString 等原型成员）；不认识的名字停在首页
  }, [pending]);
  const mobile = navMode.value === 'tabs';
  const guide = widgetGuide(i.platform, i.capabilities);
  const androidSettings = i.platform === 'android' && (hasCap('widgets') || hasCap('background-sync'));
  const expired = !st.demo && !!st.account && st.session.jwxt === 'expired';
  return (
    <div class="page more">
      <PageHeader title="更多" />
      {expired && <Banner kind="warn" title="登录已过期" action={{ label: '重新登录', run: () => void openLogin({ reason: 'expired' }) }}>重新登录后才能同步和使用校园服务一键登录。</Banner>}
      {!st.network.online && <Banner kind="offline" title="当前离线">校园服务、检测连接和检查更新需要联网；其余设置照常可用。</Banner>}
      <AccountCard />
      {mobile && (
        <ListGroup header="学习">
          <ExamsRow />
          <ListRow icon="academic" title="学业" chevron onClick={() => goTab('academic')} />
        </ListGroup>
      )}
      <CampusGroup />
      <ListGroup header="网络与连接" footer="在校外访问教务、OA 等校内系统需要 WebVPN；不确定时点「检测连接」。">
        <RouteSeg />
        <ListRow icon="globe" title="检测连接" subtitle={st.network.lastCheck ? '上次检测 ' + st.network.lastCheck.slice(5, 16).replace('T', ' ') : '检查统一认证、教务、OA 与 WebVPN 是否可达'} chevron onClick={() => push({ name: 'network' })} />
      </ListGroup>
      <ListGroup header="提醒与小组件">
        {hasCap('schedule-notifications') && (
          <ListRow id="more-reminder" icon="clock" title="上课提醒" value={reminderLabel(st.prefs.classReminderMinutes)} subtitle={reminderCoverage(st.prefs.classReminderMinutes, st.classReminderCoveredThrough)} chevron onClick={() => void pickReminder(document.getElementById('more-reminder'))} />
        )}
        {i.platform === 'android' && hasCap('notifications') && (
          <div class="more-row-switch">
            <label class="t-body" for="more-lock">锁屏显示下一节课<span class="note sub">在常驻通知里显示下一节课的时间和教室</span></label>
            <Switch id="more-lock" label="锁屏显示下一节课" checked={st.prefs.lockscreenNextClass} onChange={v => void setLockscreen(v)} />
          </div>
        )}
        {androidSettings
          ? <ListRow icon="sliders" title="小组件与后台设置" subtitle="添加桌面小组件；允许自启动与后台运行，提醒才能准时" chevron onClick={() => void openAndroidSettings()} />
          : guide && <ListRow icon="schedule" title={i.platform === 'macos' ? '菜单栏入口' : i.platform === 'windows' || i.platform === 'linux' ? '托盘与常驻入口' : '小组件'} subtitle={guide.title} chevron onClick={() => push({ name: 'widgets' })} />}
        {!hasCap('schedule-notifications') && !guide && !androidSettings && <div class="row-pad note">这个平台暂不支持上课提醒和小组件。</div>}
      </ListGroup>
      <ListGroup header="外观" footer="跟随系统时，会随系统的浅色/深色自动切换。字号在系统字号设置的基础上再放大或缩小，只影响 SuperJLU。">
        <div class="row row-pad">
          <Segmented label="外观" value={st.prefs.theme} onChange={v => void setPref('theme', v)}
            options={[{ value: 'system', label: '跟随系统', icon: 'monitor' }, { value: 'light', label: '浅色', icon: 'sun' }, { value: 'dark', label: '深色', icon: 'moon' }]} />
        </div>
        <div class="row row-pad">
          <Segmented label="字号" value={textSize.value} onChange={setTextSize} options={TEXT_SIZES.map(s => ({ value: s.id, label: s.label }))} />
        </div>
      </ListGroup>
      <ListGroup header="数据与备份" footer={<>
        <span class="sub">课表修改指手动添加、修改、隐藏的课程；导出的备份可以在别的设备上导入。</span>
        <span class="sub" id="more-migrate">从旧版迁移：在旧版导出课表修改后在此导入；成绩、课表等会在登录后重新同步，旧版的登录需要重新完成一次。</span>
        {hasCap('legacy-import') && <span class="sub">桌面版首次启动时会自动读取旧版数据目录里的课表修改与设置。</span>}
        {legacyNote(st) && <span class="sub" id="more-legacy">{legacyNote(st)}</span>}
      </>}>
        <ListRow icon="share" title="导出课表修改" subtitle={hasCap('file-save') ? '保存为 JSON 备份文件' : '复制 JSON 备份到剪贴板'} onClick={exportOverlay} />
        <ListRow icon="copy" title="复制备份文本" subtitle="在另一台设备上粘贴导入" onClick={copyOverlay} />
        <ListRow icon="download" title="导入课表修改" subtitle={hasCap('file-pick') && typeof ctx.host.file.pick === 'function' ? '选择备份文件或粘贴备份文本' : '粘贴备份文本'} chevron onClick={openImport} />
        <ListRow icon="schedule" title="导出到日历（iCal）" subtitle={st.prefs.classReminderMinutes ? `整个学期的课程，含提前 ${st.prefs.classReminderMinutes} 分钟提醒` : '整个学期的课程，可导入系统日历'} onClick={exportIcs} />
        {st.demo
          ? <ListRow icon="close" title="退出演示模式" onClick={() => void ctx.app.demo.exit().catch(fail)} />
          : !st.account && <ListRow icon="star" title="进入演示模式" subtitle="用内置示例数据看看各页面，不联网" onClick={() => void ctx.app.demo.enter().catch(fail)} />}
      </ListGroup>
      <UpdateGroup />
      <ListGroup header="关于">
        <ListRow icon="lock" title="隐私说明" chevron onClick={() => push({ name: 'privacy' })} />
        <ListRow icon="info" title="关于 SuperJLU" value={i.appVersion || undefined} chevron onClick={() => push({ name: 'about' })} />
      </ListGroup>
      <p class="note about-note">SuperJLU 不是吉林大学官方应用。</p>
    </div>
  );
}

// ---------- 子页：检测连接 ----------
function NetworkPage(_: PageProps) {
  const st = state.value;
  const [run, setRun] = useState<{ phase: 'idle' | 'running' | 'done' | 'error'; items: NetItem[]; err?: string }>({ phase: 'idle', items: [] });
  const live = useRef(true);
  async function check() {
    setRun(r => ({ phase: 'running', items: r.items }));
    try { const r = await ctx.app.network.check(); if (live.current) setRun({ phase: 'done', items: r.items }); }
    catch (e) { if (live.current) setRun({ phase: 'error', items: [], err: classify(e).text }); }
  }
  const verdict = run.phase === 'done' ? networkVerdict(run.items, st.prefs.route) : null;
  return (
    <div class="page more" ref={el => { live.current = !!el; }}>
      <PageHeader title="检测连接" subtitle="检查统一认证、教务系统、学校 OA 与 WebVPN 门户是否可达" />
      {st.demo ? (
        <EmptyState icon="wifi-off" title="演示模式不联网" actions={<Button onClick={() => void ctx.app.demo.exit().catch(fail)}>退出演示</Button>}>退出演示模式后可以检测与学校网站的连接。</EmptyState>
      ) : (
        <>
          <ListGroup header="连接方式"><RouteSeg /></ListGroup>
          <div class="net-actions">
            <Button variant="primary" icon="sync" loading={run.phase === 'running'} onClick={check}>{run.phase === 'idle' ? '开始检测' : '重新检测'}</Button>
            {!st.network.online && <span class="note">设备当前离线</span>}
          </div>
          {run.phase === 'error' && <Banner title="检测没有完成" action={{ label: '重试', run: () => void check() }}>{run.err}</Banner>}
          {verdict && (
            <Banner kind={verdict.tone === 'ok' ? 'info' : verdict.tone === 'warn' ? 'warn' : 'error'} title={verdict.title}
              {...(verdict.suggest ? { action: { label: verdict.suggest === 'webvpn' ? '切换到 WebVPN' : '改用直连', run: () => void ctx.app.network.setRoute(verdict.suggest!).then(() => toast('已切换连接方式', { kind: 'ok' }), fail) } } : {})}>
              {verdict.text}
            </Banner>
          )}
          {run.phase === 'running' && !run.items.length && (
            <ListGroup header="结果"><div aria-busy="true" class="stack row-pad">{[0, 1, 2, 3].map(k => <Skeleton key={k} h={18} />)}</div></ListGroup>
          )}
          {run.items.length > 0 && (
            <ListGroup header="结果" class="net-list">
              {run.items.map(x => (
                <ListRow key={x.name} title={x.name} subtitle={x.detail} value={x.ms != null ? x.ms + ' ms' : undefined}
                  trailing={<span class={x.ok ? 'pill-ok' : 'pill-bad'}>{x.ok ? '可达' : '不可达'}</span>} />
              ))}
            </ListGroup>
          )}
          {run.phase === 'done' && !run.items.length && <EmptyState icon="info" title="没有检测项" compact>当前版本没有可检测的站点。</EmptyState>}
        </>
      )}
    </div>
  );
}

// ---------- 子页：小组件 ----------
function WidgetsPage(_: PageProps) {
  const i = info.value;
  const g = widgetGuide(i.platform, i.capabilities);
  const [busy, setBusy] = useState(false);
  return (
    <div class="page more">
      <PageHeader title={g?.title ?? '小组件'} />
      {!g ? <EmptyState icon="info" title="这个平台没有小组件">可以把 SuperJLU 固定到桌面或任务栏，快速打开课表。</EmptyState> : (
        <>
          <Card><ol class="guide t-callout">{g.steps.map((s, k) => <li key={k}>{s}</li>)}</ol></Card>
          <div class="net-actions">
            <Button icon="sync" loading={busy} onClick={async () => { setBusy(true); try { await ctx.app.widgets.publish(); toast('已刷新小组件内容', { kind: 'ok' }); } catch (e) { fail(e); } finally { setBusy(false); } }}>刷新小组件内容</Button>
            <span class="note">课表变化后会自动刷新，一般不需要手动操作。</span>
          </div>
        </>
      )}
    </div>
  );
}

// ---------- 子页：关于 ----------
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
export const LICENSES: { name: string; use: string; copyright: string; url: string }[] = [
  { name: 'SuperJLU', use: '本应用（原项目）', copyright: 'Copyright (c) 2026 Runa-Asahi', url: ORIGINAL_REPO },
  { name: 'JLU-score-calculator', use: '成绩加权与导入规则', copyright: 'Copyright (c) 2026 Li Jiaye (Aohpup)', url: 'https://github.com/Aohpup/JLU-score-calculator' },
  { name: 'Preact', use: '界面框架', copyright: 'Copyright (c) 2015-present Jason Miller', url: 'https://github.com/preactjs/preact' },
  { name: '@preact/signals', use: '界面状态', copyright: 'Copyright (c) 2022-present Preact Team', url: 'https://github.com/preactjs/signals' },
];
function openLicense(l: (typeof LICENSES)[number]) {
  openSheet({ title: l.name, label: l.name + ' 许可证', content: () => (
    <div class="stack">
      <p class="t-callout">MIT License · {l.use}</p>
      <div class="license-text" tabIndex={0} aria-label="许可证全文">{'MIT License\n\n' + l.copyright + '\n\n' + MIT}</div>
      <Button variant="plain" icon="external" onClick={() => void openUrl(l.url)}>打开项目主页</Button>
    </div>
  ) });
}
function AboutPage(_: PageProps) {
  const i = info.value;
  return (
    <div class="page more about">
      <div class="about-hero">
        <BrandMark size={64} />
        <h1 class="t-title1">SuperJLU</h1>
        <p class="t-callout ink2">吉大人的一站式服务 · 非官方</p>
      </div>
      <Banner kind="info" title="非吉林大学官方应用">SuperJLU 由学生自发开发并开源，与吉林大学及其任何部门无隶属或合作关系。数据直接从学校网站获取，只保存在你的设备上。</Banner>
      <ListGroup header="版本">
        <ListRow title="版本" value={i.appVersion || '开发版'} />
        {i.build && <ListRow title="构建" value={i.build} />}
        <ListRow title="平台" value={i.platform} />
      </ListGroup>
      <ListGroup header="项目" footer="本应用基于原 SuperJLU 项目重写，原作者署名与 MIT 许可证保持不变。">
        <ListRow icon="user" title="原作者 Runa-Asahi" subtitle="SuperJLU 原项目" trailing={<Icon name="external" size="sm" />} onClick={() => void openUrl(ORIGINAL_REPO)} />
        <ListRow icon="link" title="SuperJLU Atlas" subtitle="当前版本的源码与发布页" trailing={<Icon name="external" size="sm" />} onClick={() => void openUrl(ATLAS_REPO)} />
        <ListRow icon="help" title="问题反馈" subtitle="在 GitHub Issues 提交" trailing={<Icon name="external" size="sm" />} onClick={() => void openUrl(ATLAS_REPO + '/issues')} />
      </ListGroup>
      <ListGroup header="特别鸣谢">
        <ListRow title="Aohpup" subtitle="成绩加权分析、模板与导入" trailing={<Icon name="external" size="sm" />} onClick={() => void openUrl('https://github.com/Aohpup')} />
        <ListRow title="Dramadan-wow" subtitle="微信小程序端" trailing={<Icon name="external" size="sm" />} onClick={() => void openUrl('https://github.com/Dramadan-wow')} />
      </ListGroup>
      <ListGroup header="开源许可">
        {LICENSES.map(l => <ListRow key={l.name} title={l.name} subtitle={l.use} value={<Badge>MIT</Badge>} chevron onClick={() => openLicense(l)} />)}
      </ListGroup>
    </div>
  );
}

// ---------- 子页：隐私说明（与 docs/privacy.md 一致；退出登录与卸载的说法按核心 logout 与各端 bridge 文档核实过） ----------
function PrivacyPage(_: PageProps) {
  return (
    <div class="page more privacy">
      <PageHeader title="隐私说明" subtitle="更新日期：2026-12-08" />
      <p>SuperJLU Atlas 是吉林大学学生自发开发的开源工具，<strong>不是吉林大学官方应用</strong>，与吉林大学及其任何部门无隶属或合作关系。</p>
      <h2>我们收集什么</h2>
      <p>本应用<strong>不收集、不上传任何个人数据</strong>，没有自建服务器、没有统计分析、没有广告、没有第三方 SDK。</p>
      <h2>数据如何流动</h2>
      <ul>
        <li>统一身份认证账号、密码（仅在勾选「记住密码」时）与登录会话只保存在你的设备上，使用系统安全存储加密（iOS/macOS 钥匙串、Android Keystore、Windows 凭据管理器、Linux Secret Service）。</li>
        <li>课表、成绩、考试、学业进度、通知等数据由本应用直接从吉林大学的服务器获取，加密缓存在你的设备上，供离线查看。</li>
        <li>应用只会连接：吉林大学及附属医院的官方网站、学校 WebVPN，以及 GitHub（仅桌面与 Android 版检查新版本时，匿名请求公开的发布信息）。</li>
        <li>你导出的日历文件或分享的内容，只会发送到你自己选择的目标。</li>
      </ul>
      <h2>你的控制</h2>
      <ul>
        <li>在「更多 → 账号」中可以随时退出登录，并可同时删除保存的密码；已同步的数据仍加密留在本机。</li>
        <li>手机上卸载应用会删除应用数据；电脑上卸载不会删除用户目录里的数据，需要时按 README「隐私与数据」列出的位置手动删除。</li>
        <li>演示模式使用内置示例数据，不访问任何网络。</li>
      </ul>
      <h2>联系</h2>
      <p>问题与反馈：<Button variant="plain" size="sm" iconEnd="external" onClick={() => void openUrl(ATLAS_REPO + '/issues')}>GitHub Issues</Button></p>
    </div>
  );
}

export default MorePage;
export const routes = { about: AboutPage, privacy: PrivacyPage, network: NetworkPage, widgets: WidgetsPage };
