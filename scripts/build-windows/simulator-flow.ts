// Bundled only for the explicit Windows simulator acceptance run.
import type { SuperJLU } from '../../packages/core/src/api.ts';
import type { HostBridge } from '../../packages/core/src/host.ts';
import { setNowSource } from '../../packages/ui/src/app/context.ts';

function frame() {
  return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export const simulatorClock = () => new Date('2026-12-08T02:20:00Z');

export function runSimulatorFlow(app: SuperJLU, host: HostBridge, simulatorBase: string) {
  setNowSource(simulatorClock);
  const root = document.documentElement;
  const observer = new MutationObserver(() => {
    if (!root.hasAttribute('data-ready')) return;
    observer.disconnect();
    void run();
  });
  observer.observe(root, { attributes: true, attributeFilter: ['data-ready'] });

  async function run() {
    const channel = (window as unknown as { chrome: { webview: { postMessage(msg: unknown): void } } }).chrome.webview;
    const complete = (result: unknown) => channel.postMessage({ id: 'acceptance', op: 'test.complete', args: [result] });
    const results: Record<string, unknown> = {};
    try {
      check(root.dataset.platform === 'windows' && !('__mockHost' in window), 'Windows WebView2 host was not selected');
      const started = performance.now();
      const login = await app.auth.start('simstu', 'Sim-Passw0rd!', false);
      check(login.step === 'need-second-factor', 'Password step: ' + JSON.stringify(login));
      const sent = await app.auth.sendCode();
      check(sent.step === 'code-sent', 'Image captcha step: ' + JSON.stringify(sent));
      const message = await host.http.request({
        method: 'GET', url: simulatorBase + '/__sim/wechat-code?username=simstu', headers: [], timeoutMs: 5000,
      });
      const { code } = JSON.parse(atob(message.body));
      check(code, 'The simulator did not issue a WeChat code');
      const verified = await app.auth.verify(code);
      check(verified.step === 'success', 'WeChat code step: ' + JSON.stringify(verified));
      results.loginMs = Math.round(performance.now() - started);

      const syncing = performance.now();
      await app.settings.set('classReminderMinutes', 10);
      const status = await app.sync.all({ force: true });
      await app.widgets.publish();
      results.syncMs = Math.round(performance.now() - syncing);
      results.totalMs = Math.round(performance.now() - started);
      results.status = Object.fromEntries(Object.entries(status).map(([k, v]) => [k, v.status]));
      check(Object.values(status).every(v => v.status === 'ok'), 'Sync: ' + JSON.stringify(status));
      const { account, slots, grades, exams } = app.state.get();
      results.synced = { account: account?.username, slots: slots.length, grades: grades.length, exams: exams.length };
      check(account?.username === 'simstu' && slots.length && grades.length && exams.length, 'Missing synced records');
      await frame();
      results.visibleCourses = document.querySelectorAll('.course').length;
      check(results.visibleCourses, 'Synced classes were not rendered on the schedule');
      complete({ ok: true, results });
    } catch (error) {
      complete({ ok: false, results, error: String(error) });
    }
  }
}
