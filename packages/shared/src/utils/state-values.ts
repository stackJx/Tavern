import type { CharacterStateConfig, StateField, StateValue } from '../schemas/state.js';

type Values = Record<string, StateValue>;

export function clampStateNumber(value: number, min = -Number.MAX_VALUE, max = Number.MAX_VALUE) {
  return Math.max(min, Math.min(max, value));
}

export function fieldValue(field: StateField, value: unknown): StateValue | undefined {
  switch (field.type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? clampStateNumber(value, field.min, field.max) : undefined;
    case 'string': return typeof value === 'string' ? value : undefined;
    case 'boolean': return typeof value === 'boolean' ? value : undefined;
    case 'enum': return typeof value === 'string' && field.options.includes(value) ? value : undefined;
    case 'list':
      return Array.isArray(value) && value.every((item) => typeof item === 'string') ? [...new Set<string>(value)].slice(0, 50) : undefined;
  }
}

const fallback = { number: 0, string: '', boolean: false, enum: '', list: [] } satisfies Record<StateField['type'], StateValue>;
export function initialState(config: CharacterStateConfig, previous?: Record<string, unknown>) {
  return Object.fromEntries(config.fields.map((field) => {
    const saved = previous && Object.hasOwn(previous, field.key) ? previous[field.key] : undefined;
    return [field.key, fieldValue(field, saved) ?? fieldValue(field, field.default_value)
      ?? (field.type === 'enum' ? field.options[0] ?? '' : fieldValue(field, fallback[field.type])) ?? fallback[field.type]];
  })) as Values;
}


export function stateEnabled(config: CharacterStateConfig, override: boolean | null) {
  if (override === false || config.mode === 'none') return false;
  return config.fields.length > 0 || (config.mode === 'sandbox' && Boolean(config.sandbox_html.trim()));
}

export { stripStateBlock } from './state-text.js';
