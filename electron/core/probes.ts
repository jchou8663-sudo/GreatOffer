import type { Store } from './store';
import { DEFAULT_PROFILE } from '../../src/shared/types';
import { createASR } from './asr';
import { streamAnswer } from './llm';

// 预检使用独立连接，不复用正在采集的通道，也不读取用户的简历、转写和历史回答。
export async function probeService(store: Store, kind: 'asr' | 'llm', endpoint?: string) {
  const { settings, keys } = store;
  const start = Date.now();
  if (kind === 'asr') {
    let failure: string | undefined;
    const channel = createASR(settings, keys, () => {}, message => { failure = message; }, endpoint);
    try {
      await channel.start();
      const elapsed = Date.now() - start;
      if (failure) throw new Error(failure);
      return elapsed;
    } finally { await channel.stop(); }
  }
  if (!keys.llm) throw new Error('请先保存回答模型密钥');
  let first: number | undefined;
  await streamAnswer({ ...settings, ...DEFAULT_PROFILE }, keys.llm,
    { id: '', title: '', startedAt: start, answers: [], transcripts: [] },
    { question: '连接测试，请只回复 OK' }, AbortSignal.timeout(15000),
    () => { first ??= Date.now() - start; }, 'probe');
  return first ?? (Date.now() - start);
}
