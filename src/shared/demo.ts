import type { InterviewSession } from './types';

export function createDemoSession(): InterviewSession {
  const now = Date.now();
  return {
    id: crypto.randomUUID(), title: '演示 · 项目经验与技术追问', startedAt: now - 185000, endedAt: now, demo: true,
    transcripts: [
      { id: crypto.randomUUID(), source: 'system', at: now - 180000, text: '我们先从你最近的项目聊起。能介绍一下你负责的部分，以及遇到的主要挑战吗？' },
      { id: crypto.randomUUID(), source: 'mic', at: now - 140000, text: '我主要负责服务端的订单模块。项目里比较大的挑战，是高峰期的接口延迟和重复请求问题。' },
      { id: crypto.randomUUID(), source: 'system', at: now - 85000, text: '如果客户端超时重试，你会怎样保证订单接口的幂等性？数据库和缓存分别承担什么职责？' },
    ],
    answers: [{
      id: crypto.randomUUID(), question: '如何保证订单接口的幂等性？', at: now - 80000, status: 'complete',
      text: '## 先给出结论\n以业务唯一键和数据库唯一约束作为最终防线，缓存用于减少重复请求带来的开销。\n\n### 1. 定义一次业务操作\n客户端为同一次下单生成稳定的 `idempotency_key`，超时重试时复用这个键。\n\n### 2. 数据库保证一致性\n在同一事务中写入订单与幂等记录，对业务键建立唯一索引。并发请求发生冲突时，读取并返回已有结果。\n\n### 3. 缓存提升效率\nRedis 可以快速返回已完成的结果，但缓存过期或故障时，仍由数据库保证不重复创建。\n\n**可以补充的追问：**处理中状态如何返回、幂等键如何绑定用户、支付回调如何去重。\n\n> 这是预置演示内容，没有调用模型或录制音频。',
    }],
  };
}
