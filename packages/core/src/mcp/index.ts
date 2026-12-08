import type { CsvInputs, SuperJLU } from '../api.ts';
import type { CoreApp, CoreOptions } from '../app.ts';
import type { GradeApp } from '../grades/index.ts';
import { csvEnv } from '../import/csv-workflow.ts';
import { releaseVersion } from '../version.ts';
import { describeTool, object, ToolError } from './schema.ts';
import type { Fields } from './schema.ts';
import { executeTool, toolFailure, toolsFor } from './tools.ts';

const modernVersion = '2026-07-28';
const legacyVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const versions = [modernVersion, ...legacyVersions];
const protocolKey = 'io.modelcontextprotocol/protocolVersion';
const capabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';
const serverInfo = { name: 'SuperJLU Atlas', version: releaseVersion };
const capabilities = { tools: {}, resources: {} };
const instructions = '查询 SuperJLU 本地课表、成绩等数据。需要登录或同步时，请使用 SuperJLU App 或命令行。';

type Id = string | number;
type RpcResponse = { jsonrpc: '2.0'; id: Id | null; result?: Fields; error?: { code: number; message: string; data?: Fields } };

function rpcError(id: Id | null, code: number, message: string, data?: Fields): RpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data && { data }) } };
}

function isId(value: unknown): value is Id {
  return typeof value === 'string' || typeof value === 'number' && Number.isInteger(value);
}

class RpcError extends Error {
  constructor(code: number, message: string, data?: Fields) {
    super(message);
    this.code = code;
    this.data = data;
  }

  readonly code: number;
  readonly data?: Fields;
}

function invalid(message: string): never {
  throw new RpcError(-32602, message);
}

function list<T>(key: string, items: T[], cursor: unknown) {
  const limit = 12;
  const offset = cursor === undefined ? 0 : Number(cursor);
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^\d+$/.test(cursor) ||
      !Number.isSafeInteger(offset) || offset < limit || offset % limit !== 0 || offset >= items.length)) {
    invalid('无效的分页游标。');
  }
  const next = offset + limit;
  return { [key]: items.slice(offset, next), ...(next < items.length && { nextCursor: String(next) }) };
}

function requestVersion(meta: Fields) {
  const version = meta[protocolKey];
  if (typeof version !== 'string') invalid('请求需要 MCP 协议版本。');
  if (version !== modernVersion) throw new RpcError(-32022, 'Unsupported protocol version', { requested: version, supported: versions });
  if (!object(meta[capabilitiesKey])) invalid('请求需要 MCP 客户端能力信息。');
  return version;
}

