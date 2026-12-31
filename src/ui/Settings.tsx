import { useEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { Activity, Check, FileUp, KeyRound, LockKeyhole, Save, Server, Volume2 } from 'lucide-react';
import { api, isDesktop } from '../api';
import { modelEndpoint, settingsSchema } from '../shared/validation';
import { DEFAULT_SETTINGS, ZHIPU, type SettingsInput, type Snapshot } from '../shared/types';
import { ShortcutSettings } from './ShortcutSettings';
import styles from './App.module.css';
import local from './Settings.module.css';

export type ContextDraft = Pick<SettingsInput, 'resume' | 'jobDescription'>;
type Service = 'llm' | 'asr';
const fieldSelectors: Record<string, string> = {
  baseUrl: '#base-url', model: '#model', asrModel: '#asr-model',
  llmApiKey: '#llm-key', asrAppKey: '#asr-app-key', asrApiKey: '#asr-token, #asr-key',
  shortcuts: '#key-answer',
};

function focusField(form: HTMLFormElement | null, selector?: string) {
  if (!selector) return;
  const field = form?.querySelector<HTMLElement>(selector);
  field?.focus({ preventScroll: true });
  field?.scrollIntoView({ block: 'center' });
}

interface SettingsProps {
  state: Snapshot;
  contextOnly: boolean;
  target?: Service;
  draft?: ContextDraft;
  setDraft: Dispatch<SetStateAction<ContextDraft | undefined>>;
  font: number;
  setFont: (value: number) => void;
  onError: (error: unknown) => void;
  onSaved: (changed: Service[]) => void;
}

function ServiceProbe({ kind, configured, dirty }: { kind: Service; configured: boolean; dirty: boolean }) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const model = kind === 'llm';
  const reason = !isDesktop ? '请在桌面版中测试连接。' : dirty ? '请先保存更改，再测试连接。'
    : !configured ? '请先填写并保存凭据。' : '';
  async function probe() {
    if (testing || reason) return;
    setTesting(true);
    setResult(undefined);
    try {
      // 只传服务名，主进程从已保存的配置读取凭据。
      const ms = await api.probe(kind);
      setResult({ ok: true, message: `连接成功 · ${model ? '首字' : '握手'} ${Math.round(ms)} ms` });
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');
      setResult({ ok: false, message });
    } finally { setTesting(false); }
  }
  return <div className={local.probe}>
    <button type="button" className={styles.secondary} disabled={testing || !!reason}
      aria-label={model ? '测试回答模型连接' : '测试语音转写连接'} onClick={() => void probe()}>
      <Activity size={16} />{testing ? '测试中…' : '测试连接'}
    </button>
    <div>
      <p>{model ? '仅发送固定测试文本。' : '仅验证转写服务握手，不上传音频。'}使用已保存配置发起真实请求，可能产生费用。</p>
      <p role="status" className={reason || !result ? '' : result.ok ? local.success : local.failure}>{reason || result?.message}</p>
    </div>
  </div>;
}

