import type { InterviewProfile, ProfileRef } from './types';

export const focusOptions = {
  balanced: { label: '综合回答', guidance: '结合岗位要求，说明结论、例子与取舍。' },
  technical: { label: '技术原理', guidance: '重点解释核心机制、关键推导和适用边界。' },
  engineering: { label: '工程实践', guidance: '重点说明实现步骤、工程取舍和验证方法。' },
  leadership: { label: '团队管理', guidance: '重点说明技术决策、团队协作和风险处理。' },
  business: { label: '业务成果', guidance: '重点说明业务目标、个人贡献和可核实的结果。' },
} satisfies Record<InterviewProfile['answerFocus'], { label: string; guidance: string }>;

export const lengthOptions = {
  short: '精简', standard: '标准', detailed: '详细',
} satisfies Record<InterviewProfile['answerLength'], string>;

export function profileNameError(name: string, id: string, profiles: ProfileRef[]) {
  if (!name.trim()) return '请填写方案名称。';
  if (profiles.some(p => p.profileId !== id && p.profileName === name.trim())) return '方案名称已存在，请换一个名称。';
}

export function suggestProfileName(profiles: ProfileRef[], source?: string) {
  const base = source ? source.slice(0, 48) + ' 副本' : '新方案';
  const names = new Set(profiles.map(p => p.profileName));
  let name = base;
  for (let i = 2; names.has(name); i++) name = base + ' ' + i;
  return name;
}
