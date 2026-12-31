import { OVERLAY_SHORTCUTS, type Settings } from './types';

export const defaultShortcuts = {
  answer: 'CommandOrControl+Enter',
  toggle: 'CommandOrControl+Shift+Space',
  ...OVERLAY_SHORTCUTS,
};
export type Shortcuts = Record<keyof typeof defaultShortcuts, string>;
export const shortcutsFor = (settings: Pick<Settings, 'shortcuts'>): Shortcuts => settings.shortcuts ?? defaultShortcuts;
export const shortcutLabel = (key: string, platform: string) => key.replace('CommandOrControl', platform === 'darwin' ? 'Command' : 'Ctrl');
export const shortcutKeys = ['Enter', 'Space', 'PageUp', 'PageDown', 'Home', 'End', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];
export const shortcutChoices = [
  defaultShortcuts.answer,
  ...['Shift', 'Alt'].flatMap(mod => shortcutKeys.map(key => 'CommandOrControl+' + mod + '+' + key)),
];

export function matchesShortcut(accelerator: string, event: KeyboardEvent, platform: string) {
  const parts = accelerator.split('+');
  if ((platform === 'darwin' ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)
      || event.shiftKey !== parts.includes('Shift') || event.altKey !== parts.includes('Alt')) return false;
  const key = parts.at(-1);
  return (event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key) === key;
}
