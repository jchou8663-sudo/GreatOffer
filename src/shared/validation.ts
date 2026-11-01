import { z } from 'zod';

export const endpointSchema = z.string().trim().url().max(2000).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
}, '服务地址须使用 HTTPS；本机服务可使用 HTTP，地址中不能包含账号、参数或片段');
export const settingsSchema = z.object({
  baseUrl: endpointSchema, model: z.string().trim().min(1).max(120),
  asrModel: z.string().trim().min(1).max(80), asrLanguage: z.enum(['zh-CN', 'en-US', 'multi']),
  answerLanguage: z.enum(['zh', 'en']), autoAnswer: z.boolean(),
  resume: z.string().max(30000), jobDescription: z.string().max(10000),
  llmApiKey: z.string().trim().max(4096).optional(), asrApiKey: z.string().trim().max(4096).optional(),
});
export const sourceSchema = z.enum(['system', 'mic']);
export const idSchema = z.string().uuid();
export const answerSchema = z.object({
  question: z.string().trim().max(8000),
  image: z.string().max(8_000_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/).optional(),
}).refine(x => x.question.length > 0 || !!x.image, '请输入问题或添加截图');
