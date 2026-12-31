import { z } from 'zod';
import { shortcutChoices } from './shortcuts';

// 模型密钥跟随完整服务路径。URL 统一主机名、默认端口，末尾斜杠与请求拼接规则一致。
export function modelEndpoint(value: string): string {
  try { return new URL(value.trim()).href.replace(/\/+$/, ''); }
  catch { return ''; }
}

export const endpointSchema = z.string().trim().url().max(2000).refine(value => {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return !url.username && !url.password && !url.href.includes('?') && !url.href.includes('#') &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
}, '服务地址须使用 HTTPS；本机服务可使用 HTTP，地址中不能包含账号、参数或片段');
const accelerator = z.string().refine(key => shortcutChoices.includes(key), '不支持此快捷键');
const profileId = z.union([z.literal('default'), z.string().uuid()]);
export const profileRefSchema = z.object({
  profileId, profileName: z.string().trim().min(1, '请填写方案名称。').max(60).regex(/^[^\r\n]+$/),
});
// 只提取当前方案的字段，复制方案和绑定会话时不带服务地址、凭据和全局设置。
export const profileSchema = profileRefSchema.extend({
  resume: z.string().max(30000), jobDescription: z.string().max(10000),
  answerLanguage: z.enum(['zh', 'en']),
  answerLength: z.enum(['short', 'standard', 'detailed']),
  answerFocus: z.enum(['balanced', 'technical', 'engineering', 'leadership', 'business']),
  customPrompt: z.string().max(4000),
});
export const profileChangeSchema = z.union([
  z.strictObject({ type: z.literal('create'), profile: profileSchema.omit({ profileId: true }).strict() }),
  z.strictObject({ type: z.enum(['select', 'delete']), profileId }),
]);
export const settingsSchema = profileSchema.extend({
  shortcuts: z.object({
    answer: accelerator, toggle: accelerator, previous: accelerator, next: accelerator, latest: accelerator,
  }).refine(keys => new Set(Object.values(keys)).size === 5, '快捷键不能重复，请选择不同的组合。').optional(),
  baseUrl: endpointSchema, model: z.string().trim().min(1).max(120),
  asrProvider: z.enum(['aliyun', 'deepgram']),
  asrAppKey: z.string().trim().max(256).optional(),
  asrModel: z.string().trim().min(1).max(80), asrLanguage: z.enum(['zh-CN', 'en-US', 'multi']),
  autoAnswer: z.boolean(),
  llmApiKey: z.string().trim().max(4096).optional(), asrApiKey: z.string().trim().max(4096).optional(),
});
// 自动保存只接受普通偏好，任何服务地址、密钥和个人资料都不能从这个入口写入。
export const preferencesSchema = settingsSchema.pick({
  answerLanguage: true, autoAnswer: true, asrLanguage: true, shortcuts: true,
}).partial().strict();
export const sourceSchema = z.enum(['system', 'mic']);
export const idSchema = z.string().uuid();
export const answerSchema = z.object({
  question: z.string().trim().max(8000),
  enqueue: z.boolean().optional(),
  sessionId: idSchema.optional(),
  transcriptIds: z.array(idSchema).min(1).max(100).optional(),
  image: z.string().max(8_000_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/).optional(),
}).refine(x => x.question.length > 0 || !!x.image || !!x.transcriptIds?.length, '请输入问题、选择转写或添加截图');
