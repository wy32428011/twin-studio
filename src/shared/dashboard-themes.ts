/** 大屏文档、展示偏好和主题选择器共用的持久化标识。 */
export const DASHBOARD_THEME_IDS = [
  'glacier', 'obsidian', 'aurora', 'champagne', 'azure', 'droplet',
  'airGlassCyan', 'airGlassLight', 'titaniumIceBlue',
] as const;

export type DashboardThemeId = typeof DASHBOARD_THEME_IDS[number];
export const DEFAULT_DASHBOARD_THEME: DashboardThemeId = 'azure';

export function isDashboardTheme(value: unknown): value is DashboardThemeId {
  return DASHBOARD_THEME_IDS.some(id => id === value);
}
