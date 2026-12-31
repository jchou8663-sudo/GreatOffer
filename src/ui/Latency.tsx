import { useRef } from 'react';
import { ChartNoAxesColumn, X } from 'lucide-react';
import type { Answer, Latency } from '../shared/types';
import styles from './App.module.css';

const stages = [
  ['asrMs', '转写'], ['queueMs', '排队'], ['firstTokenMs', '模型首字'],
  ['totalMs', '生成'], ['manualFirstMs', '手动到首字'], ['endToFirstMs', '词尾到首字'],
] as const;

export function AnswerLatency({ metrics }: { metrics: Latency }) {
  return <p className={styles.metrics}>{stages.map(([key, label]) => Number.isFinite(metrics[key]) &&
    <span key={key}>{label} {metrics[key]} ms</span>)}</p>;
}

export function SessionLatency({ answers }: { answers: Answer[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const complete = answers.filter(answer => answer.status === 'complete' && answer.metrics);
  if (!complete.length) return null;
  return <>
    <button title="本场耗时统计" aria-label="本场耗时统计" className={styles.iconButton}
      onClick={() => dialog.current?.showModal()}><ChartNoAxesColumn size={17} /></button>
    <dialog className={styles.timings} ref={dialog} aria-labelledby="latency-title">
      <header><h2 id="latency-title">本场耗时统计</h2>
        <button aria-label="关闭耗时统计" className={styles.iconButton} onClick={() => dialog.current?.close()}><X size={16} /></button>
      </header>
      <p>仅统计完整回答，单位为毫秒。P95 表示至少 95% 的样本耗时不超过该值。</p>
      <table>
        <thead><tr><th>阶段</th><th>样本数</th><th>中位数</th><th>P95</th></tr></thead>
        <tbody>{stages.map(([key, label]) => {
          const values = complete.map(a => a.metrics?.[key]).filter((v): v is number => Number.isFinite(v)).sort((a, b) => a - b);
          const n = values.length;
          if (!n) return null;
          const median = (values[Math.floor(n / 2)] + values[Math.floor((n - 1) / 2)]) / 2;
          return <tr key={key}><th>{label}</th><td>{n}</td><td>{median}</td><td>{values[Math.ceil(n * .95) - 1]}</td></tr>;
        })}</tbody>
      </table>
      <p>转写从末词结束算到文字确认。词尾到首字包含断句、排队和等待提问的时间。缺少词尾时间时不估算。</p>
    </dialog>
  </>;
}
