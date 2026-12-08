import type { LoginStep, SessionState, SuperJLU } from '../api.ts';
import { CliError, value } from './args.ts';
import type { Options } from './args.ts';

export type CliIo = Parameters<SuperJLU['cli']['run']>[1];
export const loginOptions = { user: 'value', 'save-credentials': 'flag', vpn: 'flag', 'no-auto-captcha': 'flag', 'show-captcha': 'flag' } as const;
export const needsLogin = (state: SessionState) => state === 'none' || state === 'expired';

async function ask(io: CliIo, question: string, secret = false) {
  if (!io.prompt) throw new CliError('交互输入不可用，请在终端运行 superjlu login。', 3);
  try {
    return await io.prompt(question, secret);
  } catch {
    throw new CliError('交互输入已结束。', 130);
  }
}

export async function login(app: SuperJLU, options: Options, io: CliIo) {
  const state = app.state.get();
  const saved = state.account?.username ?? state.savedAccounts[0];
  const username = value(options, 'user', '').trim() ||
    (await ask(io, saved ? `邮箱前缀 [${saved}]：` : '邮箱前缀（非学号）：')).trim() || saved;
  if (!username) throw new CliError('请输入邮箱前缀。');
  const remembered = state.savedAccounts.includes(username);
  const password = await ask(io, remembered ? '密码（回车使用已保存的密码）：' : '密码：', true);
  if (!password && !remembered) throw new CliError('请输入密码。');

  const webvpn = Boolean(options.vpn) || state.prefs.route === 'webvpn';
  const flow = webvpn ? app.vpn : app.auth;
  let step: LoginStep | undefined;
  try {
    step = await flow.start(username, password, Boolean(options['save-credentials']) || remembered);
    while (step.step === 'need-second-factor' || step.step === 'code-sent') {
      if (step.step === 'need-second-factor') {
        if (step.error) io.err(step.error + '\n');
        if (options['no-auto-captcha'] || options['show-captcha'] || step.retry) {
          if (!flow.captcha) throw new CliError('当前宿主没有提供手动验证码入口。', 1);
          const challenge = await flow.captcha(true);
          if (challenge.terminal) io.err(challenge.terminal + '\n');
          const digits = (await ask(io, '输入图片中的四位数字，输入 q 结束：', true)).trim();
          if (digits === 'q') throw new CliError('已结束登录。', 130);
          step = await flow.sendCode(digits);
        } else {
          io.err('正在自动识别图形验证码并发送微信验证码。\n');
          step = await flow.sendCode();
        }
      } else {
        if (step.error) io.err(step.error + '\n');
        const code = (await ask(io, '请在「智慧吉大」查看统一身份认证消息，输入微信验证码：', true)).trim();
        if (!code) throw new CliError('请输入微信验证码。');
        step = await flow.verify(code);
      }
    }
    if (step.step === 'error') throw new CliError(step.error.message, step.error.code === 'session-expired' ? 3 : 1);
    if (step.step !== 'success') throw new CliError('登录流程未完成，请重新运行 superjlu login。', 1);
    return { username: step.username, route: webvpn ? 'webvpn' as const : 'direct' as const };
  } finally {
    if (step?.step !== 'success') flow.cancel();
  }
}
