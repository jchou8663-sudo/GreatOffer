import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuestionDetector } from '../electron/core/questions';
import { buildMessages, isQuestion, streamAnswer, TruncatedAnswerError } from '../electron/core/llm';
import { DEFAULT_SETTINGS, type InterviewSession } from '../src/shared/types';

// 手写的面试对话回归集。每条都是单独的已确认转写；不代表真实录音的识别准确率。
const prompts = [
  '为什么', '举个例子', '展开讲讲', '再详细说说', '那奇异点呢？',
  '谈一谈你的工作经历', '请做个自我介绍', '说一下你最近的项目', '介绍一下你负责的部分', '能讲讲你的优势吗',
  '如何保证接口幂等', '为什么选 Redis？', '你们怎么做灰度发布', '如何定位内存泄漏', '你了解多少种排序方法',
  '请设计一个高可用服务', '手写一个二分查找', '说说 TCP 和 UDP 的区别', '对比一下这两种方案', '解释一下什么是死锁',
  '这个结论成立吗', '还有呢', '你遇到过哪些挑战', '你能不能从成本角度分析', '举一个失败的案例',
  '那你会怎么改', '你处理过的最大规模有多大', '能详细说说原因么', '实际延迟是多少', '如果服务挂了怎么办',
  'Why', 'Can you elaborate', 'Give me an example', 'What about latency', 'How would you scale this service',
  'Tell me about yourself', 'Walk me through a recent project', 'Describe a difficult decision', 'Design a rate limiter', 'What went wrong?',
  '如果上下游消息都到了，但顺序颠倒，你准备怎么处理', '那热点键呢？', '说一个你亲手定位过的内存泄漏案例',
  '你们的限流阈值是根据什么定的', '再展开讲讲刚才提到的写放大', '假设线上只能停机十秒钟，给我一个迁移方案',
  '对比一下悲观锁和乐观锁的适用场景', '为什么不用现成的消息中间件', '这部分是你做的，还是你们团队其他同学做的', '遇到 CAN 总线丢包，第一步查哪儿',
  '能说说最近一次线上回滚的经过吗', '假设内存只有五百兆，怎么对二十个 G 的日志排序', '前面的吞吐量是怎么算出来的',
  '换成多机部署呢', '介绍下你在定位模块里具体做了哪一块', '请比较互斥锁和自旋锁各自的适用场景',
  '漏掉这步校验会发生什么', '为什么不用异步队列', '写一个合并有序链表的函数', '你提到的那个监控指标叫什么名字',
];
const nonPrompts = [
  '我们先介绍一下团队。', '我负责系统设计，做过分库分表。', '我来解释一下', '我们先看一下这份简历', '这部分是我设计的',
  '嗯嗯', '好的', '谢谢你', '稍等一下', '明白了',
  '你好，能听到我说话吗？', '可以看到我的屏幕吗', '你听得到吗', '现在有声音吗？', '我先打开摄像头',
  '我们是做自动化的', '这个岗位主要做系统设计', '下面是项目介绍', '你的简历上写了三年经验', '这个问题我们先放一下',
  '假设有一个订单服务', '如果并发达到十万', '接下来我给一个场景', '我们有两台机器', '你刚才提到了缓存',
  '我会先查日志', '我当时没有想清楚为什么', '我还没想到怎么处理', '我可以解释一下我为什么选择这个方案', '我理解你的问题了',
  'Hi', 'Okay, thanks.', 'Can you hear me?', 'Could you see my screen?', 'Let me introduce our team.',
  'I can explain why.', 'We designed this API.', 'Here is the context.', 'Assume the database is offline.', 'This is how I solved it.',
  '好，我先介绍一下团队', '我们做的是大模型推理系统的设计和优化', '刚才说的这块先不用展开', '稍等一下，我共享个屏幕',
  '这里写的是你们去年的项目经历', '这个问题我们放到下一轮再讨论', '你现在看到的是一个有向无环图',
  '嗯，我明白你的意思了', '我解释一下为什么这个条件不能删掉', '如果有需要，可以用你熟悉的语言写代码',
  '可以听清我说话吗', '那我先介绍一下部门的业务情况', '我们团队目前有十个人', '我知道你用过 MySQL', '这个方案设计得挺完整',
  '明白，继续', '你可以先看一眼屏幕', '现在还剩五分钟', '下面是最后一个问题', '谢谢你的分享',
];

