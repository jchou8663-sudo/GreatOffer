import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { api, isDesktop } from '../api';
import styles from './App.module.css';
import local from './Settings.module.css';

export interface SettingsGuard { requestLeave(action: () => void): void }

export function useSettingsGuard(ref: Ref<SettingsGuard> | undefined, changes: string[], busy: boolean) {
  const dirty = changes.length > 0;
  const blocked = dirty || busy;
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState<() => void>();
  const cancel = () => setPending(undefined);
  useImperativeHandle(ref, () => ({
    requestLeave(action) {
      if (!blocked) action();
      else setPending(previous => previous ?? action);
    },
  }), [blocked]);
  useLayoutEffect(() => {
    if (!blocked) return;
    // 桌面主进程只需要知道是否拦截关闭，不接收草稿或凭据。
    api.setCloseGuard?.(true);
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    if (!isDesktop) window.addEventListener('beforeunload', warn);
    return () => {
      api.setCloseGuard?.(false);
      window.removeEventListener('beforeunload', warn);
    };
  }, [blocked]);
  useLayoutEffect(() => {
    // 保存或导入尚未结束时先等待，完成后根据最新表单决定是否仍需要提示。
    if (!pending || busy) return;
    if (dirty) dialog.current?.showModal();
    else {
      setPending(undefined);
      pending();
    }
  }, [pending, busy, dirty]);

  function confirmation(save: () => Promise<boolean>, discard: () => void, temporary: boolean) {
    return <dialog ref={dialog} className={local.dialog} aria-labelledby="leave-title" onCancel={cancel}>
      <h2 id="leave-title">离开前保存修改？</h2>
      <p>以下内容尚未保存，放弃后将丢失。</p>
      <ul>{changes.map(label => <li key={label}>{label}</li>)}</ul>
      {temporary && <p className={local.caution}>系统凭据存储不可用，密钥在退出后需重新输入。</p>}
      <div className={local.actions}>
        <button type="button" className={styles.secondary} autoFocus onClick={() => { dialog.current?.close(); cancel(); }}>取消</button>
        <button type="button" className={local.discard} onClick={() => { dialog.current?.close(); discard(); }}>放弃修改</button>
        <button type="button" className={styles.primary} onClick={async () => {
          dialog.current?.close();
          if (!await save()) cancel();
        }}>保存并继续</button>
      </div>
    </dialog>;
  }
  return { confirmation, cancel };
}
