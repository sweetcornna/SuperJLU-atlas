// A synthetic implementation of the frozen Core API for testing the CLI host.
globalThis.SuperJLUCore = {
  createSuperJLU(host) {
    return {
      async init() {
        if ((await host.info()).platform !== 'headless') throw new Error('Expected a headless host');
      },
      cli: {
        async run(args, io) {
          if (args[0] === 'prompt') {
            io.out(await io.prompt('fixture? ') + '\n');
            return 0;
          }
          if (args[0] === 'error') {
            io.err('test error\n');
            return 7;
          }
          const url = new URL('../echo', 'HTTP://127.0.0.1:18091/a/page');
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