describe('面试提问识别', () => {
  it('分别检查准确率、精确率和召回率，避免只通过偏向单一类别达标', () => {
    const detects = (text: string) => !!new QuestionDetector().push(text, true, 0);
    const missed = prompts.filter(text => !detects(text));
    const extra = nonPrompts.filter(detects);
    const tp = prompts.length - missed.length;
    const tn = nonPrompts.length - extra.length;
    const total = prompts.length + nonPrompts.length;
    const report = { total, tp, tn, missed, extra };
    console.info('手写转写回归集', report);
    expect((tp + tn) / total).toBeGreaterThanOrEqual(0.9);
    expect(tp / (tp + extra.length)).toBeGreaterThanOrEqual(0.9);
    expect(tp / prompts.length).toBeGreaterThanOrEqual(0.9);
  });

  it('保留旧入口，并单独锁定误判及漏判样例', () => {
    for (const text of prompts.slice(0, 6)) expect(isQuestion(text), text).toBe(true);
    for (const text of nonPrompts.slice(0, 2)) expect(isQuestion(text), text).toBe(false);
    expect(isQuestion('怎么保证一致性')).toBe(true);
    expect(isQuestion('嗯嗯')).toBe(false);
  });

  it('合并同一路连续的最终片段，跨两次停顿保留题干，一次停顿只发一次', () => {
    const d = new QuestionDetector();
    expect(d.push('我们先介绍一下团队。', true, 0)).toBeUndefined();
    expect(d.push('假设有一个订单服务，', true, 1000)).toBeUndefined();
    expect(d.push('峰值每秒十万次。', true, 2000)).toBeUndefined();
    expect(d.push('你会怎么', false, 3000)).toBeUndefined();
    expect(d.push('处理流量突增？', false, 4000)).toBeUndefined();
    const question = '假设有一个订单服务，峰值每秒十万次。你会怎么处理流量突增？';
    expect(d.manual()).toBe(question);
    expect(d.push('', true, 5000)).toBe(question);
    expect(d.push('', true, 5500)).toBeUndefined();
    expect(d.push('处理流量突增?', true, 5600)).toBeUndefined();
    expect(d.manual()).toBe(question);
  });

  it('在疑问词后停顿时等待补齐，手动截断保留已确认内容并消费缓冲', () => {
    const d = new QuestionDetector();
    expect(d.push('你会如何', true, 0)).toBeUndefined();
    expect(d.push('保证线程安全', true, 500)).toBe('你会如何保证线程安全');
    d.push('如果所有机器都离线，', true, 1000);
    d.push('你会如何恢复', false, 2000);
    expect(d.cut()).toBe('如果所有机器都离线，你会如何恢复');
    expect(d.push('', true, 2500)).toBeUndefined();
    expect(d.push('你会如何恢复？', true, 2600)).toBeUndefined();
    expect(d.push('下一题怎么做', true, 3000)).toBe('下一题怎么做');
  });

  it('完整的疑问词尾句可以立即回答，长时间无端点不串题', () => {
    const d = new QuestionDetector();
    d.push('你刚才提到吞吐量', false, 0);
    expect(d.push('上线效果如何', true, 20000)).toBe('上线效果如何');
    expect(d.push('你看到日志会怎么做', true, 21000)).toBe('你看到日志会怎么做');
    const longText = '上下文'.repeat(3200) + '请问如何优化';
    expect(d.push(longText, true, 22000)).toBe(longText.slice(-8000));
  });

  it('保留省略追问的原题，可以连续追问，独立问题切换主题', () => {
    const d = new QuestionDetector();
    const first = '如何求逆运动学？';
    expect(d.push(first, true, 0)).toBe(first);
    expect(d.push('那奇异点呢？', true, 5000)).toBe(first + '\n追问：那奇异点呢？');
    expect(d.push('再详细说说', true, 9000)).toBe(first + '\n追问：那奇异点呢？\n追问：再详细说说');
    expect(d.push('换成六轴机械臂呢', true, 9500)).toContain(first);
    expect(d.push('为什么选择新公司', true, 10000)).toBe('为什么选择新公司');
    expect(d.push('为什么', true, 140000)).toBe('为什么');
  });

  it('区分独立来源，过时背景和重置前的问题不进入下一题', () => {
    const system = new QuestionDetector();
    const mic = new QuestionDetector();
    system.push('你刚才提到了缓存，', true, 0);
    mic.push('我负责系统设计，做过分库分表。', true, 500);
    expect(mic.manual()).toBeUndefined();
    expect(system.push('介绍一下你自己', true, 20000)).toBe('介绍一下你自己');
    system.reset();
    expect(system.manual()).toBeUndefined();
    expect(system.push('举个例子', true, 21000)).toBe('举个例子');
  });

  it('短时间忽略重复转写，原题重新提出或技术名词不同仍可回答', () => {
    const d = new QuestionDetector();
    d.push('How would you', false, 0);
    expect(d.push('test this', true, 100)).toBe('How would you test this');
    expect(d.push('how would you test this?', true, 500)).toBeUndefined();
    expect(d.push('How would you test this?', true, 10000)).toBe('How would you test this?');
    expect(d.push('谈谈 C++', true, 11100)).toBe('谈谈 C++');
    expect(d.push('谈谈 C#', true, 11200)).toBe('谈谈 C#');
    expect(d.push('Give me an example', true, 12000)).toContain('谈谈 C#');
  });
});

