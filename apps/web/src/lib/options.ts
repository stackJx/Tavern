import type { LorePosition, Role, SelectiveLogic } from '@tavern/shared';

export const roleLabels: Record<Role, string> = { system: 'System', user: 'User', assistant: 'Assistant' };
export const positionLabels: Record<LorePosition, string> = {
  top: '顶部', before_char: '角色之前', after_char: '角色之后', bottom: '底部', at_depth: '聊天深度',
};
export const logicLabels: Record<SelectiveLogic, string> = {
  and_any: '命中任一', and_all: '全部命中', not_any: '均未命中', not_all: '至少一项未命中',
};
export const optionsFrom = <T extends string>(labels: Record<T, string>) =>
  (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));
