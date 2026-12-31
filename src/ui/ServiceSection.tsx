import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Activity, Eye, EyeOff, KeyRound, Save, Server, Volume2 } from 'lucide-react';
import { api, isDesktop } from '../api';
import styles from './App.module.css';
import local from './Settings.module.css';

export type Service = 'llm' | 'asr';

export function SecretInput({ id, value, placeholder, onChange, maxLength = 4096 }: {
  id: string; value: string; placeholder: string; onChange: (value: string) => void; maxLength?: number;
}) {
  const [visible, setVisible] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const filled = !!value;
  useLayoutEffect(() => {
    // 首次输入会显示底部保存栏，使可滚动区域变小。
    if (filled && input.current === document.activeElement) input.current?.scrollIntoView({ block: 'nearest' });
  }, [filled]);
  useEffect(() => { if (!value) setVisible(false); }, [value]);
  return <div className={styles.keyInput} onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setVisible(false);
  }}>
    <KeyRound size={16} />
    <input ref={input} id={id} type={visible ? 'text' : 'password'} autoComplete="new-password" spellCheck={false}
      maxLength={maxLength} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} />
    {value && <button type="button" className={local.reveal} aria-controls={id}
      aria-label={visible ? '隐藏本次输入' : '显示本次输入'} onClick={() => setVisible(!visible)}>
      {visible ? <EyeOff size={17} /> : <Eye size={17} />}
    </button>}
  </div>;
}

export function ServiceSection({ kind, language, configured, dirty, temporary, busy, onSave, children }: {
  kind: Service; configured: boolean; dirty: boolean; temporary: boolean; busy: boolean;
  language?: string; onSave: () => void; children: ReactNode;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const generation = useRef(0);
  const model = kind === 'llm';
  const name = model ? '回答模型' : '语音转写';
  const Icon = model ? Server : Volume2;
  const reason = !isDesktop ? '请在桌面版中测试连接。' : dirty ? '请先保存更改，再测试连接。'
    : !configured ? '请先填写并保存凭据。' : '';
  useEffect(() => {
    // 编辑后不能把上一次请求的结果标在新配置上。
    generation.current++;
    setResult(undefined);
  }, [dirty, configured, language]);
  async function probe() {
    if (testing || reason) return;
    const request = generation.current;
    setTesting(true);
    setResult(undefined);
    try {
      const ms = await api.probe(kind);
      if (request === generation.current) setResult({ ok: true, message: `连接成功 · ${model ? '首字' : '握手'} ${Math.round(ms)} ms` });
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');
      if (request === generation.current) setResult({ ok: false, message });
    } finally { setTesting(false); }
  }
  const status = dirty ? '待保存' : !configured ? '未配置' : result ? (result.ok ? '连接正常' : '连接失败')
    : temporary ? '仅本次有效' : '已保存';
  const tone = dirty ? local.pending : !configured ? styles.statusNeutral : result && !result.ok ? local.failed : styles.statusReady;
  return <section className={styles.formSection} aria-label={name}>
    <div className={styles.sectionHeading}>
      <div>
        <h2><Icon size={18} />{model ? name : '实时语音转写'}</h2>
        <p>{model ? '选择智谱或 DeepSeek 预设，也可填写兼容 OpenAI 的服务地址和模型名称。' : '系统声音和麦克风分别识别。'}</p>
      </div>
      <span className={`${local.badge} ${tone}`} role="status">{status}</span>
    </div>
    {children}
    {temporary && (dirty || configured) && <small className={local.caution}>系统凭据存储不可用，密钥仅本次有效，退出后需重新输入。</small>}
    <div className={local.probe}>
      <div className={local.actions}>
        <button type="button" className={styles.secondary} disabled={testing || !!reason}
          aria-label={'测试' + name + '连接'} onClick={() => void probe()}>
          <Activity size={16} />{testing ? '测试中…' : '测试连接'}
        </button>
        <button type="button" className={dirty ? styles.primary : styles.secondary} disabled={!dirty || busy}
          aria-label={'保存' + name + '配置'} onClick={onSave}><Save size={16} />保存配置</button>
      </div>
      <div>
        <p>{model ? '仅发送固定测试文本。' : '仅验证转写服务握手，不上传音频。'}使用已保存配置发起真实请求，可能产生费用。</p>
        <p role="status" className={reason || !result ? '' : result.ok ? local.success : local.failure}>{reason || result?.message}</p>
      </div>
    </div>
  </section>;
}
