import type { InterviewSession } from './types';

export function createDemoSession(): InterviewSession {
  const now = Date.now();
  const questionId = crypto.randomUUID();
  return {
    id: crypto.randomUUID(), title: '演示 · 项目经验与技术追问', startedAt: now - 185000, endedAt: now, demo: true,
    transcripts: [
      { id: crypto.randomUUID(), source: 'system', at: now - 180000, text: '我们先从你最近的项目聊起。能介绍一下你负责的部分，以及遇到的主要挑战吗？' },
      { id: crypto.randomUUID(), source: 'mic', at: now - 140000, text: '我主要负责服务端的订单模块。项目里比较大的挑战，是高峰期的接口延迟和重复请求问题。' },
      { id: questionId, source: 'system', at: now - 85000, text: '如果客户端超时重试，你会怎样保证订单接口的幂等性？数据库和缓存分别承担什么职责？' },
    ],
    answers: [{
      id: crypto.randomUUID(), question: '如何保证订单接口的幂等性？', at: now - 80000, transcriptIds: [questionId], status: 'complete',
      text: `幂等键 · 唯一索引 · 缓存

我会让数据库保证同一笔订单只创建一次，再用缓存减少重复查询。

比如用户下单后没收到响应，客户端重试时会带上原来的幂等键。数据库里这个键有唯一索引，哪怕两次请求同时到达，也只有一次能创建成功。另一次就查出已经创建的订单，返回同一个订单号。

如果这笔订单的结果已经在 Redis 里，就可以直接返回。即使缓存过期了，数据库的唯一约束也还在。`,
    }],
  };
}
