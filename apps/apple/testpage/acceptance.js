// Drive the mounted Preact interface in the Debug WKWebView. Core state is only read for assertions.
const app = window.__sj.app;
const tabs = ['schedule', 'grades', 'exams', 'academic', 'rooms', 'notices', 'more'];
const mobileRows = { exams: '考试', academic: '学业' };
const frame = () => new Promise(requestAnimationFrame);
const painted = async () => { await frame(); await frame(); };
const shown = node => node?.getClientRects().length > 0;
const button = (label, scope = document) => [...scope.querySelectorAll('button')].find(
  node => shown(node) && !node.disabled && (node.textContent.trim() === label || node.getAttribute('aria-label') === label),
);

async function wait(test, label) {
  const until = performance.now() + 15000;
  do {
    const result = test();
    if (result) return result;
    await frame();
  } while (performance.now() < until);
  throw Error(`${label}: ${document.querySelector('[role="dialog"]')?.innerText ?? document.querySelector('section.tabview:not([hidden])')?.innerText.slice(0, 450)}`);
}

function enter(selector, value) {
  const input = document.querySelector(selector);
  input.focus();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function tab(id) {
  const selected = () => document.querySelector(`section.tabview[data-tab="${id}"]:not([hidden]):not([aria-busy]) .page`);
  if (!selected()) {
    const nav = [...document.querySelectorAll(`button[data-tab="${id}"]`)].find(shown);
    if (nav) nav.click();
    else if (!document.querySelector('.dock, .sidebar') && !mobileRows[id]) {
      // iOS 26+ 的标签栏由宿主画，发的就是这条命令
      window.dispatchEvent(new CustomEvent('superjlu:host-event', { detail: { type: 'command', name: 'open-tab:' + id } }));
    } else {
      await tab('more');
      const more = document.querySelector('section.tabview[data-tab="more"]:not([hidden])');
      const row = [...more.querySelectorAll('button')].find(node => shown(node) && (
        node.matches('.more-tile') && node.textContent.includes(mobileRows[id])
      ));
      if (!row) throw Error(`Missing mobile menu row ${id}`);
      row.click();
    }
  }
  const page = await wait(selected, id);
  if (page.innerText.includes('页面加载失败')) throw Error(id + ': 页面加载失败');
  await painted();
  return page;
}

async function theme(value) {
  const more = await tab('more');
  const switcher = more.querySelector('[aria-label="外观"]');
  const label = value === 'dark' ? '深色' : '浅色';
  (await wait(() => button(label, switcher), label)).click();
  await wait(() => document.documentElement.dataset.theme === value, label);
  await painted();
}

async function exercise() {
  const started = performance.now();
  (await wait(() => button('登录并同步'), '课程登录按钮')).click();
  await wait(() => document.querySelector('#login-user'), '登录表单');
  enter('#login-user', 'simstu');
  enter('#login-pw', 'Sim-Passw0rd!');
  (await wait(() => document.querySelector('button[type="submit"]:not([disabled])'), '登录提交')).click();
  await wait(() => document.querySelector('#login-code:not([disabled])'), '图形码自动识别后等待微信码');
  const result = await window.__sj.host.http.request({
    method: 'GET', url: window.__appleSchoolSimulator + '/__sim/wechat-code?username=simstu', headers: [], timeoutMs: 3000,
  });
  enter('#login-code', JSON.parse(atob(result.body)).code);
  (await wait(() => button('完成登录'), '微信码提交')).click();
  await wait(() => app.state.get().account?.username === 'simstu', '登录完成');
  const loggedIn = performance.now();
  const modules = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'];
  await wait(() => modules.every(name => app.state.get().sync[name]?.status === 'ok'), '十项全量同步');
  await wait(() => document.querySelector('.wk-grid .course'), '课表已渲染');
  const synced = performance.now();
  const stages = [];
  for (const id of [...tabs.slice(1), 'schedule', ...tabs.slice(1).reverse(), 'schedule']) {
    const before = performance.now();
    await tab(id);
    stages.push({ tab: id, ms: performance.now() - before });
  }
  const state = app.state.get();
  return {
    loginMs: loggedIn - started, syncMs: synced - loggedIn,
    pageRoundTripMs: stages.reduce((sum, item) => sum + item.ms, 0), pageStages: stages,
    modules, slots: state.slots.length, grades: state.grades.length, exams: state.exams.length,
  };
}

async function refreshWidget() {
  const more = await tab('more');
  const row = [...more.querySelectorAll('button')].find(node => shown(node) && ['小组件', '菜单栏入口'].includes(node.querySelector('.row-title')?.textContent));
  if (!row) throw Error('未找到小组件入口');
  row.click();
  const refresh = await wait(() => button('刷新小组件内容'), '刷新小组件内容');
  const before = performance.now();
  refresh.click();
  await wait(() => document.body.innerText.includes('已刷新小组件内容'), '小组件发布完毕');
  return performance.now() - before;
}

const settled = () => wait(() => !document.querySelector('.toast'), '同步提示消失');
window.__appleAcceptance = { exercise, tab, theme, refreshWidget, settled };
