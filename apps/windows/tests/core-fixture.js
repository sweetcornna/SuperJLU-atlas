globalThis.SuperJLU = {
  async createSuperJLU(host) {
    const info = await host.info();
    if (info.platform !== 'headless') throw new Error('Expected headless host');
    return {
      mcp: {
        async handle(request) {
          if (!('id' in request)) return undefined;
          await host.prefs.set('self-test', request.params ?? null);
          return { jsonrpc: '2.0', id: request.id, result: await host.prefs.get('self-test') };
        }
      },
      cli: {
        async run(argv, io) {
          const input = await io.prompt('fixture prompt: ', true);
          io.out(JSON.stringify({ argv, input }) + '\n');
          return 7;
        }
      }
    };
  }
};
