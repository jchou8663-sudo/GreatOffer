import { useState, type FormEvent } from 'react';
import { Check, FileUp, KeyRound, LockKeyhole, Save, Server, Volume2 } from 'lucide-react';
import { api } from '../api';
import { modelEndpoint, settingsSchema } from '../shared/validation';
import { DEFAULT_SETTINGS, ZHIPU, type SettingsInput, type Snapshot } from '../shared/types';
import styles from './App.module.css';

export function SettingsPage({ state, contextOnly, onError, onSaved }: { state: Snapshot; contextOnly: boolean; onError: (error: unknown) => void; onSaved: () => void }) {
  const [form, setForm] = useState<SettingsInput>({ ...state.settings });
  const [llmKey, setLlmKey] = useState('');
  const [asrKey, setAsrKey] = useState('');
  const [asrAppKey, setAsrAppKey] = useState('');
  const [clearLlm, setClearLlm] = useState(false);
  const [clearAsr, setClearAsr] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const update = <K extends keyof SettingsInput>(key: K, value: SettingsInput[K]) => { setForm(f => ({ ...f, [key]: value })); setSaved(false); };
  const changedService = modelEndpoint(form.baseUrl) !== modelEndpoint(state.settings.baseUrl);
  const hasCurrentKey = state.settings.llmKeySet && !changedService;
  const isZhipu = modelEndpoint(form.baseUrl) === ZHIPU.baseUrl;
  const isAliyun = form.asrProvider === 'aliyun';
  const changedAsr = form.asrProvider !== state.settings.asrProvider;
  const hasAsrKey = state.settings.asrKeySet && !changedAsr;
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
    const appKey = isAliyun && !clearAsr ? asrAppKey.trim() : '';
    const token = clearAsr ? '' : asrKey.trim();
    const input = {
      ...form,
      llmApiKey: clearLlm ? '' : llmKey.trim() || (changedService ? '' : undefined),
      asrApiKey: token || (clearAsr || changedAsr ? '' : undefined),
      ...(appKey ? { asrAppKey: appKey } : {}),
    };
    const parsed = settingsSchema.safeParse(input);
    const issues: Record<string, string> = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map(issue => [String(issue.path[0]), issue.message]));
    if (isAliyun && token && !appKey && !hasAsrKey) issues.asrAppKey = '首次配置请同时填写阿里云 AppKey。';
    if (appKey && !token) issues.asrApiKey = '填写 AppKey 时请同时填写临时 Token。';
    if (!parsed.success || Object.keys(issues).length) { setErrors(issues); return; }
    setErrors({}); setSaving(true);
    try { await api.saveSettings(parsed.data); setLlmKey(''); setAsrKey(''); setAsrAppKey(''); setClearLlm(false); setClearAsr(false); setSaved(true); onSaved(); }
    catch (error) { onError(error); } finally { setSaving(false); }
  }
  async function importFile() {
    setSaving(true);
    try { const text = await api.importResume(); if (text !== null) update('resume', text); }
    catch (error) { onError(error); } finally { setSaving(false); }
  }
  return <form className={styles.settingsPage} onSubmit={save}>
    <div className={styles.pageHeading}><div><span className={styles.eyebrow}>{contextOnly ? 'PERSONAL CONTEXT' : 'CONNECTIONS'}</span><h1>{contextOnly ? '让回答与你有关' : '连接你的 AI 服务'}</h1><p>{contextOnly ? '简历与岗位信息会作为每次回答的参考资料。' : '使用你自己的服务账号，按服务商的实际用量计费。'}</p></div>
      <button className={styles.primary} disabled={saving} type="submit">{saved ? <Check size={16} /> : <Save size={16} />}{saving ? '保存中…' : saved ? '已保存' : '保存设置'}</button>
    </div>
    {contextOnly ? <>
      <section className={styles.formSection}><div className={styles.sectionHeading}><div><h2>个人简历</h2><p>突出项目职责、技术选择和可核实的成果。</p></div><button type="button" className={styles.secondary} onClick={importFile} disabled={saving}><FileUp size={16} />导入文件</button></div>
        <label htmlFor="resume">简历内容 <span>支持 PDF、DOCX、TXT、MD，最多 10 MB</span></label>
        <textarea id="resume" value={form.resume} maxLength={30000} onChange={e => update('resume', e.target.value)} rows={13} placeholder="粘贴个人经历，或导入简历文件。\n\n例如：负责的项目、承担的职责、采用的方案、可以量化的结果。" />
        <div className={styles.fieldMeta}>{form.resume.length.toLocaleString()} / 30,000 字符</div>
      </section>
      <section className={styles.formSection}><h2>目标岗位</h2><p>补充岗位要求、面试方向和希望重点练习的内容。</p><label htmlFor="job">岗位描述与练习目标</label><textarea id="job" value={form.jobDescription} onChange={e => update('jobDescription', e.target.value)} maxLength={10000} rows={6} placeholder="岗位职责、技术栈、级别，以及你想重点准备的方向…" /></section>
      <p className={styles.smallNote}>内容保存在本机；生成回答时会发送给你配置的模型服务。导入后请检查文本并点击保存。</p>
    </> : <>
      <section className={styles.formSection}><div className={styles.sectionHeading}><div><h2><Server size={18} />回答模型</h2><p>选择智谱预设，或填写兼容 OpenAI 的服务地址和模型名称。</p></div><span className={hasCurrentKey ? styles.statusReady : styles.statusNeutral}>{hasCurrentKey ? '密钥已配置' : '待配置'}</span></div>
        <div className={styles.modelPresets} role="group" aria-label="智谱预设">
          {[ZHIPU.model, ZHIPU.lightModel].map(model => <button key={model} type="button" className={styles.secondary}
            aria-pressed={isZhipu && form.model === model} onClick={() => selectZhipu(model)}>
            {model} · {model === ZHIPU.model ? '默认' : '轻量'}
          </button>)}
        </div>
        <div className={styles.formGrid}><div><label htmlFor="base-url">API 服务地址</label><input id="base-url" type="url" required value={form.baseUrl} onChange={e => changeService(e.target.value)} placeholder={ZHIPU.baseUrl} />{errors.baseUrl && <p className={styles.fieldError}>{errors.baseUrl}</p>}<small>{isZhipu ? '智谱 Anthropic Messages · 自动追加 /v1/messages' : 'Chat Completions · 自动追加 /chat/completions'}</small></div>
          <div><label htmlFor="model">模型名称</label><input id="model" required maxLength={120} value={form.model} onChange={e => update('model', e.target.value)} placeholder={ZHIPU.model} />{errors.model && <p className={styles.fieldError}>{errors.model}</p>}<small>截图提问需要所选模型支持图片输入。</small></div></div>
        {changedService && state.settings.llmKeySet && <p className={styles.fieldError} role="status">服务地址已变更。请填写新服务的密钥，留空保存将清除旧密钥。</p>}
        <label htmlFor="llm-key">API 密钥</label><div className={styles.keyInput}><KeyRound size={16} /><input id="llm-key" type="password" autoComplete="new-password" value={llmKey} maxLength={4096} onChange={e => { setLlmKey(e.target.value); setClearLlm(false); setSaved(false); }} placeholder={hasCurrentKey ? '已配置，留空保留现有密钥' : '输入模型服务的 API Key'} /></div>
        {hasCurrentKey && <label className={styles.checkLabel}><input type="checkbox" checked={clearLlm} onChange={e => { setClearLlm(e.target.checked); setSaved(false); }} />保存时移除现有模型密钥</label>}
      </section>
      <section className={styles.formSection}>
        <div className={styles.sectionHeading}>
          <div><h2><Volume2 size={18} />实时语音转写</h2><p>系统声音和麦克风分别识别。</p></div>
          <span className={hasAsrKey ? styles.statusReady : styles.statusNeutral}>{hasAsrKey ? '凭据已配置' : '待配置'}</span>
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
      </section>
      <section className={styles.formSection}><h2>回答偏好</h2><div className={styles.formGrid}><div><label htmlFor="answer-language">回答语言</label><select id="answer-language" value={form.answerLanguage} onChange={e => update('answerLanguage', e.target.value as 'zh' | 'en')}><option value="zh">中文</option><option value="en">English</option></select></div><div><label className={styles.checkLabel}><input type="checkbox" checked={form.autoAnswer} onChange={e => update('autoAnswer', e.target.checked)} />检测到问题时自动生成回答</label><small>使用停顿和问句关键词判断。默认关闭；双路采集时仅响应系统声音。</small></div></div></section>
      <p className={styles.smallNote}><LockKeyhole size={15} />{state.secretStorage === 'encrypted' ? '密钥使用系统凭据加密，界面不会读取已保存的密钥。' : '当前系统没有可用的安全凭据存储。密钥仅在本次运行中保留，退出后需重新输入。'}</p>
    </>}
  </form>;
}
