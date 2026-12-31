import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { runInNewContext } from 'node:vm';
import { Store, exportMarkdown } from '../electron/core/store';
import { Engine } from '../electron/core/engine';
import { readSSE, streamAnswer, buildMessages, isQuestion } from '../electron/core/llm';
import { DeepgramConnection } from '../electron/core/asr';
import { readResume } from '../electron/import-resume';
import { DEFAULT_SETTINGS, DEEPSEEK, type InterviewSession } from '../src/shared/types';
import { answerSchema, endpointSchema } from '../src/shared/validation';
import { pdfFixture } from './pdf-fixture';

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); });
const session = (): InterviewSession => ({ id: randomUUID(), title: '接口幂等性练习', startedAt: Date.now(), transcripts: [], answers: [] });
async function store(encrypted = true) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'interview-test-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const codec = { available: () => encrypted, encrypt: (s: string) => Buffer.from(`encrypted:${s}`).toString('base64'), decrypt: (s: string) => Buffer.from(s, 'base64').toString().replace('encrypted:', '') };
  const result = new Store(directory, codec); await result.init(); return result;
}
const readable = (chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(controller) { chunks.forEach(chunk => controller.enqueue(chunk)); controller.close(); } });

describe('streaming answer protocol', () => {
  it('preserves split UTF-8 characters, CRLF boundaries, comments and multi-line data', async () => {
    const bytes = new TextEncoder().encode(': keepalive\r\ndata: 你\r\ndata: 好\r\n\r\ndata: [DONE]\n\n');
    const events = [];
    for await (const data of readSSE(readable([...bytes].map(b => new Uint8Array([b]))))) events.push(data);
    expect(events).toEqual(['你\n好', '[DONE]']);
  });
  it('sends context and consumes a real HTTP SSE stream', async () => {
    let requestBody: any; let authorization = '';
    const server = createServer(async (req, res) => {
      authorization = req.headers.authorization ?? '';
      let body = ''; for await (const data of req) body += data;
      requestBody = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"先给出"}}]}\r\n\r\n');
      res.end('data: {"choices":[{"delta":{"content":"结论。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    cleanups.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const address = server.address() as { port: number };
    let answer = '';
    await streamAnswer({ ...DEFAULT_SETTINGS, baseUrl: `http://127.0.0.1:${address.port}/v1`, resume: '负责订单模块' }, 'test-key', session(), { question: '如何实现幂等性？' }, new AbortController().signal, chunk => answer += chunk);
    expect(answer).toBe('先给出结论。'); expect(authorization).toBe('Bearer test-key');
    expect(requestBody.messages[0].content).toMatch(/第一行.*关键词.* · .*\n.*口语化回答/);
    expect(requestBody.messages[1].content).toContain('负责订单模块');
    expect(requestBody.messages.at(-1).content).toBe('如何实现幂等性？'); expect(requestBody.stream).toBe(true);
  });
  it('DeepSeek Flash 使用官方模型标识并发送截图，关闭思考只作用于官方 Flash', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response('data: {"choices":[{"delta":{"reasoning_content":"忽略"}}]}\n\ndata: {"choices":[{"delta":{"content":"截图回答"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
    const image = 'data:image/jpeg;base64,YQ==';
    const ask = async (baseUrl: string, model: string) => {
      const chunks: string[] = [];
      await streamAnswer({ ...DEFAULT_SETTINGS, baseUrl, model }, 'fake-token', session(),
        { question: '请分析截图', image }, new AbortController().signal, part => chunks.push(part));
      expect(chunks).toEqual(['截图回答']);
      return new Request(...fetch.mock.calls.at(-1)!);
    };
    const request = await ask(DEEPSEEK.baseUrl + '/', DEEPSEEK.model);
    expect(request.url).toBe('https://api.deepseek.com/chat/completions');
    expect(request.headers.get('authorization')).toBe('Bearer fake-token');
    expect(request.headers.has('anthropic-version')).toBe(false);
    const body = await request.json();
    expect(body).toMatchObject({ model: 'deepseek-flash', stream: true, thinking: { type: 'disabled' } });
    expect(body.messages.at(-1).content).toContainEqual({ type: 'image_url', image_url: { url: image } });
    const gateway = await ask('https://gateway.example/v1', DEEPSEEK.model);
    expect(await gateway.json()).not.toHaveProperty('thinking');
    const other = await ask(DEEPSEEK.baseUrl, 'another-model');
    expect(await other.json()).not.toHaveProperty('thinking');
  });
  it('reports a truncated stream and never marks an empty response complete', async () => {
    const chat = { ...DEFAULT_SETTINGS, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' };
    const encode = (text: string) => new TextEncoder().encode(text);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(readable([encode('data: {"choices":[{"delta":{"content":"部分"}}]}\n\n')])));
    await expect(streamAnswer(chat, 'key', session(), { question: 'test' }, new AbortController().signal, () => {})).rejects.toThrow('意外中断');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(readable([encode('data: [DONE]\n\n')])));
    await expect(streamAnswer(chat, 'key', session(), { question: 'test' }, new AbortController().signal, () => {})).rejects.toThrow('空回答');
  });
  it('does not expose provider error bodies or credential-bearing redirects', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('secret echoed by service', { status: 401 }));
    await expect(streamAnswer(DEFAULT_SETTINGS, 'test-secret', session(), { question: 'test' }, new AbortController().signal, () => {})).rejects.toThrow('模型密钥无效');
    expect(vi.mocked(fetch).mock.calls[0][1]?.redirect).toBe('error');
  });
  it('includes images only in the current request and bounds conversation context', () => {
    const s = session(); s.transcripts = Array.from({ length: 100 }, (_, i) => ({ id: String(i), text: '很长的问题'.repeat(500), source: 'system', at: i }));
    const messages = buildMessages({ ...DEFAULT_SETTINGS, answerLanguage: 'en' }, s, { question: '解题', image: 'data:image/jpeg;base64,YQ==' });
    expect(messages[0].content).toContain('用英文');
    expect(JSON.stringify(messages)).toContain('image_url');
    expect(String(messages[1].content).length).toBeLessThan(13000);
    expect(isQuestion('怎么保证一致性')).toBe(true); expect(isQuestion('嗯嗯')).toBe(false);
  });
});

