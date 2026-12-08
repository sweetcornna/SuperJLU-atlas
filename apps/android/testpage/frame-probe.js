'use strict';
addEventListener('message', event => {
  if (event.data !== 'superjlu:port' || !event.ports.length) return;
  parent.postMessage({probe: 'frame', state: 'port'}, '*');
  event.ports[0].postMessage(JSON.stringify({id: 'frame-probe', op: 'info', args: []}));
});
parent.postMessage({probe: 'frame', state: 'armed'}, '*');
