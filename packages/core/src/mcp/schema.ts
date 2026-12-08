import { fromEntries } from '../compat.ts';
export type Fields = Record<string, unknown>;
type Property = { schema: Fields; accept(value: unknown): boolean; required?: boolean };
type Properties = Record<string, Property>;

export function object(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function shape(properties: Fields, optional: string[] = []): Fields {
  return { type: 'object', properties, required: Object.keys(properties).filter(key => !optional.includes(key)), additionalProperties: false };
}

function property(schema: Fields, accept: Property['accept']): Property {
  return { schema, accept };
}

export const required = (p: Property): Property => ({ ...p, required: true });

export function string(description: string, example: string, maxLength = 256) {
  return property({ type: 'string', maxLength, description, examples: [example] },
    value => typeof value === 'string' && value.length <= maxLength * 2
      && (value.length <= maxLength || [...value].length <= maxLength));
}

export function stringMap(description: string) {
  const field = string('元数据筛选值', '1');
  const keyPattern = /^[A-Z][A-Z0-9_]{0,63}$/;
  const control = /[\u0000-\u001f\u007f-\u009f]/;
  const maxProperties = 32;
  return property({ type: 'object', propertyNames: { pattern: keyPattern.source },
    additionalProperties: { ...field.schema, pattern: '^[^\\u0000-\\u001f\\u007f-\\u009f]*$' },
    maxProperties, description, examples: [{ SFKT: '1' }] }, value => {
    if (!object(value)) return false;
    const entries = Object.entries(value);
    return entries.length <= maxProperties &&
      entries.every(([key, value]) => keyPattern.test(key) && field.accept(value) && !control.test(value as string));
  });
}

export function integer(description: string, example: number, minimum: number, maximum: number) {
  return property({ type: 'integer', minimum, maximum, description, examples: [example] },
    value => typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum);
}

export function flag(description: string) {
  return property({ type: 'boolean', description, examples: [true] }, value => typeof value === 'boolean');
}

export function choice(description: string, ...values: string[]) {
  return property({ type: 'string', enum: values, description, examples: values.slice(0, 1) },
    value => typeof value === 'string' && values.includes(value));
}

export function strings(description: string, example: string, maxItems: number) {
  const item = string(description, example);
  return property({ type: 'array', items: item.schema, minItems: 1, maxItems, description, examples: [[example]] },
    value => Array.isArray(value) && value.length >= 1 && value.length <= maxItems && value.every(item.accept));
}

export class ToolError extends Error {}

export interface Tool {
  name: string;
  description: string;
  properties: Properties;
  outputSchema: Fields;
  openWorld: boolean;
  run(args: Fields): Fields | Promise<Fields>;
}

export function describeTool({ name, description, properties, outputSchema, openWorld }: Tool) {
  const inputSchema = shape(fromEntries(Object.entries(properties).map(([key, item]) => [key, item.schema])),
    Object.keys(properties).filter(key => !properties[key]?.required));
  return { name, description, inputSchema, outputSchema, annotations: { readOnlyHint: true, openWorldHint: openWorld } };
}

export function checkArguments(tool: Tool, args: Fields) {
  for (const key of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(tool.properties, key)) throw new ToolError('存在未知工具参数');
  }
  for (const [key, item] of Object.entries(tool.properties)) {
    const value = args[key];
    if (value === undefined ? item.required : !item.accept(value)) throw new ToolError(`参数 ${key} 无效，请参照工具参数格式。`);
  }
}
