import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import styles from './App.module.css';

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className={styles.markdown}><ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    // Model output cannot navigate this privileged renderer or fetch remote images.
    a: ({ children }) => <span className={styles.linkText}>{children}</span>,
    img: ({ alt }) => <span>{alt ? `[图片：${alt}]` : '[图片]'}</span>,
  }}>{text}</ReactMarkdown></div>;
});