export function createMcpHandler(app: SuperJLU, load: (tool: string) => Promise<SuperJLU | void> = async () => { if (!app.state.get().ready) await app.init(); }) {
  const tools = toolsFor(app);
  const descriptions = Array.from(tools.values(), describeTool);
  const legacyDescriptions = descriptions.map(({ outputSchema: _output, ...tool }) => tool);
  const resources = [
    { uri: 'superjlu://schedule/today', name: '今天课表', tool: 'courses_today' },
    { uri: 'superjlu://schedule/week', name: '本周课表', tool: 'courses_in_week' },
    { uri: 'superjlu://grades/summary', name: '成绩概要', tool: 'compute_gpa' },
    { uri: 'superjlu://exams/upcoming', name: '未结束考试', tool: 'exams' },
  ];
  const mimeType = 'application/json';
  const pending = new Map<Id, () => void>();
  let legacy: { version: string; ready: boolean } | undefined;
  let rateWindow = 0;
  let callsInWindow = 0;

  const preparedTools = new WeakMap<SuperJLU, ReturnType<typeof toolsFor>>();
  async function prepare(name: string) {
    try {
      const view = await load(name);
      if (!view || view === app) return tools.get(name)!;
      let prepared = preparedTools.get(view);
      if (!prepared) {
        prepared = toolsFor(view);
        preparedTools.set(view, prepared);
      }
      return prepared.get(name)!;
    }
    catch (error) {
      if (error instanceof RpcError) throw error;
      throw new RpcError(-32603, '钥匙串或本地存储暂不可用，请稍后重试。');
    }
  }

  function takeToolCall() {
    const now = Date.now();
    if (now >= rateWindow) {
      rateWindow = now + 60_000;
      callsInWindow = 0;
    }
    // MCP requires limiting the request rate. Each process serves one local transport.
    return ++callsInWindow <= 120;
  }

  async function dispatch(method: string, params: Fields, version: string | undefined, cancelled: () => boolean): Promise<Fields> {
    const modern = version === modernVersion;
    const structured = modern || version === '2025-06-18' || version === '2025-11-25';
    switch (method) {
      case 'server/discover':
        return { supportedVersions: versions, capabilities, instructions };
      case 'ping':
        return {};
      case 'tools/list':
        return list('tools', structured ? descriptions : legacyDescriptions, params.cursor);
      case 'tools/call': {
        if (typeof params.name !== 'string' || params.arguments !== undefined && !object(params.arguments)) {
          invalid('tools/call 需要工具名称和对象参数。');
        }
        const tool = tools.get(params.name);
        if (!tool) invalid('未知工具。');
        if (!takeToolCall()) return toolFailure('调用过于频繁，请稍后再试。');
        const prepared = await prepare(tool.name);
        if (cancelled()) return {};
        const result = await executeTool(prepared, (params.arguments ?? {}) as Fields);
        return structured || !('structuredContent' in result) ? result : { content: result.content };
      }
      case 'resources/list':
        return list('resources', resources.map(({ uri, name }) => ({ uri, name, mimeType })), params.cursor);
      case 'resources/templates/list':
        return list('resourceTemplates', [], params.cursor);
      case 'resources/read': {
        const uri = params.uri;
        if (typeof uri !== 'string') invalid('缺少资源 URI。');
        const resource = resources.find(r => r.uri === uri);
        if (!resource) throw new RpcError(modern ? -32602 : -32002, 'Resource not found');
        const tool = await prepare(resource.tool);
        if (cancelled()) return {};
        let value: Fields;
        try {
          value = await tool.run({});
        } catch (error) {
          if (!(error instanceof ToolError)) throw error;
          value = { error: error.message };
        }
        return { contents: [{ uri, mimeType, text: JSON.stringify(value) }] };
      }
      default:
        throw new RpcError(-32601, 'Method not found');
    }
  }

  async function handleMessage(message: unknown): Promise<RpcResponse | undefined> {
    if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      // This server issues no client requests, so responses cannot be correlated.
      if (object(message) && message.jsonrpc === '2.0' && isId(message.id) && !('method' in message) &&
          (('result' in message) !== ('error' in message))) return;
      return rpcError(null, -32600, 'Invalid Request');
    }
    const { method, id, params: input } = message;
    if (id !== undefined && !isId(id)) return rpcError(null, -32600, 'Invalid Request');
    if (input !== undefined && !object(input)) {
      return id === undefined ? undefined : rpcError(id, -32602, 'Invalid params');
    }
    const params = input ?? {};
    if (id === undefined) {
      if (method === 'notifications/initialized' && legacy) legacy.ready = true;
      if (method === 'notifications/cancelled' && isId(params.requestId)) pending.get(params.requestId)?.();
      return;
    }

    if (pending.has(id)) return rpcError(id, -32600, 'Request ID already in use');
    try {
      const meta = params._meta;
      if (meta !== undefined && !object(meta)) invalid('_meta 须为对象。');
      const declaresVersion = meta !== undefined && protocolKey in meta;
      if (method === 'initialize' && !declaresVersion) {
        const client = params.clientInfo;
        if (typeof params.protocolVersion !== 'string' || !object(params.capabilities) || !object(client) ||
            typeof client.name !== 'string' || typeof client.version !== 'string') invalid('初始化参数无效。');
        if (legacy) invalid('已经协商过协议版本。');
        const version = legacyVersions.includes(params.protocolVersion) ? params.protocolVersion : legacyVersions[0]!;
        legacy = { version, ready: false };
        return { jsonrpc: '2.0', id, result: { protocolVersion: version, capabilities, serverInfo, instructions } };
      }

      const version = method === 'server/discover' || declaresVersion || !legacy && method !== 'ping'
        ? requestVersion(meta ?? {}) : legacy?.version;
      if (version !== modernVersion && method !== 'ping' && !legacy?.ready) invalid('请先完成 MCP 初始化。');

      const cancelled = new Promise<undefined>(resolve => {
        pending.set(id, () => {
          pending.delete(id);
          resolve(undefined);
        });
      });
      const cancel = pending.get(id);
      // Settle errors here so an operation finishing after cancellation cannot reject unhandled.
      const operation = dispatch(method, params, version, () => pending.get(id) !== cancel).then(result => {
        const body = version === modernVersion
          ? { resultType: 'complete', ...result, _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo } }
          : result;
        return { jsonrpc: '2.0' as const, id, result: body };
      }, error => error instanceof RpcError ? rpcError(id, error.code, error.message, error.data) : rpcError(id, -32603, 'Internal error'));
      try {
        return await Promise.race([operation, cancelled]);
      } finally {
        if (pending.get(id) === cancel) pending.delete(id);
      }
    } catch (error) {
      return error instanceof RpcError ? rpcError(id, error.code, error.message, error.data) : rpcError(id, -32603, 'Internal error');
    }
  }

  return async (message: unknown): Promise<RpcResponse | RpcResponse[] | undefined> => {
    if (!Array.isArray(message)) return handleMessage(message);
    if (legacy?.version !== '2025-03-26' || !message.length) return rpcError(null, -32600, 'Invalid Request');
    const responses = (await Promise.all(message.map(handleMessage))).filter(response => response !== undefined);
    return responses.length ? responses : undefined;
  };
}

/** The native host owns stdin/stdout. This adapter accepts one complete UTF-8 line. */
export async function handleMcpLine(handle: SuperJLU['mcp']['handle'], line: string): Promise<string | undefined> {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return JSON.stringify(rpcError(null, -32700, 'Parse error')) + '\n';
  }
  const response = await handle(value);
  return response === undefined || response === null ? undefined : JSON.stringify(response) + '\n';
}

const inputs = new Map<string, keyof CsvInputs>([
  ['courses_today', 'schedule'], ['courses_on_day', 'schedule'], ['courses_in_week', 'schedule'], ['next_class', 'schedule'],
  ['list_grades', 'grades'], ['compute_gpa', 'grades'], ['compute_gpa_with_scheme', 'grades'], ['exams', 'exams'],
]);

export function createLocalMcp(view: CoreApp, options: CoreOptions) {
  const prepared = new Map<keyof CsvInputs, Promise<GradeApp>>();
  return createMcpHandler(view, async name => {
    await view.init();
    const kind = inputs.get(name);
    if (!kind) return view;
    let loading = prepared.get(kind);
    if (!loading) {
      loading = (async () => {
        const files = options.mcpFiles, path = files?.getEnv(csvEnv[kind]);
        const data = path ? await files!.readFile(path) : options.mcpCsv?.[kind];
        return data === undefined ? view : view.data!.csvView({ [kind]: data });
      })().catch(() => {
        prepared.delete(kind);
        throw new RpcError(-32603, '读取' + { schedule: '课表', grades: '成绩', exams: '考试' }[kind] + ' CSV 失败。');
      });
      prepared.set(kind, loading);
    }
    return loading;
  });
}
