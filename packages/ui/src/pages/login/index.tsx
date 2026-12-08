// 登录：统一身份认证（直连教务 / 校外 WebVPN）+ 图形验证码自动识别 + 微信二次认证。
// 以浮层呈现（移动端底部 sheet，桌面居中对话框）；从课表空状态、更多页账号卡、各页"登录已过期"横幅进入。
// 界面完全由核心的 state.login / state.vpnLogin 驱动（核心每一步都会写回 state），按钮只发动作。
// 任何方式关闭（取消、遮罩、Esc、Android 返回、下拉）都会调用对应流程的 cancel()（ui-B18：取消立即生效，不等进行中的请求）。
import { useEffect, useRef, useState } from 'preact/hooks';
import type { LoginStep } from '../../types.ts';
import { ctx, state, loginDone } from '../../app/context.ts';
import { goTab, push } from '../../app/nav.ts';
import { toast } from '../../app/toast.ts';
import { SYNC_TOAST, syncToast } from '../../app/syncResult.ts';
import { Banner, Button, IconButton, Icon, Progress, Segmented, Switch, TextField, openSheet, confirmDialog } from '../../components/index.ts';
import { adoptCss } from './css.ts';
import { classify, TITLES } from './errors.ts';
import { loginView, looksLikeStudentId, normalizeCaptcha, normalizeCode, normalizeUsername, resendLeft, type LoginRoute, type Phase } from './logic.ts';
import sharedCss from './shared.css' with { type: 'text' };
import css from './login.css' with { type: 'text' };

adoptCss('pages-b', sharedCss as string);
adoptCss('login', css as string);

export interface LoginOptions { route?: LoginRoute; username?: string; reason?: 'expired' | null }

let current: { close(v?: 'success'): void; result: Promise<'success' | undefined> } | null = null;

const flowOf = (r: LoginRoute) => (r === 'direct' ? ctx.app.auth : ctx.app.vpn);
const stepOf = (r: LoginRoute): LoginStep => (r === 'direct' ? state.value.login : state.value.vpnLogin);
const settled = (s: LoginStep) => s.step === 'idle' || s.step === 'success';
/** 契约 v1.1：cancel() 可能返回 Promise（等待取消落盘）；界面不等待它，但不能留下未处理的拒绝。 */
const cancelFlow = (r: LoginRoute) => { try { void Promise.resolve(flowOf(r).cancel()).catch(() => {}); } catch { /* 取消失败不影响关闭 */ } };

/** 打开登录；已经打开时返回同一个结果。resolve 'success' 或 undefined（取消）。 */
export function openLogin(o: LoginOptions = {}): Promise<'success' | undefined> {
  if (current) return current.result;
  const used = new Set<LoginRoute>();
  const h = openSheet<'success'>({ title: '登录', label: '登录统一身份认证', content: close => <LoginForm opts={o} close={close} onRoute={r => used.add(r)} /> });
  current = h;
  void h.result.then(v => {
    current = null;
    if (v === 'success') return;
    for (const r of used) if (!settled(stepOf(r))) cancelFlow(r);
  });
  return h.result;
}

const CAS_SITE = 'https://cas.jlu.edu.cn/tpass/login';

