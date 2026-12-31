import { useEffect, useRef, useState, type Dispatch, type Ref, type SetStateAction } from 'react';
import { Check, LockKeyhole, Save, Undo2 } from 'lucide-react';
import { api, isDesktop } from '../api';
import { modelEndpoint, preferencesSchema, profileSchema, settingsSchema } from '../shared/validation';
import { DEFAULT_SETTINGS, DEEPSEEK, ZHIPU, type InterviewProfile, type ProfileChange, type SettingsInput, type Preferences, type Snapshot } from '../shared/types';
import { profileNameError } from '../shared/profiles';
import { ProfileEditor } from './Profiles';
import { ServiceSection, SecretInput, type Service } from './ServiceSection';
import { useSettingsGuard, type SettingsGuard } from './SettingsGuard';
import { ShortcutSettings } from './ShortcutSettings';
import styles from './App.module.css';
import local from './Settings.module.css';

export type ContextDraft = InterviewProfile;
const profileFields = {
  profileId: '新建面试方案', profileName: '方案名称', resume: '个人简历', jobDescription: '岗位描述与练习目标',
  answerLanguage: '回答语言', answerLength: '回答长度', answerFocus: '回答侧重点', customPrompt: '自定义提示词',
} satisfies Record<keyof InterviewProfile, string>;
const profileKeys = Object.keys(profileFields) as (keyof InterviewProfile)[];
const modelPresets = [
  { baseUrl: ZHIPU.baseUrl, model: ZHIPU.model, label: ZHIPU.model + ' · 默认' },
  { baseUrl: ZHIPU.baseUrl, model: ZHIPU.lightModel, label: ZHIPU.lightModel + ' · 轻量' },
  { ...DEEPSEEK, label: 'DeepSeek V4.1 Flash' },
];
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
  ref?: Ref<SettingsGuard>;
  state: Snapshot;
  contextOnly: boolean;
  target?: Service;
  draft?: ContextDraft;
  setDraft: Dispatch<SetStateAction<ContextDraft | undefined>>;
  font: number;
  setFont: (value: number) => boolean;
  onError: (error: unknown) => void;
  onSaved: (changed: Service[]) => void;
  onProfileChange: (change: ProfileChange) => Promise<boolean>;
}

