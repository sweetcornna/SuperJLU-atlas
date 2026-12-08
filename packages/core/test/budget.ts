// 计时断言的预算倍率：本机 1×，CI 共享 runner 默认 4×，可用 SUPERJLU_PERF_SCALE 覆盖。
// 病态输入（超线性）会超出预算数个数量级，放宽常数倍不影响检出能力。
export const budget = (ms: number): number => ms * (Number(process.env.SUPERJLU_PERF_SCALE) || (process.env.CI ? 4 : 1));
