// Build-time placeholder. The production core supplies this same factory.
globalThis.createSuperJLU = (host) => ({
  init: async () => {},
  mcp: { async handle(message) {
    if (!Object.hasOwn(message, 'id')) return;
    if (message.method === 'initialize') return { jsonrpc: '2.0', id: message.id, result: {
      protocolVersion: message.params?.protocolVersion ?? '2024-11-05', capabilities: {},
      serverInfo: { name: 'SuperJLU Linux placeholder', version: '2.0.0' },
    } };
    if (message.method === 'ping') return { jsonrpc: '2.0', id: message.id, result: {} };
    return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Core bundle unavailable' } };
  } },
  cli: { async run(argv, io) {
    if (argv[0] === '--version') {
      io.out(`SuperJLU ${(await host.info()).appVersion}`);
      return 0;
    }
    io.err('Core bundle unavailable. Build packages/core/dist/core.iife.js.');
    return 1;
  } },
});