export function SettingsPage({ ref, state, contextOnly, target, draft, setDraft, font, setFont, onError, onSaved, onProfileChange }: SettingsProps) {
  const content = draft ?? state.settings;
  const active = !!state.session && !state.session.endedAt;
  const nameError = contextOnly ? profileNameError(content.profileName, content.profileId, state.profiles) : undefined;
  const [form, setForm] = useState<SettingsInput>({ ...state.settings });
  const [llmKey, setLlmKey] = useState('');
  const [asrKey, setAsrKey] = useState('');
  const [asrAppKey, setAsrAppKey] = useState('');
  const [clearLlm, setClearLlm] = useState(false);
  const [clearAsr, setClearAsr] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preference, setPreference] = useState<Preferences>();
  const [feedback, setFeedback] = useState('');
  const feedbackTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(feedbackTimer.current), []);
  function report(message: string) {
    clearTimeout(feedbackTimer.current);
    setFeedback(message);
    feedbackTimer.current = setTimeout(() => setFeedback(''), 2400);
  }
  const [errors, setErrors] = useState<Record<string, string>>({});
  const formElement = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!target || contextOnly) return;
    focusField(formElement.current, target === 'llm' ? fieldSelectors.llmApiKey : '#asr-app-key, #asr-key');
  }, [target, contextOnly]);
  function editBackground(next: InterviewProfile) {
    setDraft(profileKeys.some(key => next[key] !== state.settings[key]) ? next : undefined);
    setFeedback('');
  }
  async function changeProfile(change: ProfileChange) {
    setSaving(true);
    setFeedback('');
    try {
      if (!await onProfileChange(change)) {
        guard.cancel();
        return false;
      }
      setDraft(undefined);
      report(change.type === 'delete' ? '方案已删除' : change.type === 'create' ? '方案已保存并启用' : '方案已切换');
      return true;
    } finally { setSaving(false); }
  }
  const update = <K extends 'baseUrl' | 'model' | 'asrProvider' | 'asrModel'>(key: K, value: SettingsInput[K]) => {
    setForm(f => ({ ...f, [key]: value }));
    setFeedback('');
    if (errors[key]) setErrors(old => { const next = { ...old }; delete next[key]; return next; });
  };
  const endpoint = modelEndpoint(form.baseUrl);
  const changedService = endpoint !== modelEndpoint(state.settings.baseUrl);
  const hasCurrentKey = state.settings.llmKeySet && !changedService;
  const isZhipu = endpoint === ZHIPU.baseUrl;
  const isDeepSeek = endpoint === DEEPSEEK.baseUrl;
  const isAliyun = form.asrProvider === 'aliyun';
  const changedAsr = form.asrProvider !== state.settings.asrProvider;
  const hasAsrKey = state.settings.asrKeySet && !changedAsr;
  const modelChanged = form.baseUrl !== state.settings.baseUrl || form.model !== state.settings.model;
  const transcriptionChanged = changedAsr || form.asrModel !== state.settings.asrModel;
  const llmDirty = !!llmKey || clearLlm || modelChanged;
  const asrDirty = !!asrKey || !!asrAppKey || clearAsr || transcriptionChanged;
  const changes = (contextOnly ? profileKeys.filter(key => content[key] !== state.settings[key]).map(key => profileFields[key]) : [
    modelChanged && '模型地址或名称',
    (!!llmKey || clearLlm) && '回答模型 API 密钥',
    transcriptionChanged && '语音转写服务或模型',
    (!!asrKey || !!asrAppKey || clearAsr) && '语音转写凭据',
  ]).filter((item): item is string => !!item);
  const busy = saving || !!preference;
  const guard = useSettingsGuard(ref, changes, busy);
  const temporary = isDesktop && state.secretStorage === 'memory';
  const preferences = { ...state.settings, ...preference };

  function reset() {
    setDraft(undefined);
    setForm({ ...state.settings });
    setLlmKey(''); setClearLlm(false);
    updateAsrCredentials('', '');
    setErrors({});
    onSaved([]);
  }
  function resize(value: number) {
    if (setFont(value)) report('字号已自动保存');
    else onError('无法保存字号，本次调整仅对当前窗口有效。');
  }
  async function savePreference(patch: Preferences) {
    if (busy) return;
    const parsed = preferencesSchema.safeParse(patch);
    if (!parsed.success) {
      setFeedback('');
      setErrors(old => ({ ...old, shortcuts: parsed.error.issues[0].message }));
      return;
    }
    if (patch.autoAnswer === false) {
      const count = state.queue.filter(item => !item.manual).length;
      if (count && !window.confirm('关闭自动回答将清除 ' + count + ' 个自动待答问题，是否继续？')) return;
    }
    if (patch.shortcuts) setErrors(({ shortcuts, ...rest }) => rest);
    setPreference(parsed.data);
    setFeedback('');
    try {
      await api.savePreferences(parsed.data);
      onSaved(patch.asrLanguage && state.settings.asrProvider === 'deepgram' ? ['asr'] : []);
      const label = patch.shortcuts ? '快捷键' : patch.answerLanguage ? '回答语言' : patch.asrLanguage ? '识别语言' : '自动回答';
      report(isDesktop ? label + '已自动保存' : '仅本次预览有效');
    } catch (error) {
      guard.cancel();
      onError(error);
    } finally { setPreference(undefined); }
  }
  function changeService(value: string) {
    // 用户输入了新密钥之后再改地址时，也不能将输入框里的密钥带到其他服务。
    if (modelEndpoint(value) !== endpoint) {
      setLlmKey('');
      setClearLlm(false);
    }
    update('baseUrl', value);
  }
  function selectPreset({ baseUrl, model }: typeof modelPresets[number]) {
    changeService(baseUrl);
    update('model', model);
    setErrors(({ baseUrl, model, ...rest }) => rest);
  }
  function updateAsrCredentials(appKey: string, key: string, clear = false) {
    setAsrAppKey(appKey);
    setAsrKey(key);
    setClearAsr(clear);
    setFeedback('');
    setErrors(({ asrAppKey, asrApiKey, ...rest }) => rest);
  }
  function changeAsrProvider(provider: SettingsInput['asrProvider']) {
    // 两家服务的凭据不可混用，切回原服务时也不恢复未保存的输入。
    updateAsrCredentials('', '');
    update('asrProvider', provider);
    if (provider === 'aliyun' && !form.asrModel.trim()) update('asrModel', state.settings.asrModel);
  }
  async function save(scope: Service | 'all' = 'all') {
    if (busy) return false;
    if (contextOnly && nameError) {
      focusField(formElement.current, '#profile-name');
      return false;
    }
    if (contextOnly && !content.profileId) {
      const { profileId, ...profile } = content;
      return changeProfile({ type: 'create', profile: { ...profile, profileName: profile.profileName.trim() } });
    }
    const model = !contextOnly && llmDirty && scope !== 'asr';
    const asr = !contextOnly && asrDirty && scope !== 'llm';
    const appKey = asr && isAliyun && !clearAsr ? asrAppKey.trim() : '';
    const token = asr && !clearAsr ? asrKey.trim() : '';
    // 以最新已保存设置为底，只合入本次明确选中的部分。留空保留原凭据，显式空串移除。
    const input = {
      ...state.settings,
      ...(contextOnly ? content : {}),
      ...(model ? {
        baseUrl: form.baseUrl, model: form.model,
        llmApiKey: clearLlm ? '' : llmKey.trim() || (changedService ? '' : undefined),
      } : {}),
      ...(asr ? {
        asrProvider: form.asrProvider, asrModel: form.asrModel,
        asrApiKey: token || (clearAsr || changedAsr ? '' : undefined),
        ...(appKey ? { asrAppKey: appKey } : {}),
      } : {}),
    };
    const parsed = settingsSchema.safeParse(input);
    const issues: Record<string, string> = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map(issue => [String(issue.path[0]), issue.message]));
    if (issues.model) issues.model = '请填写模型名称。';
    if (issues.asrModel) issues.asrModel = '请填写转写模型。';
    if (isAliyun && token && !appKey && !hasAsrKey) issues.asrAppKey = '首次配置请同时填写阿里云 AppKey。';
    if (appKey && !token) issues.asrApiKey = '填写 AppKey 时请同时填写临时 Token。';
    setErrors(old => {
      const next = { ...old };
      if (model) { delete next.baseUrl; delete next.model; }
      if (asr) { delete next.asrModel; delete next.asrAppKey; delete next.asrApiKey; }
      return { ...next, ...issues };
    });
    if (!parsed.success || Object.keys(issues).length) {
      focusField(formElement.current, fieldSelectors[Object.keys(issues)[0]]);
      return false;
    }
    if (model && state.queue.length && (changedService || parsed.data.llmApiKey === '')) {
      const reason = changedService ? '更换模型服务地址' : '移除模型密钥';
      if (!window.confirm(reason + '将清除 ' + state.queue.length + ' 个待答问题，是否继续保存？')) return false;
    }
    setSaving(true);
    setFeedback('');
    try {
      const { settings } = await api.saveSettings(parsed.data);
      const changed: Service[] = [];
      if (contextOnly) setDraft(undefined);
      if (model) {
        setForm(old => ({ ...old, model: settings.model, baseUrl: settings.baseUrl }));
        setLlmKey(''); setClearLlm(false);
        changed.push('llm');
      }
      if (asr) {
        setForm(old => ({ ...old, asrProvider: settings.asrProvider, asrModel: settings.asrModel }));
        updateAsrCredentials('', '');
        changed.push('asr');
      }
      onSaved(changed);
      const transient = temporary && (parsed.data.llmApiKey || parsed.data.asrApiKey);
      const label = contextOnly ? '面试方案' : scope === 'llm' ? '回答模型' : scope === 'asr' ? '语音转写' : '配置';
      report(transient ? '密钥仅本次有效' : label + '已保存');
      return true;
    } catch (error) {
      guard.cancel();
      onError(error);
      return false;
    } finally { setSaving(false); }
  }
  async function importFile() {
    setSaving(true);
    try {
      const text = await api.importResume();
      if (text !== null) editBackground({ ...(draft ?? profileSchema.parse(state.settings)), resume: text });
    }
    catch (error) { guard.cancel(); onError(error); } finally { setSaving(false); }
  }
  return <form className={`${styles.settingsPage} ${local.page}`} noValidate onSubmit={event => event.preventDefault()} ref={formElement}>
    <div className={`${styles.pageHeading} ${local.heading}`}>
      <div>
        <h1>{contextOnly ? '让回答与你有关' : '连接你的 AI 服务'}</h1>
        <p>{contextOnly
          ? active ? '本场沿用开始时的方案。编辑下场生效，切换方案会另开一场。' : '为不同岗位保存简历和回答风格，在工作台随时切换。'
          : '服务配置需手动保存，语言、字号、自动回答和快捷键会自动保存。'}</p>
      </div>
      <span className={local.feedback} role="status">{busy ? '处理中…' : feedback && <><Check size={16} />{feedback}</>}</span>
    </div>
    <div className={local.scroll}>
    <fieldset className={local.fields} disabled={saving}>
    {contextOnly ? <ProfileEditor state={state} draft={draft} nameError={nameError} onEdit={editBackground}
      onChange={change => void changeProfile(change)} onImport={() => void importFile()} /> : <>
      <ServiceSection kind="llm" configured={hasCurrentKey} dirty={llmDirty} temporary={temporary}
        busy={busy} onSave={() => void save('llm')}>
        <div className={styles.modelPresets} role="group" aria-label="回答模型预设">
          {modelPresets.map(preset => <button key={preset.model} type="button" className={styles.secondary}
            aria-pressed={endpoint === preset.baseUrl && form.model === preset.model} onClick={() => selectPreset(preset)}>
            {preset.label}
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
            <input id="model" required maxLength={120} value={form.model} onChange={e => update('model', e.target.value)} placeholder={isDeepSeek ? DEEPSEEK.model : ZHIPU.model} />
            {errors.model && <p className={styles.fieldError} role="alert">{errors.model}</p>}
            <small>{isDeepSeek && form.model === DEEPSEEK.model ? '支持截图提问，使用非思考模式优先响应。' : '截图提问需要所选模型支持图片输入。'}</small>
          </div>
        </div>
        {changedService && state.settings.llmKeySet && <p className={styles.fieldError} role="status">服务地址已变更。请填写新服务的密钥，留空保存将清除旧密钥。</p>}
        <label htmlFor="llm-key">API 密钥</label>
        <SecretInput id="llm-key" value={llmKey} onChange={value => { setLlmKey(value); setClearLlm(false); setFeedback(''); }}
          placeholder={hasCurrentKey ? '已配置，留空保留现有密钥' : isDeepSeek ? '输入 DeepSeek API Key' : '输入模型服务的 API Key'} />
        {hasCurrentKey && <label className={styles.checkLabel}><input type="checkbox" checked={clearLlm}
          onChange={e => { setClearLlm(e.target.checked); setLlmKey(''); setFeedback(''); }} />保存时移除现有模型密钥</label>}
      </ServiceSection>
      <ServiceSection kind="asr" language={state.settings.asrLanguage} configured={hasAsrKey} dirty={asrDirty} temporary={temporary}
        busy={busy} onSave={() => void save('asr')}>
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
              <SecretInput id="asr-app-key" maxLength={256} value={asrAppKey} onChange={value => updateAsrCredentials(value, asrKey)}
                placeholder={hasAsrKey ? '留空保留原项目' : '输入项目 AppKey'} />
              {errors.asrAppKey && <p className={styles.fieldError} role="alert">{errors.asrAppKey}</p>}
            </div>
            <div>
              <label htmlFor="asr-token">阿里云临时 Token</label>
              <SecretInput id="asr-token" value={asrKey} onChange={value => updateAsrCredentials(asrAppKey, value)}
                placeholder={hasAsrKey ? '留空保留现有 Token' : '输入临时 Token'} />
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
              <select id="asr-language" value={preferences.asrLanguage} disabled={!!preference} onChange={e => void savePreference({ asrLanguage: e.target.value })}>
                <option value="zh-CN">中文普通话</option>
                <option value="en-US">英语</option>
                <option value="multi">多语言（需模型支持）</option>
              </select>
              <small>默认识别中文普通话。使用 Nova-3 转写中英混说时可选「多语言」。</small>
            </div>
          </div>
          <label htmlFor="asr-key">Deepgram API 密钥</label>
          <SecretInput id="asr-key" value={asrKey} onChange={value => updateAsrCredentials('', value)}
            placeholder={hasAsrKey ? '已配置，留空保留现有密钥' : '输入 Deepgram API Key'} />
        </>}
        {hasAsrKey && <label className={styles.checkLabel}><input type="checkbox" checked={clearAsr}
          onChange={e => updateAsrCredentials('', '', e.target.checked)} />保存时移除现有转写凭据</label>}
      </ServiceSection>
      <fieldset className={local.fields} disabled={!!preference}>
      <section className={styles.formSection}>
        <h2>回答偏好</h2>
        <div className={styles.formGrid}>
          <div>
            <label htmlFor="answer-language">回答语言</label>
            <select id="answer-language" value={preferences.answerLanguage} onChange={e => void savePreference({ answerLanguage: e.target.value as 'zh' | 'en' })}>
              <option value="zh">中文</option><option value="en">English</option>
            </select>
            <small>仅修改当前面试方案「{state.settings.profileName}」{active ? '，下场生效' : ''}。</small>
          </div>
          <div>
            <label className={styles.checkLabel}><input type="checkbox" checked={preferences.autoAnswer}
              onChange={e => void savePreference({ autoAnswer: e.target.checked })} />检测到问题时自动生成回答</label>
            <small>使用停顿和问句关键词判断。默认关闭，双路采集时仅响应系统声音。</small>
          </div>
        </div>
        <div className={local.fontSize}>
          <label htmlFor="reading-size">工作台字号</label>
          <input id="reading-size" type="range" min={14} max={24} step={1} value={font}
            aria-valuetext={font + ' 像素'} onChange={e => resize(e.target.valueAsNumber)} />
          <output htmlFor="reading-size">{font} px</output>
          <button type="button" className={styles.textButton} disabled={font === 16} onClick={() => resize(16)}>恢复默认</button>
        </div>
        <p className={local.sample} style={{ fontSize: font }}>实时转写和参考回答的文字大小会立即更新。</p>
      </section>
      <ShortcutSettings form={preferences} update={(_, shortcuts) => void savePreference({ shortcuts })} state={state} />
      </fieldset>
      {errors.shortcuts && <p className={styles.fieldError} role="alert">{errors.shortcuts}</p>}
      <p className={styles.smallNote}><LockKeyhole size={15} />{!isDesktop ? '浏览器仅供预览，请使用桌面版保存服务配置。' : temporary ? '当前系统没有可用的安全凭据存储。密钥仅在本次运行中保留，退出后需重新输入。' : '密钥使用系统凭据加密，界面不会读取已保存的密钥。'}</p>
    </>}
    </fieldset>
    </div>
    {!!changes.length && <div className={local.bar} role="group" aria-label="未保存的修改">
      <span>有未保存的修改</span>
      <div className={local.actions}>
        <button type="button" className={styles.secondary} disabled={busy} onClick={reset}><Undo2 size={16} />撤销修改</button>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => void save()}><Save size={16} />{saving ? '保存中…' : '保存全部'}</button>
      </div>
    </div>}
    {guard.confirmation(() => save(), reset, temporary && !contextOnly && (!!llmKey || !!asrKey || !!asrAppKey))}
  </form>;
}
