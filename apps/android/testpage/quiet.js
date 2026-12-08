'use strict';
addEventListener('message', function connect(event) {
  if (event.source !== null || event.data !== 'superjlu:port' || event.ports.length !== 1) return;
  removeEventListener('message', connect);
  const [port] = event.ports;
  let id = 0;
  const pending = new Map();
  window.fixtureEvents = [];
  port.onmessage = ({data}) => {
    const answer = JSON.parse(data);
    if (answer.event) {
      window.fixtureEvents.push(answer.event);
      return;
    }
    const reply = pending.get(answer.id);
    if (!reply) return;
    pending.delete(answer.id);
    if (answer.ok) reply.resolve(answer.result);
    else reply.reject(answer.error);
  };
  window.fixtureCall = (op, ...args) => new Promise((resolve, reject) => {
    const request = ++id;
    pending.set(request, {resolve, reject});
    port.postMessage(JSON.stringify({id: request, op, args}));
  });
});
