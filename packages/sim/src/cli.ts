#!/usr/bin/env node
// 独立运行：node packages/sim/src/cli.ts [--http-port N] [--https-port N|--no-https] [--rtt 30] [--vpn-rtt 80] [--error-rate 0] [--cert-dir DIR] [--seed N]
import { createSim } from './server.ts';
const argv = process.argv.slice(2);
const arg = (k: string, d?: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const num = (k: string) => { const v = arg(k); return v === undefined ? undefined : Number(v); };
const opts: Record<string, unknown> = {
  httpPort: num('--http-port') ?? 0, httpsPort: argv.includes('--no-https') ? null : (num('--https-port') ?? 0),
  certDir: arg('--cert-dir'), log: (l: string) => console.error(l),
};
for (const [flag, key] of [['--rtt', 'rttMs'], ['--vpn-rtt', 'vpnRttMs'], ['--error-rate', 'errorRate'], ['--seed', 'seed'], ['--connect-rtts', 'connectRtts'], ['--bandwidth', 'bandwidthKBps']] as const) {
  const v = num(flag); if (v !== undefined) opts[key] = v;
}
const sim = await createSim(opts);
console.log(JSON.stringify({ ready: true, ...sim.info() }));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { void sim.close().then(() => process.exit(0)); });
