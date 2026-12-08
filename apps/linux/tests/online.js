const report = value => window.webkit.messageHandlers.superjlu.postMessage({ id: 0, op: 'test.report', args: [value] });
(async () => {
  const { app, host } = globalThis.__sj;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const start = performance.now();
  let step = await app.auth.start('simstu', 'Sim-Passw0rd!', false);
  assert(step.step === 'need-second-factor', JSON.stringify(step));
  step = await app.auth.sendCode();
  assert(step.step === 'code-sent', JSON.stringify(step));
  const response = await host.http.request({ method: 'GET', headers: [], timeoutMs: 2000,
    url: `${globalThis.__sjSimulatorBase}/__sim/wechat-code?username=simstu` });
  step = await app.auth.verify(JSON.parse(atob(response.body)).code);
  assert(step.step === 'success', JSON.stringify(step));
  const loginMs = performance.now() - start;
  const syncStart = performance.now();
  const modules = await app.sync.all({ force: true });
  const syncMs = performance.now() - syncStart;
  assert(Object.values(modules).every(status => status.status === 'ok'), JSON.stringify(modules));

  // Anchor the synthetic academic week to this run so CI works outside the fixture's term.
  const day = new Date(Date.now() + 8 * 3600_000);
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  await app.schedule.setTermStart(day.toISOString().slice(0, 10));
  let scheduled;
  const schedule = host.notify.schedule;
  host.notify.schedule = async list => { await schedule(list); scheduled = list; };
  await app.settings.set('classReminderMinutes', 15);
  await app.widgets.publish();
  window.dispatchEvent(new CustomEvent('superjlu:host-event', { detail: {
    type: 'deepLink', url: 'superjlu://schedule/week/1',
  } }));
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const courses = [...document.querySelectorAll('.course')];
  const state = app.state.get();
  assert(courses.length > 0 && courses.some(course => state.slots.some(slot => course.textContent.includes(slot.name))),
    '模拟器课程没有出现在课表');
  assert(scheduled?.length && scheduled.every(notice => notice.id.startsWith('class-') &&
    notice.deepLink === 'superjlu://tab/schedule'), '没有登记课程提醒');
  await report('SUPERJLU_ONLINE ' + JSON.stringify({ loginMs, syncMs, courses: courses.length,
    slots: state.slots.length, grades: state.grades.length, exams: state.exams.length,
    reminders: scheduled.length, next: app.schedule.next()?.name }));
})().catch(error => report('SUPERJLU_ONLINE_FAILED ' + error));
