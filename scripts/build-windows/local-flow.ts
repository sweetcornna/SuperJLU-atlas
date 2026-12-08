import type { SuperJLU } from '../../packages/core/src/api.ts';

const cliKeyword = 'CLI 外部写入';
const secondKeyword = 'CLI 同时写入';

export function runLocalFlow(app: SuperJLU, mode: string) {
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
      if (mode === 'corrupt') {
        call('test.complete', { ok: state.storageReset?.reason === 'corrupt' && !state.account && !state.slots.length,
          results: state.storageReset });
        return;
      }
      if (mode === 'resident-reset') {
        const reason = 'key-missing';
        if (!state.slots.length) throw new Error('缺少重置前的课表');
        const unlisten = app.state.subscribe((current, previous) => {
          if (current.storageReset?.reason === reason &&
              previous.persistence.state === 'pending' && current.persistence.state === 'saved') {
            unlisten();
            call('test.complete', { ok: !current.account && !current.slots.length, results: current.storageReset });
          }
        });
        call('test.checkpoint');
        return;
      }
      if (mode === 'storage') {
        const changed = new Set<string>();
        channel.addEventListener('message', ({ data }: MessageEvent) => {
          if (data.event?.type === 'storeChanged') {
            for (const name of data.event.names) changed.add(name);
            if (data.event.names.includes('gone')) call('test.rescanned');
          }
        });
        const off = app.state.subscribe(current => {
          const keywords = current.subscriptions.map(sub => sub.keyword);
          if (current.prefs.theme === 'dark' && keywords.includes(cliKeyword) && keywords.includes(secondKeyword)) {
            off();
            call('test.complete', { ok: changed.has('core_state'), results: { theme: current.prefs.theme, subscriptions: keywords } });
          }
        });
        call('test.checkpoint');
        await app.settings.set('theme', 'dark');
        return;
      }
      const courses = state.slots.map(slot => slot.name).sort();
      const grades = state.grades.map(grade => grade.name);
      const account = '2026123456';
      if (state.account !== null || !state.savedAccounts.includes(account) ||
          !courses.includes('迁移教务课程') || !courses.includes('迁移个人修改') ||
          !grades.includes('迁移成绩') || !subscriptions.includes('迁移离线订阅')) {
        throw new Error(JSON.stringify({ account: state.account, courses, grades, subscriptions, saved: state.savedAccounts }));
      }
      if (mode === 'migration') await app.settings.set('classReminderMinutes', 10);
      await app.widgets.publish();
      call('test.complete', { ok: true, results: { account, courses, grades, subscriptions } });
    } catch (error) {
      call('test.complete', { ok: false, error: String(error) });
    }
  }
}
