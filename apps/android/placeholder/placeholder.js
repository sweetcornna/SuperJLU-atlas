addEventListener('message', ({data, source, ports}) => {
  if (data !== 'superjlu:android' || source !== null || !ports[0]) return;
  const port = ports[0];
  port.onmessage = ({data}) => {
    if (JSON.parse(data).event?.type === 'back') {
      port.postMessage(JSON.stringify({id: 1, op: 'back.handled', args: [false]}));
    }
  };
  port.postMessage(JSON.stringify({id: 0, op: 'ui.ready', args: []}));
});
