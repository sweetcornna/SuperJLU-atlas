// A synthetic implementation of the frozen Core API for testing the CLI host.
globalThis.SuperJLUCore = {
  createSuperJLU(host, options) {
    async function increment(name, count) {
      let conflicts = 0;
      for (let i = 0; i < count;) {
        const {value, rev} = await host.store.getVersioned(name);
        const next = await host.store.compareAndSet(name, rev, (value ?? 0) + 1);
        if (next === null) conflicts++;
        else i++;
      }
      return conflicts;
    }
    return {
      async init() {
        if ((await host.info()).platform !== 'headless') throw new Error('Expected a headless host');
      },
      cli: {
        async run(args, io) {
          if (args[0] === 'files') {
            const contents = await io.readFile(args[1]);
            await io.writeFile(args[2], new TextDecoder().decode(Uint8Array.from(atob(contents), c => c.charCodeAt(0))));
            return 0;
          }
          if (args[0] === 'increment') {
            io.out(JSON.stringify(await increment(args[1], Number(args[2]))) + '\n');
            return 0;
          }
          if (args[0] === 'version') {
            io.out(JSON.stringify(await host.store.getVersioned(args[1])) + '\n');
            return 0;
          }
          if (args[0] === 'clear') {
            await host.store.clearAll();
            return 0;
          }
          if (args[0] === 'prompt') {
            io.out(await io.prompt('fixture? ') + '\n');
            return 0;
          }
          if (args[0] === 'error') {
            io.err('test error\n');
            return 7;
          }
          const url = new URL('../echo', options.simulatorBase.replace('http:', 'HTTP:') + '/a/page');
          url.searchParams.append('subject', '数 学');
          url.searchParams.append('id', '1');
          url.searchParams.set('id', '2');
          url.hash = 'local';
          if (!url.href.endsWith('/echo?subject=%E6%95%B0+%E5%AD%A6&id=2#local')) throw new Error(url.href);
          if (url.searchParams.get('subject') !== '数 学') throw new Error('URLSearchParams decoding failed');
          if (new TextDecoder('gbk').decode(Uint8Array.of(0xd6, 0xd0)) !== '中') throw new Error('GBK decoding failed');
          const encoded = Uint8Array.from(atob(btoa('\0\xff')), ch => ch.charCodeAt(0));
          if (encoded[0] !== 0 || encoded[1] !== 255) throw new Error('base64 bytes did not round trip');
          const response = await host.http.request({method: 'GET', url: url.href, headers: [], timeoutMs: 3000});
          io.out(atob(response.body) + '\n');
          return response.status === 200 ? 0 : 1;
        },
      },
      mcp: {
        async handle(request) {
          if (request.id === undefined) return;
          if (request.method === 'increment') {
            const result = await increment(request.params.name, request.params.count);
            return {jsonrpc: '2.0', id: request.id, result};
          }
          if (request.method === 'files') {
            const path = options.mcpFiles.getEnv('JLU_SCHEDULE_CSV');
            const result = await options.mcpFiles.readFile(path);
            return {jsonrpc: '2.0', id: request.id, result};
          }
          if (request.method === 'delayed') await new Promise(resolve => setTimeout(resolve, 75));
          if (request.method === 'unsupported') {
            try { await host.file.pick({accept: [], maxBytes: 20}); }
            catch (error) { return {jsonrpc: '2.0', id: request.id, result: error.code}; }
          }
          return {jsonrpc: '2.0', id: request.id, result: {method: request.method}};
        },
      },
    };
  },
};
