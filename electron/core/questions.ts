// 只消费 ASR 已确认的文字。端点标记一次停顿，未必代表问题结束。
const QUESTION_LIMIT = 8000;
const CONTEXT_LIMIT = 1200;
const BACKGROUND_MS = 15_000;
const FOLLOW_UP_MS = 120_000;
const DUPLICATE_MS = 4_000;

function join(left: string, right: string) {
  if (!left || !right) return left || right;
  const space = /[a-z0-9,.!?]$/i.test(left) && /^[a-z0-9]/i.test(right) ? ' ' : '';
  return (left + space + right).slice(-QUESTION_LIMIT);
}

function key(text: string) {
  // 保留 +、# 等技术名词符号，避免把 C++、C# 和 C 当成同一个问题。
  return text.toLowerCase().replace(/[\s，,。.!！?？、：:；;]/g, '');
}

const filler = /^(?:嗯+|啊+|哦+|好[的吧]?|没问题|明白了?|知道了|可以|谢谢.*|你好|您好|对[的对]*|是的|然后|ok(?:ay)?|right|sure|thank(?:s| you).*|hello|hi|great|got it)$/i;
const callCheck = /^(?:(?:你|您|大家|现在|这边|能|可以)*(?:听[到见得清]|看[到见得清]|(?:有没有|有)?(?:声音|画面))|(?:can|could) you (?:hear me|see (?:me|my screen|(?:the |my )?(?:shared )?(?:editor|screen|window)))\b)/i;
const selfReport = /^(?:那?我(?:们)?(?:当时|之前|先|来|会|能|可以|主要|负责|认为|觉得|做|用|选择|设计|考虑|遇到|的|是|在|理解|解释|介绍|还没|没想)|(?:i|we)\b)/i;
// “你会如何…”要等下半句，和“实际效果如何”分开处理。
const incomplete = /(?:(?:^|会|要|该|打算|准备|[你您]们?)(?:如何|怎么|怎样)|能否|能不能|可不可以|会不会|你会|请你|比如说|例如|包括|\bhow (?:do|would|can) you|\b(?:if|for example))$/i;
const questionWord = /为什么|为何|如何|怎么|怎样|什么|哪些|哪[里种个儿一几]|有何|何时|谁|多[少久大快长高远]|是否|能否|能不能|可不可以|会不会|有没有|是不是|[吗呢]$|的(?:区别|优缺点|异同)$/;
const politePrefix = /^(?:请|麻烦|能否|能不能|能|可以)?(?:你|您)?(?:给我(?!一?个)|帮我)?(?:再|先|也)?(?:简单|具体|详细|大概)?/;
const prompt = /^(?:做一?个自我介绍|自我介绍|介绍|解释|描述|阐述|比较|对比|分析|谈一?谈|聊一?聊|讲一?讲|说一?说|[说讲]一?[下个]|展开|举(?:一?个|例)|给(?:我|我们|出)?一?个|手写|写(?:一?个|一下|一?段)|设计(?:个|一|下)|实现(?:个|一|下))/;
const english = /^(?:please |so |then |and )?(?:how|why|when|where|which|who|what|can you|could you|would you|do you|did you|have you|is there|are there|tell me|give me|walk me through|explain|describe|compare|design|implement|write|elaborate)\b/i;

function classify(text: string): 'question' | 'background' | 'ignore' {
  let background = false;
  // “是你做的，还是其他人做的”可能被标点切成两个分句。
  if (!selfReport.test(text.trim()) && /[是选你您][^。！？?!]{1,80}还是/.test(text)) return 'question';
  for (const part of text.split(/(?<=[。！？?!，,；;\n])/)) {
    const clause = part.trim().replace(/[。！？?!，,；;.]+$/, '').trim();
    if (!clause || filler.test(clause) || selfReport.test(clause)) continue;
    if (callCheck.test(clause) && !/为什么|怎么|如何|怎样|what|how/i.test(clause)) continue;
    background = true;
    const body = clause.replace(/^(?:那么|那|嗯|请问|我想问一下|我想知道)\s*/, '');
    if (incomplete.test(body) && !/[?？]/.test(part)) continue;
    if (/[?？]/.test(part) || questionWord.test(body) || prompt.test(body.replace(politePrefix, '')) || english.test(body)) return 'question';
  }
  // “我负责…，做过…”的后半句不单独充当下一题背景。含明确提问的其他分句已在上面返回。
  return background && !selfReport.test(text.trim()) ? 'background' : 'ignore';
}

