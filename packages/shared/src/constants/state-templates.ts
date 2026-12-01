import { characterStateConfigSchema } from '../schemas/state.js';
import type { CharacterStateConfig } from '../schemas/state.js';

const template = (fields: unknown[]): CharacterStateConfig => characterStateConfigSchema.parse({ mode: 'declarative', fields });
export const stateTemplates = {
  romance: template([
    { key: 'affection', label: '好感度', type: 'number', default_value: 0, min: 0, max: 100, max_delta: 10, display: 'bar' },
    { key: 'mood', label: '心情', type: 'string', default_value: '平静', display: 'badge' },
    { key: 'location', label: '当前地点', type: 'string', default_value: '未知' },
    { key: 'time', label: '时间', type: 'string', default_value: '未知' },
  ]),
  fantasy_rpg: template([
    { key: 'hp', label: '生命', type: 'number', default_value: 100, min: 0, max: 100, max_delta: 30, display: 'bar', unit: 'HP' },
    { key: 'mp', label: '法力', type: 'number', default_value: 50, min: 0, max: 50, max_delta: 20, display: 'bar', unit: 'MP' },
    { key: 'gold', label: '金币', type: 'number', default_value: 0, min: 0, max_delta: 100 },
    { key: 'buffs', label: '状态', type: 'list', default_value: [], display: 'badge' },
    { key: 'inventory', label: '背包', type: 'list', default_value: [], display: 'badge' },
  ]),
  mystery: template([
    { key: 'trust', label: '信任度', type: 'number', default_value: 0, min: 0, max: 100, max_delta: 10, display: 'bar' },
    { key: 'clues', label: '已掌握线索', type: 'list', default_value: [], display: 'badge' },
    { key: 'time', label: '时间', type: 'string', default_value: '未知' },
    { key: 'area', label: '所在区域', type: 'string', default_value: '未知' },
  ]),
};
