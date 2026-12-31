import { useRef } from 'react';
import { ArrowUpRight, Copy, FileText, FileUp, Plus, Trash2 } from 'lucide-react';
import { DEFAULT_PROFILE, type InterviewProfile, type ProfileChange, type Snapshot } from '../shared/types';
import { focusOptions, lengthOptions, suggestProfileName } from '../shared/profiles';
import { profileSchema } from '../shared/validation';
import app from './App.module.css';
import styles from './Profiles.module.css';

interface SelectProps {
  state: Snapshot;
  disabled: boolean;
  onSelect: (id: string) => void;
  currentSession?: boolean;
}
function ProfileSelect({ state: { settings, session, profiles }, disabled, onSelect, currentSession }: SelectProps) {
  const current = currentSession ? session?.profile : undefined;
  return <select aria-label="面试方案" title={current?.profileName ?? settings.profileName} disabled={disabled}
    value={settings.profileId} onChange={e => onSelect(e.target.value)}>
    {profiles.map(p => <option key={p.profileId} value={p.profileId}>
      {p.profileId === current?.profileId ? current.profileName : p.profileName}
    </option>)}
  </select>;
}

export function ProfileBar({ state, disabled, onSelect, onManage }: SelectProps & { onManage: () => void }) {
  const { settings, session } = state;
  const active = !!session && !session.endedAt;
  return <div className={styles.strip}>
    <FileText size={16} />
    <span>{active ? '本场方案' : session ? '下次方案' : '面试方案'}</span>
    <ProfileSelect state={state} disabled={disabled} onSelect={onSelect} currentSession={active} />
    {!active && <span className={styles.summary}>
      {settings.resume.trim() ? '已加载简历' : '未添加简历'} · {settings.answerLanguage === 'zh' ? '中文' : 'English'} · {focusOptions[settings.answerFocus].label} · {lengthOptions[settings.answerLength]}
    </span>}
    <button type="button" onClick={onManage} disabled={disabled}>管理方案<ArrowUpRight size={15} /></button>
  </div>;
}

interface EditorProps {
  state: Snapshot;
  draft?: InterviewProfile;
  nameError?: string;
  onEdit: (next: InterviewProfile) => void;
  onChange: (change: ProfileChange) => void;
  onImport: () => void;
}

export function ProfileEditor({ state, draft, nameError, onEdit, onChange, onImport }: EditorProps) {
  const name = useRef<HTMLInputElement>(null);
  const content = draft ?? profileSchema.parse(state.settings);
  const creating = !content.profileId;
  const edit = (patch: Partial<InterviewProfile>) => onEdit({ ...content, ...patch });
  function start(copy: boolean) {
    const profileName = suggestProfileName(state.profiles, copy ? content.profileName : undefined);
    onEdit({ ...(copy ? content : DEFAULT_PROFILE), profileId: '', profileName });
    requestAnimationFrame(() => { name.current?.focus(); name.current?.select(); });
  }

  return <>
    <section className={`${app.formSection} ${styles.editor}`}>
      <div className={styles.toolbar}>
        <h2>面试方案</h2>
        {creating ? <span className={styles.creating}>新方案 · 保存后启用</span> :
          <ProfileSelect state={state} disabled={!!draft} onSelect={profileId => onChange({ type: 'select', profileId })} />}
        <div className={styles.actions}>
          <button type="button" className={app.secondary} onClick={() => start(false)} disabled={!!draft}><Plus size={16} />新建方案</button>
          <button type="button" className={app.secondary} onClick={() => start(true)} disabled={!!draft}><Copy size={15} />复制方案</button>
          <button type="button" className={app.iconButton} aria-label="删除方案" disabled={!!draft || state.profiles.length === 1}
            title={state.profiles.length === 1 ? '至少保留一个方案' : '删除方案'}
            onClick={() => onChange({ type: 'delete', profileId: content.profileId })}><Trash2 size={16} /></button>
        </div>
      </div>
      <label htmlFor="profile-name">方案名称</label>
      <input id="profile-name" ref={name} maxLength={60} required value={content.profileName} aria-invalid={!!nameError}
        placeholder="例如：机器人软件工程师 · 技术面" onChange={e => edit({ profileName: e.target.value })} />
      {nameError && <p className={app.fieldError} role="alert">{nameError}</p>}
      {draft && !creating && <small>保存或撤销修改后，可以切换、复制或新建方案。</small>}
    </section>
    <section className={`${app.formSection} ${styles.editor}`}>
      <h2>简历与岗位</h2>
      <div className={styles.columns}>
        <div>
          <div className={styles.labelRow}>
            <label htmlFor="resume">简历内容</label>
            <button type="button" className={app.textButton} onClick={onImport}><FileUp size={15} />导入文件</button>
          </div>
          <textarea id="resume" value={content.resume} maxLength={30000} onChange={e => edit({ resume: e.target.value })} rows={7}
            placeholder="粘贴或导入简历，写明项目职责、技术选择和可核实的成果。" />
          <div className={styles.meta}><span>PDF、DOCX、TXT、MD · 10 MB 以内</span><span>{content.resume.length.toLocaleString()} / 30,000</span></div>
        </div>
        <div>
          <div className={styles.labelRow}><label htmlFor="job">岗位描述与练习目标</label></div>
          <textarea id="job" value={content.jobDescription} maxLength={10000} onChange={e => edit({ jobDescription: e.target.value })}
            rows={7} placeholder="粘贴岗位要求，补充技术栈、职级和希望重点准备的问题。" />
          <div className={styles.meta}><span>{content.jobDescription.length.toLocaleString()} / 10,000</span></div>
        </div>
      </div>
    </section>
    <section className={`${app.formSection} ${styles.editor}`}>
      <h2>回答风格</h2>
      <div className={styles.options}>
        <div>
          <label htmlFor="profile-focus">回答侧重点</label>
          <select id="profile-focus" value={content.answerFocus} onChange={e => edit({ answerFocus: e.target.value as InterviewProfile['answerFocus'] })}>
            {Object.entries(focusOptions).map(([value, option]) => <option key={value} value={value}>{option.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="profile-length">回答长度</label>
          <select id="profile-length" value={content.answerLength} onChange={e => edit({ answerLength: e.target.value as InterviewProfile['answerLength'] })}>
            {Object.entries(lengthOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="profile-language">回答语言</label>
          <select id="profile-language" value={content.answerLanguage} onChange={e => edit({ answerLanguage: e.target.value as InterviewProfile['answerLanguage'] })}>
            <option value="zh">中文</option><option value="en">English</option>
          </select>
        </div>
      </div>
      <small>{focusOptions[content.answerFocus].guidance}</small>
      <label htmlFor="profile-prompt">自定义提示词 <span>选填</span></label>
      <textarea id="profile-prompt" rows={3} maxLength={4000} value={content.customPrompt}
        placeholder="例如：先给结论，用一个项目解释方案取舍，最后说明如何验证。" onChange={e => edit({ customPrompt: e.target.value })} />
      <div className={styles.meta}><span>{content.customPrompt.length.toLocaleString()} / 4,000</span></div>
    </section>
    <p className={app.smallNote}>方案保存在本机。生成回答时，只会向模型发送本场方案的简历、岗位和回答偏好，以及相关对话内容。</p>
  </>;
}