export function isQuestion(text: string): boolean {
  return classify(text) === 'question';
}

// 只给省略了主题的追问附上原题。保留转写原文，不推测没有说过的条件。
function isFollowUp(text: string) {
  const body = text.trim().replace(/[。！？?!.]+$/, '');
  return /^(?:为什么|为何|为什么呢|怎么做|怎么办|然后呢|why|how so)$/i.test(body)
    || /^(?:那.{0,30}呢|再详细|还有|这个|这样|这种|它|(?:如果)?换成|如果是|刚才提到的)/.test(body)
    || /^(?:展开|举(?:一?个|例)|给一?个例|说说$|讲讲$)/.test(body.replace(politePrefix, ''))
    || /^(?:what (?:about|if|else)|why (?:is|was|do) that|and|(?:can you |could you )?(?:give me an example|elaborate|tell me more))\b/i.test(body);
}

export class QuestionDetector {
  private pending = '';
  private background = '';
  private tail = '';
  private unsent?: string;
  private lastAt = 0;
  private last?: { question: string; key: string; tail: string; at: number };

  push(text: string, speechFinal: boolean, at: number): string | undefined {
    const fragment = text.trim().slice(-QUESTION_LIMIT);
    // 同一次停顿可能先后收到 speech_final 与 UtteranceEnd。
    if (!fragment && !this.pending) return;
    if (fragment) {
      if (at - this.lastAt > BACKGROUND_MS) this.pending = this.background = '';
      this.lastAt = at;
      const next = key(fragment);
      // 已消费整题后，服务可能再次投递末段文字，或用不同标点重发同一道题。
      if (this.last && !this.pending && !this.background && at - this.last.at <= DUPLICATE_MS &&
        (next === this.last.key || next === this.last.tail)) return;
      this.unsent = undefined;
      if (!this.pending || next !== this.tail) this.pending = join(this.pending, fragment);
      this.tail = next;
    }
    if (!speechFinal || !this.pending) return;
    const utterance = this.pending;
    this.pending = '';
    const kind = classify(utterance);
    if (kind === 'ignore') return;
    const question = join(this.background, utterance);
    if (this.last && at - this.last.at <= DUPLICATE_MS && this.last.key === key(question)) {
      this.background = '';
      return;
    }
    if (kind !== 'question' && !isQuestion(question)) {
      this.background = question.slice(-CONTEXT_LIMIT);
      return;
    }
    return this.unsent = this.consume(question);
  }

  manual(): string | undefined {
    const text = join(this.background, this.pending);
    return text ? this.resolve(text) : this.last?.question;
  }

  cut(): string | undefined {
    const text = join(this.background, this.pending);
    const question = text ? this.consume(text) : this.unsent;
    this.unsent = undefined;
    return question;
  }

  reset() {
    this.pending = this.background = this.tail = '';
    this.last = this.unsent = undefined;
    this.lastAt = 0;
  }

  private resolve(text: string) {
    if (this.last && this.lastAt - this.last.at <= FOLLOW_UP_MS && isFollowUp(text)) {
      return (this.last.question.slice(-CONTEXT_LIMIT) + '\n追问：' + text).slice(-QUESTION_LIMIT);
    }
    return text;
  }

  private consume(text: string) {
    const question = this.resolve(text);
    this.last = { question, key: key(text), tail: this.tail, at: this.lastAt };
    this.pending = this.background = '';
    return question;
  }
}
