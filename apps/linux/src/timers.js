(() => {
  const timer = repeat => (callback, delay, ...args) =>
    __addTimer(() => callback(...args), Math.max(0, delay | 0), repeat);
  Object.assign(globalThis, {
    setTimeout: timer(false), clearTimeout: __clearTimer,
    setInterval: timer(true), clearInterval: __clearTimer,
    performance: { now: __monotonicNow },
  });
})();