describe('面试官停顿与续说', () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ['你们是怎么？', '配置 ROS2 的 QoS 的。', '你们是怎么配置 ROS2 的 QoS 的。'],
    ['C++ 里的多态你是如何，', '理解的？', 'C++ 里的多态你是如何理解的？'],
    ['感知建图咋', '做的', '感知建图咋做的'],
    ['为啥用了', '旧框架', '为啥用了旧框架'],
    ['多进程为什么', '比多线程更安全', '多进程为什么比多线程更安全'],
    ['你们是用服务还是', '用话题？', '你们是用服务还是用话题？'],
    ['你们当时', '选的哪套方案。', '你们当时选的哪套方案。'],
  ])('“%s”即使停顿超过一秒也不单独触发', (first, rest, expected) => {
    vi.useFakeTimers();
    const d = new QuestionDetector();
    const delayed = vi.fn();
    expect(d.push(first, true, 0, delayed)).toBeUndefined();
    vi.advanceTimersByTime(1300);
    expect(d.push(rest, true, 1300, delayed)).toBe(expected);
    vi.advanceTimersByTime(1500);
    expect(delayed).not.toHaveBeenCalled();
  });

  it('可能独立成题时仅等待一秒，重复句末信号不重置计时', () => {
    vi.useFakeTimers();
    const d = new QuestionDetector();
    const delayed = vi.fn();
    expect(d.push('如何排查', true, 0, delayed)).toBeUndefined();
    vi.advanceTimersByTime(600);
    expect(d.push('', true, 600, delayed)).toBeUndefined();
    expect(d.push('如何排查。', true, 600, delayed)).toBeUndefined();
    vi.advanceTimersByTime(399);
    expect(delayed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(delayed).toHaveBeenCalledExactlyOnceWith('如何排查');
    expect(d.push('那线上呢？', true, 1100)).toBe('如何排查\n追问：那线上呢？');
  });

  it.each([
    ['为啥', '当时没有采用现成方案'],
    ['雷达和相机怎么做', '时间同步？'],
    ['介绍一下你做过的', '代表性项目。'],
    ['ROS2 用的什么', 'DDS，做过底层开发吗？'],
  ])('“%s”收到续说迹象后等待定稿，合并后撤销超时派发', (first, rest) => {
    vi.useFakeTimers();
    const d = new QuestionDetector();
    const delayed = vi.fn();
    expect(d.push(first, true, 0, delayed)).toBeUndefined();
    vi.advanceTimersByTime(800);
    d.cancelWait();
    vi.advanceTimersByTime(800);
    expect(d.push(rest, true, 1600, delayed)).toBe(first + rest);
    vi.advanceTimersByTime(1100);
    expect(delayed).not.toHaveBeenCalled();
  });

  it('已有原题时“为什么”直接作为追问，不等一秒', () => {
    const d = new QuestionDetector();
    const delayed = vi.fn();
    d.push('如何排序？', true, 0, delayed);
    expect(d.push('为什么', true, 500, delayed)).toBe('如何排序？\n追问：为什么');
  });

  it('收到下一段定稿后等其端点，不把残句或语气词发出去', () => {
    vi.useFakeTimers();
    const d = new QuestionDetector();
    const delayed = vi.fn();
    expect(d.push('介绍一下。', true, 0, delayed)).toBeUndefined();
    expect(d.push('嗯。', true, 100, delayed)).toBeUndefined();
    expect(d.push('你做过的', false, 700, delayed)).toBeUndefined();
    vi.advanceTimersByTime(1700);
    expect(delayed).not.toHaveBeenCalled();
    expect(d.push('项目。', true, 1700)).toBe('介绍一下你做过的项目。');
  });

  it('手动接管、重置和过期均不遗留定时请求', () => {
    vi.useFakeTimers();
    const d = new QuestionDetector();
    const delayed = vi.fn();
    d.push('如何查看', true, 0, delayed);
    expect(d.cut()).toBe('如何查看');
    d.push('如何判断', true, 100, delayed);
    d.reset();
    d.push('你会如何？', true, 200, delayed);
    vi.advanceTimersByTime(16000);
    expect(d.push('如何复现？', true, 16200)).toBe('如何复现？');
    expect(delayed).not.toHaveBeenCalled();
  });

  it('解释性自述跨停顿不触发，真正提问和带场景的完整句立即返回', () => {
    const d = new QuestionDetector();
    expect(d.push('我来解释一下。', true, 0)).toBeUndefined();
    expect(d.push('我们为什么用 ROS2。', true, 500)).toBeUndefined();
    expect(d.push('为啥你们用 ROS1 不用 ROS2', true, 900)).toBe('为啥你们用 ROS1 不用 ROS2');
    expect(d.push('假设现场消息丢了，你准备怎么处理', true, 1000)).toBe('假设现场消息丢了，你准备怎么处理');
    expect(d.push('效果如何？', true, 1200)).toBe('效果如何？');
  });
});

