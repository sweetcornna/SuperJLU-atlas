// 平台构建对共享前端的 import 覆盖若因说明符改名而不再命中，esbuild 不会报错，
// 产物会静默带上错误模块（例如 mock 宿主、调试核心）。guard 统计每条 onResolve 的命中次数，
// 构建结束时有规则 0 命中就让构建失败。
export function guard(plugin) {
  return {
    name: plugin.name,
    setup(builder) {
      const hits = new Map();
      const counted = {
        ...builder,
        onResolve(options, callback) {
          const key = String(options.filter) + (options.namespace ? ' @' + options.namespace : '');
          hits.set(key, 0);
          return builder.onResolve(options, args => { hits.set(key, hits.get(key) + 1); return callback(args); });
        },
      };
      builder.onStart(() => { for (const key of hits.keys()) hits.set(key, 0); });
      builder.onEnd(result => {
        if (result.errors.length) return;
        const missed = [...hits].filter(([, n]) => n === 0).map(([key]) => key);
        if (missed.length) throw new Error(`${plugin.name}: 覆盖规则 0 命中：${missed.join('，')}（被覆盖的 import 说明符可能已改名）`);
      });
      return plugin.setup(counted);
    },
  };
}
