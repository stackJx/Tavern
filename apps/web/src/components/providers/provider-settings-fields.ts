import { providerDiscoverySchema, providerInputSchema, providerModelInfoSchema } from '@tavern/shared';
import type { DiscoveryFields, ProviderFields } from '../../api/providers';

// Never surface schema issue text: header names and invalid values may be credentials.
const labels: Record<string, string> = {
  name: '名称', type: '协议类型', base_url: 'Base URL（仅支持 HTTP/HTTPS，不能含认证信息、查询参数或片段）',
  api_key: 'API Key（仅支持无空格的可打印 ASCII 字符）', extra_headers: '额外请求头（必须是合法请求头名称到 ASCII 字符串的 JSON 字典）',
  qwen_thinking_mode: 'Qwen3 思考模式', qwen_thinking_transport: 'Qwen3 思考参数格式',
  default_model: '默认模型 ID', allowed_models: '开放模型列表', exposed_to_players: '模型开放策略', is_default: '默认接入', provider_id: '接入 ID',
};
function invalid(field?: PropertyKey): never {
  throw new Error(`请检查${typeof field === 'string' ? labels[field] ?? '接入配置' : '接入配置'}`);
}

export function parseProviderHeaders(text: string, reset: boolean): ProviderFields['extra_headers'] {
  if (!text.trim()) return reset ? {} : undefined;
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new Error('额外请求头必须是有效的 JSON 字典'); }
  // Undefined means retain saved headers; null/arrays/scalars must not mean reset.
  const result = providerInputSchema.shape.extra_headers.safeParse(value);
  if (!result.success) invalid('extra_headers');
  return result.data;
}

export function providerDiscoveryFields(draft: ProviderFields, id: string | undefined, extra_headers: ProviderFields['extra_headers']): DiscoveryFields {
  const fields: DiscoveryFields = { provider_id: id, type: draft.type, base_url: draft.base_url.trim(), api_key: draft.api_key.trim(), extra_headers };
  const result = providerDiscoverySchema.safeParse(fields);
  if (!result.success) invalid(result.error.issues[0]?.path[0]);
  return fields;
}

export function providerSaveFields(draft: ProviderFields, extra_headers: ProviderFields['extra_headers'], models_meta?: ProviderFields['models_meta']): ProviderFields {
  const fields = { ...draft, name: draft.name.trim(), base_url: draft.base_url.trim(), api_key: draft.api_key.trim(), default_model: draft.default_model.trim(), extra_headers, ...(models_meta ? { models_meta } : {}) };
  const result = providerInputSchema.safeParse(fields);
  if (!result.success) invalid(result.error.issues[0]?.path[0]);
  if (fields.models_meta !== undefined && !providerModelInfoSchema.array().max(5000).safeParse(fields.models_meta).success) {
    throw new Error('模型列表格式无效，请重新获取模型');
  }
  // Do not return schema defaults: absent extra_headers must retain saved headers.
  return fields;
}
