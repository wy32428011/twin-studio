import { useRef, useState } from 'react';
import { DEFAULT_DASHBOARD_THEME, isDashboardTheme, type DashboardThemeId } from './themes';

export interface DashboardPreferences {
  version: 1;
  theme: DashboardThemeId;
  motion: boolean;
  transparency: boolean;
}

const STORAGE_KEY = 'twin-studio.dashboard-components.v1';
const DEFAULTS: DashboardPreferences = { version: 1, theme: DEFAULT_DASHBOARD_THEME, motion: true, transparency: true };

function readPreferences(): { preferences: DashboardPreferences; notice: string | null } {
  if (typeof window === 'undefined') return { preferences: DEFAULTS, notice: null };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { preferences: DEFAULTS, notice: null };
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && 'version' in value && value.version === 1 &&
      'theme' in value && isDashboardTheme(value.theme) &&
      'motion' in value && typeof value.motion === 'boolean' &&
      'transparency' in value && typeof value.transparency === 'boolean') {
      return { preferences: { version: 1, theme: value.theme, motion: value.motion, transparency: value.transparency }, notice: null };
    }
    return { preferences: DEFAULTS, notice: '已保存的组件偏好无法识别，暂用幽蓝主题；重新选择后会保存新偏好。' };
  } catch {
    return { preferences: DEFAULTS, notice: '无法读取组件偏好，暂用幽蓝主题。当前仍可切换主题。' };
  }
}

/** 只保存本设备的组件展示偏好，不修改场景文档或应用明暗主题。 */
export function useDashboardPreferences() {
  const [initial] = useState(readPreferences);
  const [preferences, setPreferences] = useState(initial.preferences);
  const [notice, setNotice] = useState(initial.notice);
  const current = useRef(preferences);

  function update(patch: Partial<Omit<DashboardPreferences, 'version'>>) {
    const next: DashboardPreferences = { ...current.current, ...patch, version: 1 };
    if (!isDashboardTheme(next.theme)) return;
    current.current = next;
    setPreferences(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setNotice(null);
    } catch {
      setNotice('展示已更新，但本设备无法保存偏好；关闭后可能恢复为上次设置。');
    }
  }

  return { preferences, notice, update };
}
