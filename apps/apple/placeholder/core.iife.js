// The build replaces this placeholder with packages/core/dist/core.iife.js.
globalThis.SuperJLUCore = {
  createSuperJLU() {
    return {
      async init() {},
      cli: { async run(_argv, io) { io.err('SuperJLU core.iife.js is not bundled.\n'); return 69; } },
      mcp: { async handle(message) {
        if (!Object.hasOwn(message, 'id')) return;
        return {jsonrpc: '2.0', id: message.id, error: {code: -32603, message: 'SuperJLU core.iife.js is not bundled.'}};
      } },
    };
  },
};
