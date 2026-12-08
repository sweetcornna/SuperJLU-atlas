(() => {
  const listeners = new Set();
  const host = __superjluCreateHost(
    request => new Promise(resolve => __nativeRequest(JSON.stringify(request), resolve)).then(JSON.parse),
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  );
  globalThis.__hostEvent = event => {
    for (const listener of listeners) listener(event);
  };
  Object.defineProperty(globalThis, 'host', { value: host });
  let core;
  const pending = new Set();
  const handleLine = async line => {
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
  };
  globalThis.__start = async mcp => {
    try {
      core = globalThis.SuperJLUCore.createSuperJLU(host, {
        .../*SIMULATOR_OPTIONS*/{},
        ...(mcp && { mcpFiles: { getEnv: name => __localEnv(name) ?? undefined, readFile: async path => __localRead(path, false) } }),
      });
      if (mcp) __readyForInput();
      else __finish(await core.cli.run(__argv, {
        out: text => __write(String(text), false),
        err: text => __write(String(text), true),
        readFile: async path => __localRead(path, path === '-'),
        writeFile: async (path, text) => __localWrite(path, text),
        prompt: async (question, secret) => {
          const line = __prompt(question, !!secret);
          if (line === null) throw new Error('EOF');
          return line;
        },
      }));
    } catch (error) {
      __write(String(error), true);
      __finish(1);
    }
  };
  globalThis.__message = line => {
    const task = handleLine(line);
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };
  globalThis.__inputEnded = async status => {
    await Promise.allSettled(pending);
    __finish(status);
  };
})();
