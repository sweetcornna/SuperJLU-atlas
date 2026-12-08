import { fromEntries } from '../compat.ts';
import type { CaptchaChallenge, LoginStep, UserError } from '../api.ts';
import type { HostBridge, HostError } from '../host.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';
import type { Route, Response } from '../internal.ts';
import type { CookieJar } from '../net/cookies.ts';
import { encodeBase64 } from '../net/response.ts';
import { within } from '../net/deadline.ts';
import { CAS_BASE, CAS_ORIGIN, CAS_SERVICE, IEDU_ORIGIN, HTML_ACCEPT, PORTAL, casLoginUrl, emapIndex } from '../net/sites.ts';
import type { Transport } from '../net/transport.ts';
import { isVpnHost, VPN_SERVICE } from '../vpn/route.ts';
import { confirmVpn } from '../vpn/session.ts';
import { normalizeUsername } from './credentials.ts';
import type { LoginPage } from './html.ts';
import type { Credential, Credentials } from './credentials.ts';
import type { Sessions } from './sessions.ts';

interface Pending { lt: string; execution: string; eventId: string; }
interface Attempt {
  jar: CookieJar;
  username: string;
  password: string;
  remember: boolean;
  epoch: number;
  credentialRevision?: string;
  pending?: Pending;
  imageCode?: string;
  manualCaptcha?: boolean;
  challenge?: Promise<CaptchaChallenge>;
  busy?: { step: LoginStep['step']; result: Promise<LoginStep> };
}

interface FlowOptions {
  transport: Pick<Transport, 'request'>;
  sessions: Sessions;
  credentials: Credentials;
  image: HostBridge['image'];
  route: Route;
  now: () => number;
  onStep?: (step: LoginStep) => void;
  credentialRevision(username: string): string | undefined;
  accept(jar: CookieJar, username: string, ready: boolean, valid: () => boolean, revision?: string, remember?: Credential): Promise<boolean>;
  retainCas(jar: CookieJar, username: string, revision?: string, remember?: Credential): void;
}

const IDLE: LoginStep = { step: 'idle' };
const HEADER_IMAGE = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';
const LOGIN_HEADERS = { Accept: HTML_ACCEPT, 'Upgrade-Insecure-Requests': '1' };
const OTP_WRONG = '微信验证码不正确或已过期';

function rejected(code: UserError['code'], message: string): LoginStep {
  return { step: 'error', error: { code, message } };
}

function isHostError(error: unknown): error is HostError {
  return error !== null && typeof error === 'object' && !(error instanceof Error) &&
    'code' in error && typeof error.code === 'string' && 'message' in error && typeof error.message === 'string';
}

function errorStep(error: unknown): LoginStep {
  if (error instanceof SessionExpiredError) return rejected('session-expired', error.message);
  if (error instanceof ParseError) return rejected('parse', error.message);
  if (error instanceof NetworkError) {
    const code = error.kind === 'need-vpn' ? 'need-vpn' :
      error.kind !== 'http' ? 'offline' : error.status === 429 ? 'rate-limited' :
      (error.status ?? 0) >= 500 ? 'school-down' : 'internal';
    return rejected(code, error.message);
  }
  return rejected('internal', isHostError(error) && error.code === 'io' ? '登录数据保存失败，请检查存储空间后重试' : '登录未完成，请重试');
}

function landed(response: Response, route: Route): boolean {
  const final = new URL(response.url);
  return response.status === 200 && (route === 'direct'
    ? final.origin === IEDU_ORIGIN
    : isVpnHost(final.hostname));
}

function nextPending(page: LoginPage, previous: Pending): Pending {
  return {
    lt: page.fields.get('lt') || previous.lt,
    execution: page.fields.get('execution') || previous.execution,
    eventId: page.fields.get('_eventid') || previous.eventId,
  };
}

export async function prepareJwxt(transport: Pick<Transport, 'request'>, jar: CookieJar, route: Route): Promise<boolean> {
  const apps = route === 'direct' ? ['wdkb', 'cjcx'] : ['wdkb'];
  const results = await Promise.all(apps.map(async app => {
    try {
      const entry = emapIndex(app);
      const reply = await transport.request(jar, route, 'GET', entry, {
        headers: { ...LOGIN_HEADERS, Referer: PORTAL }, site: 'jwxt',
      });
      return landed(reply, 'direct');
    } catch (error) {
      if (error instanceof NetworkError || error instanceof SessionExpiredError) return false;
      throw error;
    }
  }));
  return results[0]!;
}

export class LoginFlow {
  #options: FlowOptions;
  #attempt?: Attempt;
  #service: string;

