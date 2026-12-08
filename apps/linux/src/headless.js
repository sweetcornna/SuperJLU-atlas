(() => {
  const host = __superjluCreateHost(
    request => new Promise(resolve => __nativeRequest(JSON.stringify(request), resolve)).then(JSON.parse),
    () => () => {},
  );
  Object.defineProperty(globalThis, 'host', { value: host });
  let core;
  globalThis.__start = async mcp => {
    try {
      // The second factory belongs to the unbuilt development placeholder.
      const create = globalThis.SuperJLUCore?.createSuperJLU ?? globalThis.createSuperJLU;
      core = create(host);
      await core.init();
      if (mcp) __readyForInput();
      else __finish(await core.cli.run(__argv, {
        out: text => __write(String(text), false),
        err: text => __write(String(text), true),
        prompt: async (question, secret) => __prompt(question, !!secret),
      }));
    } catch (error) {
      __write(String(error), true);
      __finish(1);
    }
  };
  globalThis.__message = async line => {
    try {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        __write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }), false);
        return;
      }
      try {
        const result = await core.mcp.handle(message);
        if (result != null) __write(JSON.stringify(result), false);
      } catch (error) {
        if (message?.id !== undefined) __write(JSON.stringify({ jsonrpc: '2.0', id: message.id,
          error: { code: -32603, message: String(error) } }), false);
      }
    } finally {
      __readyForInput();
    }
  };
})();
