import { expect, test } from 'vitest';
import type { ProviderFields } from '../api/providers';
import { parseProviderHeaders, providerDiscoveryFields, providerSaveFields } from '../components/providers/provider-settings-fields';

const draft: ProviderFields = { name: ' Local fixture ', type: 'openai_compatible', base_url: ' https://example.invalid/v1 ', api_key: '', default_model: ' local-model ', is_default: false };

test('blank headers retain saved headers; reset explicitly sends an empty dictionary', () => {
  expect(parseProviderHeaders('  ', false)).toBeUndefined();
  expect(parseProviderHeaders('', true)).toEqual({});
  expect(parseProviderHeaders('{"X-Test":"fixture"}', true)).toEqual({ 'X-Test': 'fixture' });
  expect(providerSaveFields(draft, undefined).extra_headers).toBeUndefined();
  expect(JSON.parse(JSON.stringify(providerSaveFields(draft, undefined)))).not.toHaveProperty('extra_headers');
  expect(providerSaveFields(draft, {}).extra_headers).toEqual({});
});

test.each(['null', '[]', '"fixture"', '123', '{"X-Test":123}', '{"X-Test":null}', '{"bad header":"fixture"}', '{"X-Test":"行"}', '{"X-Test":"a\\r\\nb"}'])('rejects invalid header shapes locally: %s', (text) => {
  expect(() => parseProviderHeaders(text, false)).toThrow('请检查额外请求头');
});

test('malformed JSON is rejected without repeating entered header content', () => {
  expect(() => parseProviderHeaders('{"X-Fixture":"private-fixture"', false)).toThrow('额外请求头必须是有效的 JSON 字典');
});

test('save and discovery normalize connection fields consistently', () => {
  const fields = { ...draft, api_key: ' fixture-only ' };
  expect(providerDiscoveryFields(fields, 'provider-fixture', undefined)).toMatchObject({ base_url: 'https://example.invalid/v1', api_key: 'fixture-only' });
  expect(providerSaveFields(fields, undefined)).toMatchObject({ name: 'Local fixture', base_url: 'https://example.invalid/v1', api_key: 'fixture-only', default_model: 'local-model' });
});

test.each(['ftp://example.invalid', 'https://example.invalid/?fixture=value', 'https://example.invalid/#fixture', 'https://user:fixture@example.invalid'])('rejects server-invalid URLs before either request: %s', (base_url) => {
  expect(() => providerDiscoveryFields({ ...draft, base_url }, undefined, undefined)).toThrow('请检查Base URL');
  expect(() => providerSaveFields({ ...draft, base_url }, undefined)).toThrow('请检查Base URL');
});

test('invalid API key errors never echo submitted values', () => {
  const api_key = 'fixture private';
  for (const build of [() => providerDiscoveryFields({ ...draft, api_key }, undefined, undefined), () => providerSaveFields({ ...draft, api_key }, undefined)]) {
    try { build(); throw new Error('expected local validation'); }
    catch (error) {
      expect((error as Error).message).toContain('请检查API Key');
      expect((error as Error).message).not.toContain(api_key);
    }
  }
});

test('thinking settings round-trip without adding omitted defaults or leaking invalid values', () => {
  const fields = providerSaveFields({ ...draft, qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native' }, undefined);
  expect(fields).toMatchObject({ qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native' });
  expect(providerSaveFields(draft, undefined)).not.toHaveProperty('qwen_thinking_mode');
  expect(providerDiscoveryFields(fields, undefined, undefined)).not.toHaveProperty('qwen_thinking_mode');
  for (const field of ['qwen_thinking_mode', 'qwen_thinking_transport']) {
    expect(() => providerSaveFields({ ...draft, [field]: 'private-invalid-value' }, undefined)).toThrow('请检查Qwen3 思考');
    try { providerSaveFields({ ...draft, [field]: 'private-invalid-value' }, undefined); }
    catch (error) { expect((error as Error).message).not.toContain('private-invalid-value'); }
  }
});

test('save validates model metadata and policy locally without echoing values', () => {
  expect(() => providerSaveFields({ ...draft, allowed_models: [''] }, undefined)).toThrow('请检查开放模型列表');
  expect(() => providerSaveFields(draft, undefined, [{ id: '', source: 'api' }])).toThrow('模型列表格式无效');
  expect(providerSaveFields(draft, undefined, [{ id: 'fixture', source: 'api' }]).models_meta).toEqual([{ id: 'fixture', source: 'api' }]);
});