function LoginForm({ opts, close, onRoute }: { opts: LoginOptions; close(v?: 'success'): void; onRoute(r: LoginRoute): void }) {
  const st = state.value;
  const [route, setRoute] = useState<LoginRoute>(opts.route ?? st.prefs.route);
  const [username, setUsername] = useState(opts.username ?? st.account?.username ?? st.savedAccounts[0] ?? '');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [remember, setRemember] = useState(true);
  const [code, setCode] = useState('');
  const [fieldErr, setFieldErr] = useState<{ user?: string; pw?: string; code?: string; captcha?: string }>({});
  // 手动图形验证码（核心 v1.2 auth/vpn.captcha?）：自动识别多次失败后，用户看图填 4 位数字再发微信验证码
  const [cap, setCap] = useState<{ src: string | null } | null>(null);
  const [capCode, setCapCode] = useState('');
  // mine：本次浮层发起过流程才渲染核心的步骤（打开时残留的 error/success 不显示）
  const [mine, setMine] = useState(false);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [, tick] = useState(0);
  const phase = useRef<Phase>('form');
  const autoSentFor = useRef<number>(-1);
  const attempt = useRef(0);
  const pwRef = useRef<HTMLDivElement>(null);

  const step = mine ? stepOf(route) : ({ step: 'idle' } as LoginStep);
  const view = loginView(step, phase.current);
  const retrying = step.step === 'need-second-factor' && !!step.retry;
  const manualOk = typeof flowOf(route).captcha === 'function';
  const capOn = !!cap && view.phase === 'code' && (retrying || step.step === 'sending-code');
  if (capOn && step.step === 'sending-code') view.progress = '正在核对图形验证码并发送微信验证码…';
  if (capOn) view.primary = { label: '提交并发送微信验证码', act: 'send' };
  phase.current = view.phase;
  const saved = st.savedAccounts.includes(normalizeUsername(username));
  const left = resendLeft(sentAt, Date.now());

  // 第一次进入二次认证：自动发送（与 v1 一致）；retry 时不自动，避免反复触发学校限流
  useEffect(() => {
    if (view.autoSend && autoSentFor.current !== attempt.current) { autoSentFor.current = attempt.current; void send(); }
  }, [view.autoSend]);
  useEffect(() => {
    // 图形码只对取图后的下一次 sendCode 有效：发码成功、出错（如限流）或回到表单后旧图作废
    if (step.step === 'code-sent' || step.step === 'error' || view.phase === 'form') { setCap(null); setCapCode(''); }
    if (step.step === 'success' && mine) finish();
    if (step.step === 'error' && step.error.code === 'wrong-password') pwRef.current?.querySelector('input')?.select();
  }, [step]);
  // 倒计时：只在需要时挂一个 1 秒定时器（不常驻 setInterval，对照 ui-P6）
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => tick(n => n + 1), 1000);
    return () => clearTimeout(t);
  }, [left, sentAt]);

  function finish() {
    close('success');
    loginDone.value++;
    toast(route === 'webvpn' ? '已通过 WebVPN 登录，正在同步…' : '登录成功，正在同步…', { kind: 'ok', key: SYNC_TOAST });
    ctx.app.sync.all().then(r => syncToast(r, true), e => toast('登录成功，但同步未完成：' + classify(e).text, { kind: 'error', key: SYNC_TOAST }));
  }

  function start(r: LoginRoute = route) {
    const u = normalizeUsername(username);
    const errs: typeof fieldErr = {};
    if (!u) errs.user = '请填写账号（邮箱前缀）';
    if (!password && !st.savedAccounts.includes(u)) errs.pw = '请填写密码';
    setFieldErr(errs);
    if (errs.user || errs.pw) return;
    attempt.current++;
    setMine(true); setSentAt(null); setCode(''); setCap(null); setCapCode(''); phase.current = 'form';
    onRoute(r);
    const other: LoginRoute = r === 'direct' ? 'webvpn' : 'direct';
    if (!settled(stepOf(other))) cancelFlow(other);
    void flowOf(r).start(u, password, remember).catch(e => toast(classify(e).text, { kind: 'error' }));
  }
  async function send() {
    setFieldErr({}); setCap(null); setCapCode('');
    const a = attempt.current;
    const s = await flowOf(route).sendCode().catch(e => { toast(classify(e).text, { kind: 'error' }); return null; });
    // 以 sendCode 的返回值开始 60 秒倒计时（不依赖渲染时是否看到过 sending-code 这一步：延迟为 0 时中间态可能被合并掉）
    if (s?.step === 'code-sent' && a === attempt.current) setSentAt(Date.now());
  }
  /** 取一张新的图形验证码（核心：取图后下一次 sendCode 才接受手填数字；答错后旧图作废，要看新图）。 */
  async function loadCaptcha() {
    const f = flowOf(route), a = attempt.current;
    if (!f.captcha) return;
    setCap({ src: null }); setCapCode(''); setFieldErr({});
    try {
      const c = await f.captcha();
      if (a === attempt.current) setCap({ src: `data:${c.mime};base64,${c.data}` });
    } catch (e) {
      if (a !== attempt.current) return;
      setCap(null);
      toast(classify(e).text, { kind: 'error' });
    }
  }
  async function sendCaptcha() {
    const c = normalizeCaptcha(capCode);
    if (c.length !== 4) { setFieldErr({ captcha: '请输入图片里的 4 位数字' }); return; }
    if (!cap?.src) return;
    setFieldErr({});
    const a = attempt.current;
    const s = await flowOf(route).sendCode(c).catch(e => { toast(classify(e).text, { kind: 'error' }); return null; });
    if (a !== attempt.current) return;
    if (s?.step === 'code-sent') { setCap(null); setCapCode(''); setSentAt(Date.now()); }
    else if (s?.step === 'need-second-factor') void loadCaptcha();
  }
  function verify() {
    const c = normalizeCode(code);
    if (c.length !== 6) { setFieldErr({ code: '请输入 6 位数字验证码' }); return; }
    setFieldErr({});
    void flowOf(route).verify(c).catch(e => toast(classify(e).text, { kind: 'error' }));
  }
  function switchRoute(r: LoginRoute) {
    if (r === route) return;
    if (mine && !settled(stepOf(route))) cancelFlow(route);
    setRoute(r); setMine(false); setCap(null); phase.current = 'form';
  }
  function useVpn() { setRoute('webvpn'); start('webvpn'); }
  function restart() { if (!settled(stepOf(route))) cancelFlow(route); setMine(false); setCap(null); phase.current = 'form'; }
  async function forget(u: string) {
    if (!(await confirmDialog({ title: '删除已保存的账号？', message: `删除 ${u} 及其保存的密码。之后登录需要重新输入密码。`, confirm: '删除', danger: true }))) return;
    try { await ctx.app.auth.forgetAccount(u); if (normalizeUsername(username) === u) setUsername(''); toast('已删除账号 ' + u); } catch (e) { toast(classify(e).text, { kind: 'error' }); }
  }

  // 已切到手动图形码时，「没能自动通过…请点重新发送」这条提示已过时，不再显示（填错图形码的提示照常显示）
  const err = capOn && view.error && /自动/.test(view.error.text) ? null : view.error;
  const hintAction = !err ? undefined
    : err.hint === 'vpn' && route === 'direct' ? { label: '改用校外 WebVPN 登录', run: useVpn }
    : err.hint === 'network' ? { label: '检测连接', run: () => { close(); goTab('more'); push({ name: 'network' }, 'more'); } }
    : err.hint === 'locked' ? { label: '打开统一身份认证', run: () => { ctx.host.open.url(CAS_SITE).catch(() => {}); } }
    : err.hint === 'restart' ? { label: '重新开始', run: restart }
    : undefined;
  const busy = view.busy;
  const onSubmit = (e: Event) => { e.preventDefault(); if (busy) return; if (view.primary.act === 'start') start(); else if (capOn) void sendCaptcha(); else if (view.primary.act === 'send') void send(); else verify(); };

  return (
    <form class="login" onSubmit={onSubmit} noValidate aria-busy={busy ? 'true' : undefined}>
      {opts.reason === 'expired' && !mine && <Banner kind="warn" title="登录已过期">请重新登录；保存过密码的账号可以直接点「登录」。</Banner>}
      {st.demo && !mine && <Banner kind="info">登录后会退出演示模式。</Banner>}
      <div class="login-form">
        <Segmented label="连接方式" value={route} onChange={switchRoute}
          options={[{ value: 'direct', label: '校园网直连' }, { value: 'webvpn', label: '校外 WebVPN' }]} />
        <p class="note login-mode-hint">{route === 'direct' ? '连着校园网时选这个。' : '在家、用流量或热点时选这个：教务、通知都经学校 WebVPN 访问。'}</p>
      </div>

      {view.phase === 'form' && (
        <div class="login-form">
          {st.savedAccounts.length > 0 && (
            <div class="login-accounts">
              <span class="field-label t-footnote">已保存的账号</span>
              <div class="chips" role="group" aria-label="已保存的账号">
                {st.savedAccounts.map(u => (
                  <span class={'chip' + (normalizeUsername(username) === u ? ' on' : '')}>
                    <button type="button" class="chip-main" aria-pressed={normalizeUsername(username) === u ? 'true' : 'false'} onClick={() => { setUsername(u); setPassword(''); setFieldErr({}); }}>{u}</button>
                    <button type="button" class="chip-x" aria-label={'删除已保存的账号 ' + u} title="删除账号及其保存的密码" onClick={() => forget(u)}><Icon name="close" size="sm" /></button>
                  </span>
                ))}
              </div>
            </div>
          )}
          <TextField label="账号" id="login-user" value={username} onInput={v => { setUsername(v); setFieldErr({}); }} autoComplete="username" placeholder="邮箱前缀" disabled={busy}
            error={fieldErr.user} hint={looksLikeStudentId(username) ? '这看起来像学号。统一身份认证的账号是邮箱前缀（不是学号）。' : '账号是邮箱前缀（不是学号）。'} />
          <div class="login-pw" ref={pwRef}>
            <TextField label="密码" id="login-pw" type={showPw ? 'text' : 'password'} value={password} onInput={v => { setPassword(v); setFieldErr({}); }} autoComplete="current-password" disabled={busy}
              placeholder={saved ? '已保存，可留空直接登录' : ''} error={fieldErr.pw} />
            <IconButton icon="eye-off" label="显示密码" pressed={showPw} size="sm" onClick={() => setShowPw(!showPw)} />
          </div>
          <div class="login-remember">
            <label class="grow t-callout" for="login-remember">记住密码<span class="note" style={{ display: 'block' }}>会话失效时自动重登；密码加密保存在本机。</span></label>
            <Switch id="login-remember" label="记住密码" checked={remember} onChange={setRemember} disabled={busy} />
          </div>
        </div>
      )}

      {view.phase === 'code' && (
        <div class="login-form">
          <div class="login-passed" role="status"><Icon name="check" size="sm" />账号密码已通过{route === 'webvpn' ? '（WebVPN）' : ''}</div>
          {capOn && (
            <div class="login-captcha">
              <div class="login-captcha-img">
                {cap?.src ? <img src={cap.src} alt="图形验证码图片（4 位数字）" /> : <span class="skeleton" aria-label="正在获取图形验证码" role="img" />}
                <Button variant="plain" size="sm" icon="sync" disabled={busy || !cap?.src} onClick={() => void loadCaptcha()}>换一张</Button>
              </div>
              <TextField label="图形验证码" id="login-captcha" value={capCode} onInput={v => { setCapCode(normalizeCaptcha(v)); setFieldErr({}); }} inputMode="numeric" autoComplete="off" maxLength={4}
                placeholder="4 位数字" autoFocus disabled={busy || !cap?.src} error={fieldErr.captcha} hint="看不清可以换一张。提交后会给你的微信发验证码。" />
            </div>
          )}
          {capOn ? null : step.step !== 'need-second-factor' || !busy ? (
            <div class="login-code">
              <TextField label="微信验证码" id="login-code" value={code} onInput={v => { setCode(normalizeCode(v)); setFieldErr({}); }} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                placeholder="6 位数字" autoFocus disabled={busy || step.step === 'need-second-factor'} error={fieldErr.code}
                hint="到「智慧吉大」查看「统一身份认证」消息。" />
            </div>
          ) : null}
          {retrying && !capOn && manualOk && (
            <div class="login-resend t-footnote">
              <span class="ink3">自动识别一直不通过时，可以自己看图输入。</span>
              <Button variant="plain" size="sm" disabled={busy} onClick={() => void loadCaptcha()}>手动输入图形验证码</Button>
            </div>
          )}
          {(step.step === 'code-sent' || (step.step === 'error' && view.phase === 'code')) && (
            <div class="login-resend t-footnote">
              <span class="ink3">{left > 0 ? '没收到？倒计时结束后可以重新发送。' : '没收到或已过期时，可以重新发送。'}</span>
              <Button variant="plain" size="sm" disabled={left > 0 || busy} onClick={() => void send()}>{left > 0 ? `重新发送（${left}s）` : '重新发送'}</Button>
            </div>
          )}
        </div>
      )}

      {busy && view.progress && (
        <div class="login-progress" role="status" aria-live="polite"><Progress value={null} label={view.progress} /><span>{view.progress}</span></div>
      )}
      {err && (
        <Banner kind={err.hint === 'later' ? 'warn' : 'error'} title={err.kind === 'need-second-factor' ? undefined : TITLES[err.kind]} action={hintAction}>
          {err.text}{err.hint === 'locked' ? ' 多次输错密码会被统一身份认证暂时锁定，可以稍后再试，或在统一身份认证网站找回密码。' : ''}
        </Banner>
      )}

      <div class="login-actions">
        <Button variant="secondary" onClick={() => close()}>取消</Button>
        <Button variant="primary" type="submit" loading={busy}>{view.primary.label}</Button>
      </div>
      <div class="login-foot">
        <p class="note">登录状态加密保存在本机，下次打开不用重登。目前只支持本科生教务。</p>
      </div>
    </form>
  );
}
