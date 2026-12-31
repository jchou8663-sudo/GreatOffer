import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamAnswer, TruncatedAnswerError } from '../electron/core/llm';
import { probeService } from '../electron/core/probes';
import { Store } from '../electron/core/store';
import { DEFAULT_SETTINGS, type InterviewSession } from '../src/shared/types';

const session: InterviewSession = { id: 'test', title: '', startedAt: 0, transcripts: [], answers: [] };
const url = 'https://open.bigmodel.cn/api/anthropic';
const text = (value: string) => ({ type: 'content_block_delta', delta: { type: 'text_delta', text: value } });
const stop = (reason = 'end_turn') => [
  { type: 'message_delta', delta: { stop_reason: reason } }, { type: 'message_stop' },
];

function mockStream(...events: { type: string; [key: string]: unknown }[]) {
  const data = events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(data, { headers: { 'Content-Type': 'text/event-stream' } }));
  return () => {
    expect(fetch).toHaveBeenCalledTimes(1);
    return new Request(...fetch.mock.calls[0]);
  };
}

function answer(onChunk: (chunk: string) => void = () => {}, signal = new AbortController().signal) {
  return streamAnswer(DEFAULT_SETTINGS, 'fake-token', session, { question: '如何设计索引？' }, signal, onChunk);
}

describe('智谱 Anthropic Messages', () => {
  afterEach(() => vi.restoreAllMocks());

  it('默认走 GLM-5.2 流式接口，忽略心跳、思考和签名', async () => {
    const request = mockStream(
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '不展示' } },
      { type: 'content_block_delta', delta: { type: 'signature_delta', signature: '隐藏签名' } },
      { type: 'ping' }, text('首先'), text('看查询条件。'), ...stop(),
    );
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const chunks: string[] = [];
    await answer(chunk => chunks.push(chunk));
    expect(chunks).toEqual(['首先', '看查询条件。']);
    expect(timeout).toHaveBeenCalledWith(3_000_000);
    expect(DEFAULT_SETTINGS).toMatchObject({ baseUrl: url, model: 'glm-5.2', llmKeySet: false });
    const req = request();
    expect(req.url).toBe(`${url}/v1/messages`);
    expect(req.method).toBe('POST');
    expect(req.redirect).toBe('error');
    expect(req.headers.get('authorization')).toBe('Bearer fake-token');
    expect(req.headers.get('anthropic-version')).toBe('2023-06-01');
    const body = await req.json();
    expect(body).toMatchObject({ model: 'glm-5.2', stream: true });
    expect(body.max_tokens).toBeGreaterThan(0);
    expect(body.system).toContain('面试');
    expect(body.system).toMatch(/第一行.*关键词.* · .*\n.*口语化回答/);
    expect(body.messages).not.toContainEqual(expect.objectContaining({ role: 'system' }));
    expect(JSON.stringify(body.messages)).toContain('如何设计索引？');
    expect(JSON.stringify(body)).not.toContain('fake-token');
  });

  it('兼容尾斜杠，保留上下文并将截图转为 base64 格式的图片块', async () => {
    const request = mockStream(text('好的'), ...stop());
    await streamAnswer({ ...DEFAULT_SETTINGS, baseUrl: url + '/', resume: '负责订单模块', model: 'vision-test',
      answerLanguage: 'en', answerLength: 'detailed', answerFocus: 'technical', customPrompt: '用锁竞争举例' },
      'fake-token', session, { question: '解释这张图', image: 'data:image/jpeg;base64,YQ==' },
      new AbortController().signal, () => {});
    const req = request();
    expect(req.url).toBe(`${url}/v1/messages`);
    const body = await req.json();
    expect(body.model).toBe('vision-test');
    expect(body.system).toMatch(/用英文[\s\S]*五到八句[\s\S]*关键推导/);
    expect(body.system).not.toMatch(/只说三四句|用锁竞争举例/);
    expect(JSON.stringify(body.messages)).toContain('用锁竞争举例');
    expect(JSON.stringify(body.messages)).toContain('负责订单模块');
    expect(JSON.stringify(body.messages)).toContain('解释这张图');
    expect(body.messages.at(-1).content).toContainEqual({
      type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'YQ==' },
    });
  });

  it('max_tokens 保留部分正文，不能因 message_stop 判为正常完成', async () => {
    mockStream(text('未写完'), ...stop('max_tokens'));
    const chunks: string[] = [];
    await expect(answer(chunk => chunks.push(chunk))).rejects.toBeInstanceOf(TruncatedAnswerError);
    expect(chunks).toEqual(['未写完']);
  });

  it('正文中途断流时拒绝计作完成', async () => {
    mockStream(text('未写完'), { type: 'content_block_stop', index: 0 });
    const chunks: string[] = [];
    await expect(answer(chunk => chunks.push(chunk))).rejects.toThrow();
    expect(chunks).toEqual(['未写完']);
  });

  it('只返回思考内容时拒绝计作回答', async () => {
    mockStream({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '推理' } }, ...stop());
    const onChunk = vi.fn();
    await expect(answer(onChunk)).rejects.toThrow();
    expect(onChunk).not.toHaveBeenCalled();
  });

  it('避免把异常事件当成成功或把服务端回显的密钥传给界面', async () => {
    mockStream(text('部分回答'), { type: 'error', error: { type: 'api_error', message: 'fake-token' } }, ...stop());
    await expect(answer()).rejects.toMatchObject({ message: expect.not.stringContaining('fake-token') });
  });

  it('手动取消会中断底层请求', async () => {
    const controller = new AbortController();
    const request = mockStream(text('部分回答'), ...stop());
    await expect(answer(() => controller.abort(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(request().signal.aborted).toBe(true);
  });

  it('预检使用选中的轻量模型，排除简历和岗位描述', async () => {
    const request = mockStream(text('OK'), ...stop());
    const store = new Store('', { available: () => false, encrypt: () => '', decrypt: () => '' });
    store.settings = { ...DEFAULT_SETTINGS, model: 'glm-5.1-air', resume: '私有简历', jobDescription: '私有岗位', customPrompt: '私有提示' };
    await expect(probeService(store, 'llm')).rejects.toThrow('密钥');
    store.keys.llm = 'fake-token';
    await expect(probeService(store, 'llm')).resolves.toBeGreaterThanOrEqual(0);
    const req = request();
    expect(req.url).toBe(`${url}/v1/messages`);
    const body = await req.json();
    expect(body.model).toBe('glm-5.1-air');
    expect(body.messages).toEqual([{ role: 'user', content: '连接测试，请只回复 OK' }]);
    expect(body.system).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/私有简历|私有岗位|私有提示/);
  });
});