const session = (): InterviewSession => ({ id: 'test', title: 'test', startedAt: 0, transcripts: [], answers: [] });
describe('模型流结束状态与后续上下文', () => {
  afterEach(() => vi.restoreAllMocks());
  function simulate(reason: string, content: string, chunks: string[], done = true) {
    const event = { choices: [{ delta: { content }, finish_reason: reason }] };
    const body = 'data: ' + JSON.stringify(event) + '\n\n' + (done ? 'data: [DONE]\n\n' : '');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(body));
    const chat = { ...DEFAULT_SETTINGS, baseUrl: 'https://model.example/v1' };
    return streamAnswer(chat, 'test-key', session(), { question: '解释一下' }, new AbortController().signal, chunk => chunks.push(chunk));
  }

  it('长度上限保留末帧，不能被 [DONE] 改成已完成', async () => {
    const chunks: string[] = [];
    await expect(simulate('length', '未写完的代码', chunks)).rejects.toBeInstanceOf(TruncatedAnswerError);
    expect(chunks).toEqual(['未写完的代码']);
  });
  it.each(['content_filter', 'tool_calls', 'function_call', 'unknown'])('异常结束 %s 不计为完成', async reason => {
    await expect(simulate(reason, '未完成', [])).rejects.toThrow();
  });
  it('兼容只发 stop 的端点，纯空白拒绝计作回答', async () => {
    await expect(simulate('stop', '好的', [], false)).resolves.toBeUndefined();
    await expect(simulate('stop', '  ', [])).rejects.toThrow('空回答');
  });
  it('明确区分双方转写、模型建议和候选人经历，排除未完成回答', () => {
    const s = session();
    s.transcripts = [
      { id: '1', at: 0, source: 'system', text: '项目里如何调优' },
      { id: '2', at: 1, source: 'mic', text: '我用了索引' },
    ];
    for (const status of ['truncated', 'cancelled', 'error', 'streaming', 'complete'] as const) {
      s.answers.push({ id: status, question: '上题', at: 0, text: status, status });
    }
    const messages = buildMessages(DEFAULT_SETTINGS, s, { question: '然后呢' });
    const refs = String(messages[1].content);
    expect(refs).toContain('系统声音：项目里如何调优');
    expect(refs).toContain('麦克风：我用了索引');
    expect(refs).toContain('模型建议：complete');
    expect(refs).not.toMatch(/truncated|cancelled|error|streaming/);
    expect(messages[0].content).toContain('不能作为个人经历');
    expect(messages.at(-1)?.content).toBe('然后呢');
  });
});

