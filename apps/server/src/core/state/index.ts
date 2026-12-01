import { clampStateNumber as clamp, fieldValue, statePatchOpSchema } from '@tavern/shared';
import type { CharacterStateConfig, Message, MessageState, StateValue } from '@tavern/shared';

export { initialState } from '@tavern/shared';
type Values = Record<string, StateValue>;

export function resolvePathState(path: readonly Message[], lookup: (messageId: string, index: number) => MessageState | undefined) {
  for (let index = path.length - 1; index >= 0; index--) {
    const message = path[index];
    const snapshot = lookup(message.id, message.active_swipe_index);
    if (snapshot) return snapshot;
  }
}

export function stateDelta(base: Values, next: Values) {
  return Object.fromEntries(Object.entries(next).flatMap(([key, to]) => {
    const from = base[key];
    if (JSON.stringify(from) === JSON.stringify(to)) return [];
    const difference = typeof from === 'number' && typeof to === 'number' ? to - from : undefined;
    return [[key, difference !== undefined && Number.isFinite(difference) ? difference : { from, to }]];
  }));
}

export function applyStateOps(config: CharacterStateConfig, base: Values, rawOps: readonly unknown[], manual = false) {
  const fields = new Map(config.fields.map((field) => [field.key, field]));
  const state = { ...base };
  const errors: string[] = [];
  for (const [index, rawOp] of rawOps.slice(0, 128).entries()) {
    const parsed = statePatchOpSchema.safeParse(rawOp);
    if (!parsed.success) {
      errors.push('第 ' + (index + 1) + ' 条状态操作格式无效');
      continue;
    }
    const { op, key, value } = parsed.data;
    const field = fields.get(key);
    const current = state[key];
    const before = base[key];
    let next: StateValue | undefined;
    if (field?.type === 'number' && typeof before === 'number' && typeof current === 'number' && typeof value === 'number') {
      const requested = op === 'set' ? value : op === 'add' ? current + value : current - value;
      const limit = manual ? undefined : field.max_delta;
      const limited = limit === undefined ? requested : clamp(requested, before - limit, before + limit);
      next = clamp(limited, field.min, field.max);
    } else if (field && op === 'set' && (manual || field.type !== 'list')) {
      next = fieldValue(field, value);
    } else if (field?.type === 'list' && Array.isArray(current) && typeof value === 'string') {
      if (op === 'push') next = current.includes(value) || current.length >= 50 ? current : [...current, value];
      if (op === 'remove') next = current.filter((item) => item !== value);
    }
    if (next === undefined) errors.push((field?.label ?? '未知字段') + '的状态操作无效');
    else state[key] = next;
  }
  if (rawOps.length > 128) errors.push('状态操作超过 128 条，其余操作已忽略');
  return { state, delta: stateDelta(base, state), errors };
}

export function settleState(config: CharacterStateConfig, base: Values, content: string) {
  const block = Array.from(content.matchAll(/<tavern_state>((?:(?!<tavern_state>)[\s\S])*?)<\/tavern_state>/gi)).at(-1);
  if (!block) return { state: base, delta: {}, errors: ['回复未提供完整的状态更新块'] };
  try {
    const payload: unknown = JSON.parse(block[1].trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
    if (!payload || typeof payload !== 'object' || !('ops' in payload) || !Array.isArray(payload.ops)) throw new Error();
    return applyStateOps(config, base, payload.ops);
  } catch {
    return { state: base, delta: {}, errors: ['回复中的状态更新 JSON 无效'] };
  }
}

export function statePrompt(config: CharacterStateConfig, state: Values) {
  const fields = config.fields.map(({ key, label, type, min, max, max_delta, options, description }) =>
    ({ key, label, type, min, max, max_delta, options: type === 'enum' ? options : undefined, description }));
  return [
    '【当前剧情状态】' + JSON.stringify(state),
    '字段与约束：' + JSON.stringify(fields),
    config.update_instruction,
    '先写正常剧情，结束后另起一行输出一个 <tavern_state>{"ops":[{"op":"add","key":"affection","value":2}]}</tavern_state> 块。',
    '仅使用已定义的字段。数字支持 add、sub、set，列表使用 push、remove，其他值使用 set。没有变化时输出空 ops 数组。续写时，若输出新的状态块，请列出整条回复的全部变更。',
  ].filter(Boolean).join('\n');
}
