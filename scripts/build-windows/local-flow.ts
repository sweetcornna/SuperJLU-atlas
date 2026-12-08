import type { SuperJLU } from '../../packages/core/src/api.ts';
import type { HostBridge } from '../../packages/core/src/host.ts';

const cliKeyword = 'CLI 外部写入';

export function runLocalFlow(app: SuperJLU, host: HostBridge, mode: string) {
  const root = document.documentElement;
  const observer = new MutationObserver(() => {
    if (!root.hasAttribute('data-ready')) return;
    observer.disconnect();
    void run();
  });
  observer.observe(root, { attributes: true, attributeFilter: ['data-ready'] });

  async function run() {
    const channel = (window as unknown as { chrome: { webview: { postMessage(msg: unknown): void } } }).chrome.webview;
    const call = (op: string, ...args: unknown[]) => channel.postMessage({ id: 'local-flow', op, args });
    try {
      const state = app.state.get();
      const subscriptions = state.subscriptions.map(sub => sub.keyword);
      if (mode === 'storage') {
        if (!subscriptions.includes(cliKeyword)) {
          call('test.checkpoint');
          // Generate ordinary bridge traffic while the other process writes to disk.
          setInterval(() => { void host.info().catch(() => {}); }, 200);
          return;
        }
        await app.settings.set('theme', 'dark');
        call('test.complete', { ok: true, results: { theme: app.state.get().prefs.theme, subscriptions } });
        return;
      }
      const courses = state.slots.map(slot => slot.name).sort();
      const grades = state.grades.map(grade => grade.name);
      const account = state.account?.username;
      if (account !== '2026123456' || !state.savedAccounts.includes(account) ||
          !courses.includes('迁移教务课程') || !courses.includes('迁移个人修改') ||
          !grades.includes('迁移成绩') || !subscriptions.includes('迁移离线订阅')) {
        throw new Error(JSON.stringify({ account, courses, grades, subscriptions, saved: state.savedAccounts }));
      }
      if (mode === 'migration') await app.settings.set('classReminderMinutes', 10);
      await app.widgets.publish();
      call('test.complete', { ok: true, results: { account, courses, grades, subscriptions } });
    } catch (error) {
      call('test.complete', { ok: false, error: String(error) });
    }
  }
}