describe('local persistence and validation', () => {
  it('defaults to Aliyun and respects saved Deepgram settings on restart', async () => {
    const fresh = await store();
    expect(fresh.settings).toMatchObject({ asrProvider: 'aliyun', asrKeySet: false });
    await fresh.saveSettings({ ...fresh.settings, asrProvider: 'deepgram', asrModel: 'nova-2', asrLanguage: 'en-US' });

    const reopened = new Store(fresh.directory, fresh.codec);
    await reopened.init();
    expect(reopened.settings).toMatchObject({ asrProvider: 'deepgram', asrModel: 'nova-2', asrLanguage: 'en-US' });
  });
  it('round-trips encrypted secrets, preserves omitted keys and explicitly removes keys', async () => {
    const s = await store();
    await s.saveSettings({ ...DEFAULT_SETTINGS, llmApiKey: 'very-private-key', asrAppKey: 'test-app', asrApiKey: 'asr-private-key' });
    const disk = await readFile(path.join(s.directory, 'settings.json'), 'utf8');
    expect(disk).not.toContain('very-private-key'); expect(disk).not.toContain('asr-private-key');
    const reopened = new Store(s.directory, s.codec); await reopened.init(); expect(reopened.keys.llm).toBe('very-private-key');
    await reopened.saveSettings({ ...DEFAULT_SETTINGS, resume: '我的项目' }); expect(reopened.keys.llm).toBe('very-private-key');
    await reopened.saveSettings({ ...DEFAULT_SETTINGS, llmApiKey: '' }); expect(reopened.settings.llmKeySet).toBe(false);
  });
  it('keeps secrets only in memory when the system vault is unavailable', async () => {
    const s = await store(false); await s.saveSettings({ ...DEFAULT_SETTINGS, llmApiKey: 'never-on-disk' });
    expect(s.settings.llmKeySet).toBe(true);
    expect(await readFile(path.join(s.directory, 'settings.json'), 'utf8')).not.toContain('never-on-disk');
    const reopened = new Store(s.directory, s.codec); await reopened.init(); expect(reopened.settings.llmKeySet).toBe(false);
  });
  it('serializes atomic session writes and rejects path traversal', async () => {
    const s = await store(); const value = session();
    await Promise.all([s.saveSession(value), s.saveSession({ ...value, title: '最后写入' })]);
    expect((await s.getSession(value.id)).title).toBe('最后写入');
    await expect(s.getSession('../settings')).rejects.toThrow();
    expect(await s.listSessions()).toHaveLength(1);
    await s.deleteSession(value.id); expect(await s.listSessions()).toHaveLength(0);
  });
  it('accepts secure/local endpoints and rejects embedded credentials or malformed images', () => {
    expect(endpointSchema.safeParse('http://127.0.0.1:11434/v1').success).toBe(true);
    for (const url of ['http://example.com/v1', 'https://user:password@example.com', 'https://example.com?key=secret', 'file:///tmp/test']) expect(endpointSchema.safeParse(url).success).toBe(false);
    expect(answerSchema.safeParse({ question: '', image: 'javascript:alert(1)' }).success).toBe(false);
  });
  it('exports readable history without secrets or screenshot bytes', () => {
    const value = session(); value.answers.push({ id: randomUUID(), question: '截图题', text: '思路', status: 'complete', at: Date.now(), hasImage: true });
    const text = exportMarkdown(value); expect(text).toContain('截图未保存'); expect(text).toContain('思路'); expect(text).not.toContain('base64');
  });
});