// 额外一组 50 条技术面试标注，以首次评估的两条失误为回归案例。
it('覆盖口语追问、编程任务和共享编辑器确认', () => {
  const [positive, negative] = [
    [
      "请你介绍一下最近做的那套调度系统",
      "这个项目里你具体负责哪一块",
      "当时为什么决定自己做消息重试",
      "能说下你们是怎么发现重复扣款的吗",
      "假设两台机器同时消费到了这条消息，你准备怎么处理",
      "那消息一直发不出去呢",
      "这个地方加锁会不会拖慢其他请求",
      "你刚才说快了一倍，这个数字是怎么测的",
      "如果去掉这一层缓存，影响会有多大",
      "说说你在线上碰到过的一次死锁",
      "你能画一下从下单到支付完成的时序图吗",
      "请写个函数，返回数组中第一个只出现一次的数",
      "能不能不用额外的数组",
      "这段代码的空间复杂度是多少",
      "聊聊你做过的性能优化，挑一个印象最深的就行",
      "这个方案还有哪些风险",
      "要是让你重新来一次，你会改哪几处",
      "能举个从线上日志定位问题的例子吗",
      "Walk me through what happens when a user uploads a file",
      "Why did you go with a relational database here",
      "What if the client retries before the first request finishes?",
      "And how did you test that",
      "Could you sketch the data model for us?",
      "Write a function that merges overlapping time intervals",
      "Is there a way to do this in one pass"
    ],
    [
      "你好，我是今天负责技术面的老周",
      "我这边听你声音有点小",
      "现在能听清我说话吗",
      "我共享一下窗口，你稍等两秒",
      "能看到我这边的代码了吧？",
      "好，那咱们就开始吧",
      "今天大概聊四十分钟",
      "我们这边主要做仓库里的机器人调度",
      "你简历里的第二个项目跟我们现在的业务挺像",
      "刚才那段经历我大概听明白了",
      "我补充一下这个场景的背景",
      "这里的订单号是全局唯一的",
      "先假设每台机器的内存都是八个 G",
      "我刚入职的时候主要负责维护接口",
      "我记得当时是数据库的连接池满了",
      "这也是我们后来把重试放到后台的原因",
      "嗯，对，代码写在右边那个编辑器里就行",
      "时间差不多了，今天我们先聊到这里",
      "Hi, thanks for making the time today",
      "Can you see the shared editor now?",
      "I'll paste the sample input into the chat",
      "Feel free to use whichever language you're comfortable with",
      "We can assume the timestamps are already sorted",
      "That makes sense, I was thinking along the same lines",
      "I think we've covered everything on my list"
    ]
  ];
  const detect = (text: string) => !!new QuestionDetector().push(text, true, 0);
  expect(positive.filter(text => !detect(text))).toEqual([]);
  expect(negative.filter(detect)).toEqual([]);
});