export function SettingsPage({ state, contextOnly, target, draft, setDraft, font, setFont, onError, onSaved }: SettingsProps) {
  const content = draft ?? state.settings;
  const [form, setForm] = useState<SettingsInput>({ ...state.settings });
  const [llmKey, setLlmKey] = useState('');
  const [asrKey, setAsrKey] = useState('');
  const [asrAppKey, setAsrAppKey] = useState('');
  const [clearLlm, setClearLlm] = useState(false);
  const [clearAsr, setClearAsr] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const formElement = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!target || contextOnly) return;
    focusField(formElement.current, target === 'llm' ? fieldSelectors.llmApiKey : '#asr-app-key, #asr-key');
  }, [target, contextOnly]);
  function editBackground(key: keyof ContextDraft, value: string) {
    // 草稿只交给 App 暂存，切换到其他页面时不落盘，也不参与模型请求。
    setDraft(current => {
      const { resume, jobDescription } = current ?? state.settings;
      const next = { resume, jobDescription, [key]: value };
      return next.resume === state.settings.resume && next.jobDescription === state.settings.jobDescription ? undefined : next;
    });
    setSaved(false);
  }
  const update = <K extends keyof SettingsInput>(key: K, value: SettingsInput[K]) => {
    setForm(f => ({ ...f, [key]: value }));
    setSaved(false);
    if (errors[key]) setErrors(old => { const next = { ...old }; delete next[key]; return next; });
  };
  const changedService = modelEndpoint(form.baseUrl) !== modelEndpoint(state.settings.baseUrl);
  const hasCurrentKey = state.settings.llmKeySet && !changedService;
  const isZhipu = modelEndpoint(form.baseUrl) === ZHIPU.baseUrl;
  const isAliyun = form.asrProvider === 'aliyun';
  const changedAsr = form.asrProvider !== state.settings.asrProvider;
  const hasAsrKey = state.settings.asrKeySet && !changedAsr;
  const llmDirty = !!llmKey || clearLlm || form.baseUrl !== state.settings.baseUrl || form.model !== state.settings.model;
  const asrDirty = !!asrKey || !!asrAppKey || clearAsr || changedAsr ||
    form.asrModel !== state.settings.asrModel || form.asrLanguage !== state.settings.asrLanguage;
  function changeService(value: string) {
    // 用户输入了新密钥之后再改地址时，也不能将输入框里的密钥带到其他服务。
    if (modelEndpoint(value) !== modelEndpoint(form.baseUrl)) {
      setLlmKey('');
      setClearLlm(false);
    }
    update('baseUrl', value);
  }
  function selectZhipu(model: string) {
    changeService(ZHIPU.baseUrl);
    update('model', model);
    setErrors(({ baseUrl, model, ...rest }) => rest);
  }
  function updateAsrCredentials(appKey: string, key: string, clear = false) {
    setAsrAppKey(appKey);
    setAsrKey(key);
    setClearAsr(clear);
    setSaved(false);
    setErrors(({ asrAppKey, asrApiKey, ...rest }) => rest);
  }
  function changeAsrProvider(provider: SettingsInput['asrProvider']) {
    // 两家服务的凭据不可混用，切回原服务时也不恢复未保存的输入。
    updateAsrCredentials('', '');
    update('asrProvider', provider);
    if (provider === 'aliyun' && !form.asrModel.trim()) update('asrModel', state.settings.asrModel);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const appKey = isAliyun && !clearAsr ? asrAppKey.trim() : '';
    const token = clearAsr ? '' : asrKey.trim();
    // 保存接口接收整份设置。另一页的字段取最新已保存值，避免用草稿或打开页面时的旧值覆盖。
    const input = contextOnly ? { ...state.settings, resume: content.resume, jobDescription: content.jobDescription } : {
      ...form,
      resume: state.settings.resume,
      jobDescription: state.settings.jobDescription,
      llmApiKey: clearLlm ? '' : llmKey.trim() || (changedService ? '' : undefined),
      asrApiKey: token || (clearAsr || changedAsr ? '' : undefined),
      ...(appKey ? { asrAppKey: appKey } : {}),
    };
    const parsed = settingsSchema.safeParse(input);
    const issues: Record<string, string> = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map(issue => [String(issue.path[0]), issue.message]));
    if (isAliyun && token && !appKey && !hasAsrKey) issues.asrAppKey = '首次配置请同时填写阿里云 AppKey。';
    if (appKey && !token) issues.asrApiKey = '填写 AppKey 时请同时填写临时 Token。';
    if (!parsed.success || Object.keys(issues).length) {
      setErrors(issues);
      focusField(formElement.current, fieldSelectors[Object.keys(issues)[0]]);
      return;
    }
    if (!contextOnly && state.queue.length) {
      // 与 Engine.saveSettings 一致。关闭自动回答保留手动题，更换服务或删除模型密钥会清空整队。
      const clearAll = changedService || parsed.data.llmApiKey === '';
      const count = clearAll ? state.queue.length : parsed.data.autoAnswer ? 0 : state.queue.filter(item => !item.manual).length;
      const reason = changedService ? '更换模型服务地址' : clearAll ? '移除模型密钥' : '关闭自动回答';
      if (count && !window.confirm(`${reason}将清除 ${count} 个${clearAll ? '' : '自动'}待答问题，是否继续保存？`)) return;
    }
    const changed: Service[] = [];
    if (!contextOnly && llmDirty) changed.push('llm');
    if (!contextOnly && asrDirty) changed.push('asr');
    setErrors({}); setSaving(true);
    try {
      const snapshot = await api.saveSettings(parsed.data);
      if (contextOnly) setDraft(current => current === draft ? undefined : current);
      else {
        setForm({ ...snapshot.settings });
        setLlmKey(''); setAsrKey(''); setAsrAppKey(''); setClearLlm(false); setClearAsr(false);
      }
      setSaved(true); onSaved(changed);
    } catch (error) { onError(error); } finally { setSaving(false); }
  }
  async function importFile() {
    setSaving(true);
    try { const text = await api.importResume(); if (text !== null) editBackground('resume', text); }
    catch (error) { onError(error); } finally { setSaving(false); }
  }
  return <form className={`${styles.settingsPage} ${local.page}`} onSubmit={save} ref={formElement}>
    <div className={`${styles.pageHeading} ${local.heading}`}>
      <div>
        <h1>{contextOnly ? '让回答与你有关' : '连接你的 AI 服务'}</h1>
        <p>{contextOnly ? (draft ? '草稿尚未保存，切换页面会保留，退出应用后丢弃。' : '简历与岗位信息会作为每次回答的参考资料。') : '使用你自己的服务账号，按服务商的实际用量计费。'}</p>
      </div>
      <button className={styles.primary} disabled={saving} type="submit">{saved ? <Check size={16} /> : <Save size={16} />}{saving ? '保存中…' : saved ? '已保存' : '保存设置'}</button>
    </div>
    <fieldset className={local.fields} disabled={saving}>
    {contextOnly ? <>
      <section className={styles.formSection}>
        <div className={styles.sectionHeading}>
          <div><h2>个人简历</h2><p>突出项目职责、技术选择和可核实的成果。</p></div>
          <button type="button" className={styles.secondary} onClick={importFile} disabled={saving}><FileUp size={16} />导入文件</button>
        </div>
        <label htmlFor="resume">简历内容 <span>支持 PDF、DOCX、TXT、MD，最多 10 MB</span></label>
        <textarea id="resume" value={content.resume} maxLength={30000} onChange={e => editBackground('resume', e.target.value)} rows={13}
          placeholder={'粘贴个人经历，或导入简历文件。\n\n例如：负责的项目、承担的职责、采用的方案、可以量化的结果。'} />
        <div className={styles.fieldMeta}>{content.resume.length.toLocaleString()} / 30,000 字符</div>
      </section>
      <section className={styles.formSection}>
        <h2>目标岗位</h2><p>补充岗位要求、面试方向和希望重点练习的内容。</p>
        <label htmlFor="job">岗位描述与练习目标</label>
        <textarea id="job" value={content.jobDescription} onChange={e => editBackground('jobDescription', e.target.value)}
          maxLength={10000} rows={6} placeholder="岗位职责、技术栈、级别，以及你想重点准备的方向…" />
      </section>
      <p className={styles.smallNote}>点击保存后，简历和岗位信息会保存在本机。生成回答时，已保存的内容会发送给你配置的模型服务。</p>
    </> : <>
      <section className={styles.formSection}>
        <div className={styles.sectionHeading}>
          <div><h2><Server size={18} />回答模型</h2><p>选择智谱预设，或填写兼容 OpenAI 的服务地址和模型名称。</p></div>
          <span className={hasCurrentKey && !llmDirty ? styles.statusReady : styles.statusNeutral}>
            {llmDirty ? '待保存' : hasCurrentKey ? '密钥已配置' : '待配置'}
          </span>
        </div>
        <div className={styles.modelPresets} role="group" aria-label="智谱预设">
          {[ZHIPU.model, ZHIPU.lightModel].map(model => <button key={model} type="button" className={styles.secondary}
            aria-pressed={isZhipu && form.model === model} onClick={() => selectZhipu(model)}>
            {model} · {model === ZHIPU.model ? '默认' : '轻量'}
          </button>)}
        </div>
        <div className={styles.formGrid}>
          <div>
            <label htmlFor="base-url">API 服务地址</label>
            <input id="base-url" type="url" required value={form.baseUrl} onChange={e => changeService(e.target.value)} placeholder={ZHIPU.baseUrl} />
            {errors.baseUrl && <p className={styles.fieldError} role="alert">{errors.baseUrl}</p>}
            <small>{isZhipu ? '智谱 Anthropic Messages · 自动追加 /v1/messages' : 'Chat Completions · 自动追加 /chat/completions'}</small>
          </div>
          <div>
            <label htmlFor="model">模型名称</label>
            <input id="model" required maxLength={120} value={form.model} onChange={e => update('model', e.target.value)} placeholder={ZHIPU.model} />
            {errors.model && <p className={styles.fieldError} role="alert">{errors.model}</p>}
            <small>截图提问需要所选模型支持图片输入。</small>
          </div>
        </div>
        {changedService && state.settings.llmKeySet && <p className={styles.fieldError} role="status">服务地址已变更。请填写新服务的密钥，留空保存将清除旧密钥。</p>}
        <label htmlFor="llm-key">API 密钥</label><div className={styles.keyInput}><KeyRound size={16} /><input id="llm-key" type="password" autoComplete="new-password" value={llmKey} maxLength={4096} onChange={e => { setLlmKey(e.target.value); setClearLlm(false); setSaved(false); }} placeholder={hasCurrentKey ? '已配置，留空保留现有密钥' : '输入模型服务的 API Key'} /></div>
        {hasCurrentKey && <label className={styles.checkLabel}><input type="checkbox" checked={clearLlm} onChange={e => { setClearLlm(e.target.checked); setSaved(false); }} />保存时移除现有模型密钥</label>}
        <ServiceProbe key={llmDirty ? 'llm-draft' : 'llm'} kind="llm" configured={hasCurrentKey} dirty={llmDirty} />
      </section>
      <section className={styles.formSection}>
        <div className={styles.sectionHeading}>
          <div><h2><Volume2 size={18} />实时语音转写</h2><p>系统声音和麦克风分别识别。</p></div>
          <span className={hasAsrKey && !asrDirty ? styles.statusReady : styles.statusNeutral}>
            {asrDirty ? '待保存' : hasAsrKey ? '凭据已配置' : '待配置'}
          </span>
        </div>
        <label htmlFor="asr-provider">转写服务</label>
        <select id="asr-provider" value={form.asrProvider} disabled={!!state.captureMode || saving}
          onChange={e => changeAsrProvider(e.target.value as SettingsInput['asrProvider'])}>
          <option value="aliyun">阿里云实时语音识别（NLS）</option>
          <option value="deepgram">Deepgram</option>
        </select>
        {state.captureMode && <small>请先暂停采集，再切换转写服务。</small>}
        {changedAsr && state.settings.asrKeySet && <p className={styles.fieldError} role="status">转写服务已变更。保存后将清除旧服务凭据，留空则需稍后配置新服务。</p>}
        {isAliyun ? <>
          <small>在阿里云智能语音交互控制台的项目中选择 16 kHz 模型和识别语言。</small>
          <div className={styles.formGrid}>
            <div>
              <label htmlFor="asr-app-key">阿里云 AppKey</label>
              <div className={styles.keyInput}><KeyRound size={16} /><input id="asr-app-key" type="password" autoComplete="new-password"
                maxLength={256} value={asrAppKey} onChange={e => updateAsrCredentials(e.target.value, asrKey)}
                placeholder={hasAsrKey ? '留空保留原项目' : '输入项目 AppKey'} /></div>
              {errors.asrAppKey && <p className={styles.fieldError} role="alert">{errors.asrAppKey}</p>}
            </div>
            <div>
              <label htmlFor="asr-token">阿里云临时 Token</label>
              <div className={styles.keyInput}><KeyRound size={16} /><input id="asr-token" type="password" autoComplete="new-password"
                maxLength={4096} value={asrKey} onChange={e => updateAsrCredentials(asrAppKey, e.target.value)}
                placeholder={hasAsrKey ? '留空保留现有 Token' : '输入临时 Token'} /></div>
              {errors.asrApiKey && <p className={styles.fieldError} role="alert">{errors.asrApiKey}</p>}
              <small>Token 过期后只需更新此项。请勿填写 AccessKey Secret。</small>
            </div>
          </div>
        </> : <>
          <div className={styles.formGrid}>
            <div>
              <label htmlFor="asr-model">转写模型</label>
              <input id="asr-model" required value={form.asrModel} maxLength={80} onChange={e => update('asrModel', e.target.value)} />
              {errors.asrModel && <p className={styles.fieldError} role="alert">{errors.asrModel}</p>}
              <small>默认模型为 {DEFAULT_SETTINGS.asrModel}。</small>
            </div>
            <div>
              <label htmlFor="asr-language">识别语言</label>
              <select id="asr-language" value={form.asrLanguage} onChange={e => update('asrLanguage', e.target.value)}>
                <option value="zh-CN">中文普通话</option>
                <option value="en-US">英语</option>
                <option value="multi">多语言（需模型支持）</option>
              </select>
              <small>默认识别中文普通话。使用 Nova-3 转写中英混说时可选「多语言」。</small>
            </div>
          </div>
          <label htmlFor="asr-key">Deepgram API 密钥</label>
          <div className={styles.keyInput}><KeyRound size={16} /><input id="asr-key" type="password" autoComplete="new-password"
            maxLength={4096} value={asrKey} onChange={e => updateAsrCredentials('', e.target.value)}
            placeholder={hasAsrKey ? '已配置，留空保留现有密钥' : '输入 Deepgram API Key'} /></div>
        </>}
        {hasAsrKey && <label className={styles.checkLabel}><input type="checkbox" checked={clearAsr}
          onChange={e => updateAsrCredentials('', '', e.target.checked)} />保存时移除现有转写凭据</label>}
        <ServiceProbe key={asrDirty ? 'asr-draft' : 'asr'} kind="asr" configured={hasAsrKey} dirty={asrDirty} />
      </section>
      <section className={styles.formSection}>
        <h2>回答偏好</h2>
        <div className={styles.formGrid}>
          <div>
            <label htmlFor="answer-language">回答语言</label>
            <select id="answer-language" value={form.answerLanguage} onChange={e => update('answerLanguage', e.target.value as 'zh' | 'en')}>
              <option value="zh">中文</option><option value="en">English</option>
            </select>
          </div>
          <div>
            <label className={styles.checkLabel}><input type="checkbox" checked={form.autoAnswer}
              onChange={e => update('autoAnswer', e.target.checked)} />检测到问题时自动生成回答</label>
            <small>使用停顿和问句关键词判断。默认关闭，双路采集时仅响应系统声音。</small>
          </div>
        </div>
        <div className={local.fontSize}>
          <label htmlFor="reading-size">工作台字号</label>
          <input id="reading-size" type="range" min={14} max={24} step={1} value={font}
            aria-valuetext={font + ' 像素'} onChange={e => setFont(e.target.valueAsNumber)} />
          <output htmlFor="reading-size">{font} px</output>
          <button type="button" className={styles.textButton} disabled={font === 16} onClick={() => setFont(16)}>恢复默认</button>
        </div>
        <p className={local.sample} style={{ fontSize: font }}>实时转写和参考回答的文字大小会立即更新。</p>
      </section>
      <ShortcutSettings form={form} update={update} state={state} />
      {errors.shortcuts && <p className={styles.fieldError} role="alert">{errors.shortcuts}</p>}
      <p className={styles.smallNote}><LockKeyhole size={15} />{state.secretStorage === 'encrypted' ? '密钥使用系统凭据加密，界面不会读取已保存的密钥。' : '当前系统没有可用的安全凭据存储。密钥仅在本次运行中保留，退出后需重新输入。'}</p>
    </>}
    </fieldset>
  </form>;
}
