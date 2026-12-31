import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import styles from './App.module.css';

// 从累计原文取首行，分片可以落在关键词、分隔符或换行中间。复制和导出仍用完整原文。
export const AnswerText = memo(function AnswerText({ text, streaming }: { text: string; streaming: boolean }) {
  const content = text.trimStart();
  if (!content) return <Markdown text={streaming ? '正在组织回答…' : '未生成内容'} />;
  const end = content.indexOf('\n');
  const first = (end < 0 ? content : content.slice(0, end)).trim();
  const partial = streaming && end < 0;
  // 首个词到达就显示。旧回答或未遵循格式的输出保留原有 Markdown 渲染。
  if (!first || first.length > 120 || (!partial && !first.includes(' · '))) {
    return <Markdown text={text} />;
  }
  const body = end < 0 ? '' : content.slice(end + 1);
  return <>
    <div className={styles.keywords} aria-label="回答关键词">{first}</div>
    {body && <Markdown text={body} />}
  </>;
});

function Markdown({ text }: { text: string }) {
  return <div className={styles.markdown}><ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    // Model output cannot navigate this privileged renderer or fetch remote images.
    a: ({ children }) => <span className={styles.linkText}>{children}</span>,
    img: ({ alt }) => <span>{alt ? `[图片：${alt}]` : '[图片]'}</span>,
  }}>{text}</ReactMarkdown></div>;
}
