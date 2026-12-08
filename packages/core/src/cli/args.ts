export class CliError extends Error {
  readonly code: number;

  constructor(message: string, code = 2) {
    super(message);
    this.code = code;
  }
}

export type Options = Record<string, string | string[] | true>;
export type Definitions = Record<string, 'flag' | 'value' | 'list'>;

export function parseArgs(argv: string[], definitions: Definitions, aliases: Record<string, string> = {}) {
  const options: Options = Object.create(null);
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (raw === '--') {
      words.push(...argv.slice(i + 1));
      break;
    }
    if (!raw.startsWith('-') || raw === '-') {
      words.push(raw);
      continue;
    }
    const eq = raw.indexOf('=');
    const option = eq === -1 ? raw : raw.slice(0, eq);
    const name = option.startsWith('--') ? option.slice(2) : aliases[option];
    const kind = name && Object.prototype.hasOwnProperty.call(definitions, name) ? definitions[name] : undefined;
    if (!kind || !name) throw new CliError(`未知选项 ${option}，请查看 --help。`);
    if (options[name] !== undefined && kind !== 'list') throw new CliError(`选项 --${name} 重复。`);
    if (kind === 'flag') {
      if (eq !== -1) throw new CliError(`--${name} 无需指定值。`);
      options[name] = true;
      continue;
    }
    const next = argv[i + 1];
    if (eq === -1 && (next === undefined || next.startsWith('--') || Object.prototype.hasOwnProperty.call(aliases, next))) {
      throw new CliError(`--${name} 缺少参数值。`);
    }
    const input = eq === -1 ? argv[++i]! : raw.slice(eq + 1);
    if (kind === 'list') options[name] = [...(options[name] as string[] | undefined) ?? [], input];
    else options[name] = input;
  }
  return { options, words };
}

export function value(options: Options, name: string, defaultValue = '') {
  return options[name] as string | undefined ?? defaultValue;
}

export function int(raw: string, label: string, min: number, max?: number) {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || max !== undefined && n > max) {
    throw new CliError(`${label}须为${max === undefined ? `不小于 ${min} 的` : ` ${min} 到 ${max} 之间的`}整数。`);
  }
  return n;
}

export function oneOf<T extends string>(raw: string, values: readonly T[], label: string): T {
  const found = values.find(item => item === raw);
  if (found === undefined) throw new CliError(`${label}可用值为 ${values.join('、')}。`);
  return found;
}