describe('session lifecycle', () => {
  async function engine() {
    const s = await store(); await s.saveSettings({ ...DEFAULT_SETTINGS, llmApiKey: 'test' });
    const generate: typeof streamAnswer = async (_settings, _key, _session, request, signal, onChunk) => {
      onChunk(`回答：${request.question}`);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 120);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('cancelled', 'AbortError')); }, { once: true });
      });
    };
    const e = new Engine(s, () => {}, generate); await e.init('linux', 'test');
    cleanups.push(() => e.shutdown()); return e;
  }
  it('cancels old generation before switching sessions and persists its partial answer', async () => {
    const e = await engine(); await e.newSession(); const oldId = e.state.session!.id;
    await e.answer({ question: '旧问题' }); await e.newSession();
    expect(e.state.session!.answers).toHaveLength(0);
    const old = await e.store.getSession(oldId); expect(old.answers[0].status).toBe('cancelled'); expect(old.answers[0].text).toContain('旧问题'); expect(old.endedAt).toBeDefined();
  });
  it('only starts the newest simultaneous request and supports cancellation', async () => {
    const e = await engine(); await e.newSession();
    await Promise.all([e.answer({ question: '问题 A' }), e.answer({ question: '问题 B' })]);
    expect(e.state.session!.answers).toHaveLength(1); expect(e.state.session!.answers[0].question).toBe('问题 B');
    await e.cancelAnswer(); expect(e.state.session!.answers[0].status).toBe('cancelled');
  });
  it('keeps the current session active on reselect and loads the flushed version after switching', async () => {
    const e = await engine(); await e.newSession(); const id = e.state.session!.id;
    await e.answer({ question: '新问题' }); await e.openSession(id);
    expect(e.state.session!.answers[0].status).toBe('streaming');
    expect(e.state.session!.endedAt).toBeUndefined();
    await e.newSession(); await e.openSession(id);
    expect(e.state.session!.answers).toHaveLength(1); expect(e.state.session!.endedAt).toBeDefined();
    expect(e.state.session!.answers[0].question).toBe('新问题');
  });
});

describe('audio protocol', () => {
  it.each(['zh-CN', 'multi'])('streams 16 kHz PCM with Nova-3 in %s and drains final text on stop', async language => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await once(server, 'listening');
    cleanups.push(() => new Promise<void>(resolve => { server.clients.forEach(c => c.terminate()); server.close(() => resolve()); }));
    let auth: string | undefined; let params: URLSearchParams | undefined; let receivedBytes = 0;
    server.on('connection', (socket, request) => {
      auth = request.headers.authorization; params = new URL(request.url!, 'http://localhost').searchParams;
      socket.on('message', (data, binary) => {
        if (binary) receivedBytes += (data as Buffer).byteLength;
        else if (JSON.parse(data.toString()).type === 'CloseStream') {
          socket.send(JSON.stringify({ type: 'Results', channel: { alternatives: [{ transcript: '尾部文字' }] }, is_final: true, speech_final: true })); socket.close();
        }
      });
    });
    const results: string[] = []; const errors: string[] = [];
    const connection = new DeepgramConnection(r => results.push(r.text), e => errors.push(e), `ws://127.0.0.1:${(server.address() as { port: number }).port}`);
    await connection.start('test-token', DEFAULT_SETTINGS.asrModel, language);
    connection.send(new ArrayBuffer(3200)); await connection.stop();
    expect(params!.get('model')).toBe('nova-3');
    expect(params!.get('language')).toBe(language);
    expect(auth).toBe('Token test-token'); expect(params!.get('sample_rate')).toBe('16000'); expect(params!.get('encoding')).toBe('linear16');
    expect(receivedBytes).toBe(3200); expect(results).toContain('尾部文字'); expect(errors).toEqual([]);
  });
  it('worklet mixes stereo, clips PCM16 correctly and flushes trailing samples', async () => {
    let Processor: any; const messages: any[] = [];
    class Base { port = { onmessage: undefined as any, postMessage: (data: any) => messages.push(data) }; }
    runInNewContext(await readFile('public/audio-worklet.js', 'utf8'), { AudioWorkletProcessor: Base, registerProcessor: (_name: string, processor: any) => Processor = processor, Int16Array, Math });
    const processor = new Processor();
    processor.process([[new Float32Array(1600).fill(1), new Float32Array(1600).fill(0)]]);
    expect(new Int16Array(messages[0].data)[0]).toBe(16384); expect(messages[0].data.byteLength).toBe(3200);
    processor.process([[new Float32Array([-2, 2, 0])]]); processor.port.onmessage({ data: 'flush' });
    expect([...new Int16Array(messages[1].data)]).toEqual([-32768, 32767, 0]); expect(messages[2].flushed).toBe(true);
  });
});

describe('resume import', () => {
  it('extracts text from a real PDF document', async () => {
    const s = await store(); const file = path.join(s.directory, 'resume.pdf');
    await writeFile(file, pdfFixture());
    expect(await readResume(file)).toContain('Resume order service');
  });
  it('imports UTF-8 text and rejects unsupported or oversized content', async () => {
    const s = await store(); const file = path.join(s.directory, 'resume.md');
    await writeFile(file, '负责订单服务与幂等设计'); expect(await readResume(file)).toContain('订单');
    await writeFile(file, 'a'.repeat(30001)); await expect(readResume(file)).rejects.toThrow('30,000');
    const wrong = path.join(s.directory, 'resume.exe'); await writeFile(wrong, 'test'); await expect(readResume(wrong)).rejects.toThrow('支持 PDF');
  });
});
