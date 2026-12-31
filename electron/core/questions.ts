// 只消费 ASR 已确认的文字。端点标记一次停顿，未必代表问题结束。
const QUESTION_LIMIT = 8000;
const CONTEXT_LIMIT = 1200;
const BACKGROUND_MS = 15_000;
const FOLLOW_UP_MS = 120_000;
const DUPLICATE_MS = 4_000;
const CONTINUATION_MS = 1_000;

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
// 识别服务可能给半句话补问号。“你们是如何”仍缺下文，“效果如何”则是完整问题。
const trailing = /[。！？?!，,；;.、…：:\s]+$/;
const incomplete = /(?:(?:^|是|会|要|该|打算|准备|[你您]们?)(?:如何|怎样)|怎么|咋|能否|能不能|可不可以|会不会|你会|请你|比如说|例如|包括|还是|以及|或者|\bhow (?:do|would|can) you|\b(?:if|for example))$/i;
const questionWord = /为什么|为何|为啥|如何|怎么|怎样|咋|什么|啥|哪些|哪(?:[里种个儿一几套款类项块台条]|部分|方面)|有何|何时|谁|多[少久大快长高远]|是否|能否|能不能|可不可以|会不会|有没有|是不是|[吗呢]$|的(?:区别|优缺点|异同)$/;
const politePrefix = /^(?:请|麻烦|能否|能不能|能|可以)?(?:你|您)?(?:给我(?!一?个)|帮我)?(?:再|先|也)?(?:简单|具体|详细|大概)?/;
const prompt = /^(?:做一?个自我介绍|自我介绍|介绍|解释|描述|阐述|比较|对比|分析|谈一?谈|聊一?聊|讲一?讲|说一?说|[说讲]一?[下个]|展开|举(?:一?个|例)|给(?:我|我们|出)?一?个|手写|写(?:一?个|一下|一?段)|设计(?:个|一|下)|实现(?:个|一|下))/;
const english = /^(?:please |so |then |and )?(?:how|why|when|where|which|who|what|can you|could you|would you|do you|did you|have you|is there|are there|tell me|give me|walk me through|explain|describe|compare|design|implement|write|elaborate)\b/i;
const why = /^(?:为什么|为何|为啥|why)$/i;

function needsContinuation(text: string) {
  const body = text.replace(trailing, '');
  if (incomplete.test(body)) return true;
  // 缺少谓语或宾语时，单靠静音不能补全题意。保留独立的“为什么”和“那为什么”。
  return /(?:为什么|为何|为啥)(?:采用了|选择了|选了|用了)$/.test(body)
    || (!/[?？]$/.test(text) && !/^(?:那|那么)(?:为什么|为何|为啥)$/.test(body)
      && /[^，,。！？?!\s](?:为什么|为何|为啥)$/.test(body));
}

// 这些问法既能独立成题，也常有后半句。仅对它们留出短暂续说时间。
function mayContinue(text: string, hasPrevious: boolean) {
  if (/[，,、：:…]$/.test(text)) return true;
  if (/[?？]$/.test(text)) return false;
  const body = text.replace(trailing, '');
  const request = body.replace(politePrefix, '');
  if (why.test(body)) return !hasPrevious;
  if (/(?:和|与|跟|、)[^，,。！？?!]{1,40}(?:怎么|如何|怎样)(?:做|实现|处理|配合)$/.test(body)) return true;
  if (prompt.test(request) && !questionWord.test(request) && /(?:的|一个|一种|一段)$/.test(request)) return true;
  // 前文已经给出场景的“假设…，你准备怎么处理”可以直接回答。
  return /^(?:介绍|解释|描述|分析|对比|比较|说|讲)(?:一下|下)?$/.test(request)
    || /(?:有没有|是不是|是否)$/.test(body)
    || /^(?:[你您]们?)?(?:是|会|要|该|打算|准备)?(?:如何|怎么|怎样|咋)(?:查看|判断|保证|实现|解决|设计|配置|排查|定位|处理|选择|验证|使用)$/.test(body)
    || /(?:用了|选了|基于|通过|(?:用的|选择的|采用的)(?:什么|哪些|啥))$/.test(body);
}

