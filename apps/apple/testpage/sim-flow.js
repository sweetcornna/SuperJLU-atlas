// Run inside the installed Debug app after the real UI has rendered.
const { app, host } = window.__sj;
const started = performance.now();

function requireStep(result, step) {
  if (result.step !== step) throw Error(`Expected ${step}: ${JSON.stringify(result)}`);
}

requireStep(await app.auth.start('simstu', 'Sim-Passw0rd!', false), 'need-second-factor');
requireStep(await app.auth.sendCode(), 'code-sent');
const reply = await host.http.request({
  method: 'GET', url: window.__appleSchoolSimulator + '/__sim/wechat-code?username=simstu',
  headers: [], timeoutMs: 3000,
});
const code = JSON.parse(atob(reply.body)).code;
requireStep(await app.auth.verify(code), 'success');
const loggedIn = performance.now();
const modules = await app.sync.all({ force: true });
const synced = performance.now();
const failures = Object.entries(modules).filter(([, value]) => value.status !== 'ok');
if (failures.length) throw Error(JSON.stringify(failures));

await new Promise(requestAnimationFrame);
const panel = document.querySelector('.wk-grid .course');
if (!panel?.textContent?.trim()) throw Error('The timetable contains no rendered courses');
await app.widgets.publish();
let permission;
try {
  permission = await host.notify.permission(true);
  if (permission !== 'granted') throw Error(`Notification permission: ${permission}`);
  await app.settings.set('classReminderMinutes', 10);
  await app.widgets.publish();
} catch (error) {
  if ((await host.info()).platform !== 'macos') throw error;
  permission = String(error);
}

const finished = document.createElement('span');
finished.className = 'sr-only';
finished.textContent = '模拟器验收完成';
document.querySelector('#app').after(finished);

return JSON.stringify({
  loginMs: Math.round(loggedIn - started), syncMs: Math.round(synced - loggedIn),
  loginSyncMs: Math.round(synced - started), modules: Object.keys(modules).length,
  slots: app.state.get().slots.length, rendered: document.querySelectorAll('.wk-grid .course').length,
  firstCourse: panel.querySelector('.c-name')?.textContent, permission,
});
