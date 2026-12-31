import type { Snapshot, SettingsInput } from '../shared/types';
import { defaultShortcuts, shortcutChoices, shortcutLabel, shortcutsFor, type Shortcuts } from '../shared/shortcuts';
import styles from './App.module.css';

const names = { answer: '提问', toggle: '显示或隐藏悬浮窗', previous: '悬浮窗上一题', next: '悬浮窗下一题', latest: '悬浮窗回到最新' };

export function ShortcutSettings({ form, update, state }: {
  form: SettingsInput; update: (key: 'shortcuts', value: Shortcuts) => void; state: Snapshot;
}) {
  const keys = shortcutsFor(form);
  return <section className={styles.formSection}>
    <div className={styles.sectionHeading}>
      <div><h2>快捷键</h2><p>修改后自动保存。全局提问仍需在本次采集的设置中手动开启。</p></div>
      <button type="button" className={styles.secondary} onClick={() => update('shortcuts', defaultShortcuts)}>恢复默认快捷键</button>
    </div>
    <div className={styles.formGrid}>
      {(Object.keys(names) as (keyof Shortcuts)[]).map(key => <div key={key}>
        <label htmlFor={'key-' + key}>{names[key]}</label>
        <select id={'key-' + key} value={keys[key]} onChange={e => update('shortcuts', { ...keys, [key]: e.target.value })}>
          {shortcutChoices.map(value => <option key={value} value={value}>{shortcutLabel(value, state.platform)}</option>)}
        </select>
      </div>)}
    </div>
    {!state.shortcutRegistered && state.platform !== 'browser' && <small>悬浮窗显示快捷键不可用，可尝试其他组合。</small>}
  </section>;
}