function classify(text: string, explaining = false): 'question' | 'background' | 'ignore' {
  let background = false;
  // “是你做的，还是其他人做的”可能被标点切成两个分句。
  if (!selfReport.test(text.trim()) && /[是选你您][^。！？?!]{1,80}还是/.test(text)) return 'question';
  for (const part of text.split(/(?<=[。！？?!，,；;\n])/)) {
    const clause = part.trim().replace(/[。！？?!，,；;.]+$/, '').trim();
    if (!clause || filler.test(clause) || selfReport.test(clause)) continue;
    if (explaining && /^(?:我们?|咱们)/.test(clause) && !/[?？]/.test(part)) continue;
    if (callCheck.test(clause) && !/为什么|怎么|如何|怎样|what|how/i.test(clause)) continue;
    background = true;
    const body = clause.replace(/^(?:那么|那|嗯|请问|我想问一下|我想知道)\s*/, '');
    if (incomplete.test(body)) continue;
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
  return why.test(body) || /^(?:为什么呢|怎么做|怎么办|然后呢|how so)$/i.test(body)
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
  private held = false;
  private explaining = false;
  private timer?: ReturnType<typeof setTimeout>;

  // 临时转写只能说明对方又开口了，不能拿来拼题或发送。
  cancelWait() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  push(text: string, speechFinal: boolean, at: number, onTimeout?: (question: string) => void): string | undefined {
    const fragment = text.trim().slice(-QUESTION_LIMIT);
    // 同一次停顿可能先后收到 speech_final 与 UtteranceEnd。
    if (!fragment && (!this.pending || this.held)) return;
    if (fragment) {
      const next = key(fragment);
      if (this.held && at - this.lastAt <= DUPLICATE_MS && next === this.tail && this.timer) return;
      this.cancelWait();
      if (at - this.lastAt > BACKGROUND_MS) {
        this.pending = this.background = '';
        this.explaining = false;
      }
      if (this.held && this.pending && filler.test(fragment.replace(trailing, ''))) return;
      // 只修正组题用的断点标点，保留会话里的原始转写。
      if (this.held) {
        this.pending = this.pending.replace(needsContinuation(this.pending) ? trailing : /[。！？?!.…]+$/, '');
        this.held = false;
      }
      this.lastAt = at;
      // 已消费整题后，服务可能再次投递末段文字，或用不同标点重发同一道题。
      if (this.last && !this.pending && !this.background && at - this.last.at <= DUPLICATE_MS &&
        (next === this.last.key || next === this.last.tail)) return;
      this.unsent = undefined;
      if (!this.pending || next !== this.tail) this.pending = join(this.pending, fragment);
      this.tail = next;
    }
    if (!speechFinal || !this.pending) return;
    const utterance = this.pending;
    const kind = classify(utterance, this.explaining);
    // “我来解释一下。我们为什么…”可能被断成两句。只对紧接的一段保留自述提示。
    this.explaining = /^我(?:们)?(?:先|来|先来)?(?:解释|介绍|说明|说)(?:一下|下)$/.test(utterance.replace(trailing, ''));
    if (kind === 'ignore') { this.pending = ''; return; }
    const question = join(this.background, utterance);
    if (this.last && at - this.last.at <= DUPLICATE_MS && this.last.key === key(question)) {
      this.pending = this.background = '';
      return;
    }
    // 明显未说完的半句沿用背景过期时间，不因倒计时结束而单独提问。
    if (needsContinuation(utterance)) {
      this.held = true;
      return;
    }
    if (kind !== 'question' && !isQuestion(question)) {
      this.pending = '';
      this.background = question.slice(-CONTEXT_LIMIT);
      return;
    }
    // 仅自动派发需要倒计时。手动模式下，何时发题由截断或选段决定。
    const hasPrevious = !!this.last && this.lastAt - this.last.at <= FOLLOW_UP_MS;
    if (onTimeout && mayContinue(question, hasPrevious)) {
      this.held = true;
      this.timer = setTimeout(() => {
        this.unsent = this.consume(question);
        onTimeout(this.unsent);
      }, CONTINUATION_MS);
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
    this.cancelWait();
    this.held = this.explaining = false;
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
    this.cancelWait();
    this.held = this.explaining = false;
    const question = this.resolve(text);
    this.last = { question, key: key(text), tail: this.tail, at: this.lastAt };
    this.pending = this.background = '';
    return question;
  }
}