  constructor(options: FlowOptions) {
    this.#options = options;
    this.#service = options.route === 'direct' ? CAS_SERVICE : VPN_SERVICE;
  }

  #publish(step: LoginStep): LoginStep {
    this.#options.onStep?.(step);
    return step;
  }

  cancel(username?: string): void {
    if (username !== undefined && this.#attempt?.username !== username) return;
    this.#attempt = undefined;
    this.#publish(IDLE);
  }

  #run(attempt: Attempt, step: LoginStep, operation: () => Promise<LoginStep>, clearOnError = false): Promise<LoginStep> {
    const pending = Promise.resolve().then(async () => {
      try {
        if (this.#attempt !== attempt) return IDLE;
        this.#publish(step);
        const result = await operation();
        if (this.#attempt !== attempt) return result.step === 'success' ? result : IDLE;
        if (result.step === 'success' || result.step === 'idle' || (result.step === 'error' && (clearOnError || !attempt.pending))) this.#attempt = undefined;
        return this.#publish(result);
      } catch (error) {
        if (this.#attempt !== attempt) return IDLE;
        if (clearOnError || !attempt.pending) this.#attempt = undefined;
        return this.#publish(errorStep(error));
      } finally {
        attempt.busy = undefined;
      }
    });
    attempt.busy = { step: step.step, result: pending };
    return pending;
  }

  start(username: string, password: string, remember: boolean): Promise<LoginStep> {
    username = normalizeUsername(username);
    password = password.trim();
    if (!password) {
      const saved = this.#options.credentials.get(username);
      if (saved) ({ username, password } = saved);
    }
    if (this.#attempt?.busy && this.#attempt.username === username) {
      return Promise.resolve(rejected('internal', '上一步登录仍在进行'));
    }
    if (!username || !password) {
      this.#attempt = undefined;
      return Promise.resolve(this.#publish(rejected('wrong-password', '请填写统一身份认证账号（邮箱前缀）和密码')));
    }
    const attempt: Attempt = { jar: this.#options.sessions.newJar(), username, password, remember, epoch: this.#options.sessions.epoch,
      credentialRevision: this.#options.credentialRevision(username) };
    this.#attempt = attempt;
    return this.#run(attempt, { step: 'submitting' }, () => this.#start(attempt), true);
  }

  async #start(attempt: Attempt): Promise<LoginStep> {
    const { transport, route } = this.#options;
    const { jar, username, password } = attempt;
    const loginUrl = casLoginUrl(this.#service);
    const initial = await transport.request(jar, 'direct', 'GET', loginUrl, { raw: true, headers: LOGIN_HEADERS });
    if (this.#attempt !== attempt) return IDLE;
    if (initial.status !== 200) throw new NetworkError('http', `CAS 登录页 HTTP ${initial.status}`, initial.status);
    const { classifyLoginHtml, friendlyCasError, loginFormAction, readLoginPage, schoolFault } = await import('./html.ts');
    const page = readLoginPage(initial.text());
    const lt = page.fields.get('lt');
    if (!lt) {
      const message = friendlyCasError(page.message, route === 'webvpn');
      if (schoolFault(page.message)) return rejected('school-down', message);
      throw new ParseError('cas', '登录页未找到 lt，页面结构可能已变更');
    }

    const { strEnc } = await import('../crypto/des.ts');
    if (this.#attempt !== attempt) return IDLE;
    const form = {
      rsa: strEnc(username + password + lt), ul: username.length, pl: password.length,
      sl: 0, lt, execution: page.fields.get('execution') || 'e1s1', _eventId: 'submit',
      ...fromEntries(page.remember),
    };
    if (!attempt.remember) attempt.password = '';
    const reply = await transport.request(jar, 'direct', 'POST', loginFormAction(page, loginUrl), {
      form, raw: true, idempotent: false, casRedirect: true,
      headers: {
        ...LOGIN_HEADERS, Origin: CAS_ORIGIN, Referer: loginUrl, 'Cache-Control': 'max-age=0',
        'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-User': '?1',
      },
    });

    const text = reply.text();
    const result = readLoginPage(text);
    const step = classifyLoginHtml(text, result);
    const message = friendlyCasError(result.message, route === 'webvpn');
    if (schoolFault(result.message)) return rejected('school-down', message);
    if (step === 'need-second-factor') {
      attempt.pending = nextPending(result, { lt, execution: 'e1s2', eventId: 'submit' });
      return { step };
    }
    if (step === 'success' && landed(reply, route)) return this.#finish(attempt, reply);
    if (reply.status >= 500) return rejected('school-down', message || `CAS 登录 HTTP ${reply.status}`);
    if (step === 'wrong-password' || new URL(reply.url).origin === CAS_ORIGIN) {
      return rejected('wrong-password', message || '用户名或密码错误（账号用邮箱前缀，不是学号）');
    }
    return rejected('internal', message || '登录未完成（failed）');
  }

  async #loadCaptcha(attempt: Attempt, deadline: number) {
    const reply = await this.#options.transport.request(attempt.jar, 'direct', 'GET', CAS_BASE + '/code?' + this.#options.now(), {
      raw: true, idempotent: false, timeoutMs: deadline - performance.now(),
      headers: { Accept: HEADER_IMAGE, Referer: casLoginUrl(this.#service), 'Accept-Language': 'zh-CN,zh;q=0.9' },
    });
    return reply.status === 200 ? reply.bytes() : null;
  }

  captcha(terminal = false): Promise<CaptchaChallenge> {
    const attempt = this.#attempt;
    if (!attempt?.pending || attempt.busy || attempt.challenge) {
      return Promise.reject(new ParseError('captcha', '请先完成账号密码验证'));
    }
    attempt.manualCaptcha = false;
    const deadline = performance.now() + 30_000;
    return attempt.challenge = (async () => {
      const { captchaDimensions, terminalCaptcha } = await import('../captcha/image.ts');
      const bytes = await this.#loadCaptcha(attempt, deadline);
      if (!bytes || !captchaDimensions(bytes)) throw new ParseError('captcha', '统一认证没有返回有效的图形验证码');
      const data = encodeBase64(bytes);
      const art = terminal ? await within(terminalCaptcha(this.#options.image, data), deadline - performance.now()) : undefined;
      if (this.#attempt !== attempt) throw new SessionExpiredError('cas', '该登录流程已结束');
      attempt.manualCaptcha = true;
      return { mime: bytes[0] === 137 ? 'image/png' : 'image/jpeg', data, terminal: art } as const;
    })().finally(() => { attempt.challenge = undefined; });
  }

  sendCode(captcha?: string): Promise<LoginStep> {
    const attempt = this.#attempt;
    if (attempt?.busy?.step === 'sending-code') return attempt.busy.result;
    if (attempt?.busy || attempt?.challenge) return Promise.resolve(rejected('internal', '上一步登录仍在进行'));
    if (!attempt?.pending) {
      return Promise.resolve(this.#publish(rejected('session-expired', '登录流程已失效，请重新输入账号密码')));
    }
    if (captcha !== undefined && (!attempt.manualCaptcha || !/^\d{4}$/.test(captcha))) {
      return Promise.resolve(this.#publish({ step: 'need-second-factor', retry: true, error: '请输入本次图片中的四位数字' }));
    }
    attempt.manualCaptcha = false;
    return this.#run(attempt, { step: 'sending-code' }, () => this.#sendCode(attempt, captcha));
  }

  async #sendCode(attempt: Attempt, captcha?: string): Promise<LoginStep> {
    const { transport, image, now } = this.#options;
    const { jar } = attempt;
    const referer = casLoginUrl(this.#service);
    const deadline = performance.now() + 30_000;
    for (let tries = 0; tries < (captcha ? 1 : 6) && performance.now() < deadline && this.#attempt === attempt; tries++) {
      let code: string | null = captcha ?? null;
      try {
        if (!code) {
          const { solveImage } = await import('../captcha/image.ts');
          const bytes = await this.#loadCaptcha(attempt, deadline);
          if (bytes && performance.now() < deadline && this.#attempt === attempt) {
            code = await within(solveImage(image, bytes), deadline - performance.now());
          }
        }
      } catch (error) {
        // A failed image fetch/decode may be followed by a new image.
        if (!(error instanceof NetworkError) && !isHostError(error)) throw error;
      }
      if (!code || performance.now() >= deadline || this.#attempt !== attempt) continue;
      const time = now();
      const url = CAS_BASE + '/recheckcode?code=' + encodeURIComponent(code) + '&t=' + time;
      jar.set(`recheck_djsendtime=${time + 120_000}; Path=/`, url);
      jar.remove(cookie => cookie.domain === 'cas.jlu.edu.cn' && cookie.name === 'recheck_mobile_error_info');
      const reply = await transport.request(jar, 'direct', 'GET', url, {
        raw: true, idempotent: false, timeoutMs: deadline - performance.now(),
        headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: referer, Accept: '*/*' },
      });
      const info = reply.status === 200 ? jar.get('recheck_mobile_error_info', url) : null;
      switch (info) {
        case 'success':
          attempt.imageCode = code;
          return { step: 'code-sent' };
        case 'img_code_error':
          continue;
        case 'get_times_more':
          return rejected('rate-limited', '发送太频繁，请稍后再试');
        case 'get_session_error':
          attempt.pending = undefined;
          return rejected('session-expired', '二次认证会话已失效，请重新输入账号密码');
        default:
          attempt.pending = undefined;
          return rejected('internal', '发送微信验证码失败（failed）');
      }
    }
    return { step: 'need-second-factor', retry: true, error: captcha ? '图形验证码不正确，请查看新图片' : '暂时没能自动通过校验，请点「重新发送」再试一次或手动输入' };
  }

  verify(code: string): Promise<LoginStep> {
    const attempt = this.#attempt;
    if (attempt?.busy || attempt?.challenge) return Promise.resolve(rejected('internal', '上一步登录仍在进行'));
    code = code.trim();
    if (!code) return Promise.resolve(this.#publish(rejected('need-second-factor', '请输入微信验证码')));
    if (!attempt?.pending) {
      return Promise.resolve(this.#publish(rejected('session-expired', '登录流程已失效，请重新输入账号密码')));
    }
    if (!attempt.imageCode) {
      return Promise.resolve(this.#publish(rejected('need-second-factor', '请先发送微信验证码')));
    }
    return this.#run(attempt, { step: 'verifying' }, () => this.#verify(attempt, code));
  }

  async #verify(attempt: Attempt, code: string): Promise<LoginStep> {
    const { transport, route, sessions } = this.#options;
    const { jar, pending, imageCode } = attempt;
    const loginUrl = casLoginUrl(this.#service);
    const epoch = attempt.epoch;
    let issued = false;
    let reply: Response;
    try {
      reply = await transport.request(jar, 'direct', 'POST', loginUrl, {
        raw: true, idempotent: false, casRedirect: true,
        headers: { Referer: loginUrl, Origin: CAS_ORIGIN },
        form: {
          rsa: '', ul: '', pl: '', sl: '', lt: pending!.lt, execution: pending!.execution,
          _eventId: pending!.eventId, code: imageCode!, WxCode: code, not_exit_number: '', service_id: '',
        },
        onRedirect: target => {
          if (route === 'direct' && target.origin === IEDU_ORIGIN &&
              target.searchParams.get('ticket')?.startsWith('ST-')) issued = true;
        },
      });
    } catch (error) {
      if (!issued || !(error instanceof NetworkError)) throw error;
      attempt.pending = undefined;
      const available = sessions.hasCas(jar);
      if (available && this.#attempt === attempt && epoch === sessions.epoch) {
        this.#options.retainCas(jar, attempt.username, attempt.credentialRevision,
          attempt.remember ? { username: attempt.username, password: attempt.password } : undefined);
      }
      const hint = available ? '可通过应用内 WebVPN 继续，无需重发验证码。' : '';
      throw new NetworkError(available ? 'need-vpn' : error.kind,
        '二次认证已返回跳转，但后续连接失败；尚未完成登录。' + error.message + hint, error.status);
    }
    const text = reply.text();
    const { classifyLoginHtml, friendlyCasError, readLoginPage } = await import('./html.ts');
    const page = readLoginPage(text);
    const step = classifyLoginHtml(text, page);
    if (step === 'success' && !text.includes('验证码错误') && landed(reply, route)) return this.#finish(attempt, reply);
    if (reply.status >= 500) throw new NetworkError('http', friendlyCasError(page.message, route === 'webvpn') ||
      `CAS 登录 HTTP ${reply.status}`, reply.status);
    attempt.pending = nextPending(page, pending!);
    return { step: 'code-sent', error: OTP_WRONG };
  }

  async #finish(attempt: Attempt, reply: Response): Promise<LoginStep> {
    if (this.#attempt !== attempt) return IDLE;
    const { transport, sessions, route, accept } = this.#options;
    const epoch = attempt.epoch;
    if (route === 'webvpn') await confirmVpn(transport, attempt.jar, reply);
    const ready = await prepareJwxt(transport, attempt.jar, route);
    if (this.#attempt !== attempt) return IDLE;
    const committed = await accept(attempt.jar, attempt.username, route === 'direct' || ready,
      () => this.#attempt === attempt && epoch === sessions.epoch,
      attempt.credentialRevision,
      attempt.remember ? { username: attempt.username, password: attempt.password } : undefined);
    return committed ? { step: 'success', username: attempt.username } : IDLE;
  }
}
