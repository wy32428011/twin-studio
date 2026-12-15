import { DASHBOARD_THEME_IDS, DEFAULT_DASHBOARD_THEME, isDashboardTheme, type DashboardThemeId } from '../../shared/dashboard-themes';

export { DEFAULT_DASHBOARD_THEME, isDashboardTheme, type DashboardThemeId };

interface ThemeDetails {
  name: string;
  englishName: string;
  description: string;
  swatch: string;
  colorScheme: 'light' | 'dark';
  fixedFrame?: 'corners' | 'titanium';
}

const details: Record<DashboardThemeId, ThemeDetails> = {
  glacier: { name: '冰川白玻璃', englishName: 'Glacier', description: '冷白薄透 · 轻盈', swatch: 'linear-gradient(135deg, #ffffff, #b5d9ee)', colorScheme: 'light' },
  obsidian: { name: '深海黑曜', englishName: 'Obsidian', description: '蓝黑烟晶 · 克制', swatch: 'linear-gradient(135deg, #071521, #397c98)', colorScheme: 'dark' },
  aurora: { name: '极光流彩', englishName: 'Aurora', description: '虹彩透镜 · 流动', swatch: 'linear-gradient(135deg, #44306e, #b5a2ff, #7ce8de)', colorScheme: 'dark' },
  champagne: { name: '香槟暖晶', englishName: 'Champagne', description: '暖晶切边 · 从容', swatch: 'linear-gradient(135deg, #302921, #d6b47a)', colorScheme: 'dark' },
  azure: { name: '幽蓝液态玻璃', englishName: 'Azure Clear', description: '浅蓝高透 · 抛光玻璃', swatch: 'linear-gradient(135deg, #effaff, #9acdf3, #335975)', colorScheme: 'dark' },
  droplet: { name: '晶露液态水滴', englishName: 'Aqua Droplet', description: '纯水张力 · 凝露焦散', swatch: 'radial-gradient(circle at 28% 24%, #ffffff 0%, #8cf6ff 42%, #112c40 100%)', colorScheme: 'dark' },
  airGlassCyan: { name: '全息无界', englishName: 'Air Glass Cyan', description: '纯透青光 · 对角细线', swatch: 'linear-gradient(135deg, #44edf0 0 14%, #0b2438 14% 86%, #44edf0 86%)', colorScheme: 'dark', fixedFrame: 'corners' },
  airGlassLight: { name: '晶魄空灵', englishName: 'Air Glass Light', description: '悬浮霜白 · 对角细线', swatch: 'linear-gradient(135deg, #126689 0 14%, #eff7fb 14% 86%, #126689 86%)', colorScheme: 'light', fixedFrame: 'corners' },
  titaniumIceBlue: { name: '钛银 · 冰蓝', englishName: 'Titanium Ice Blue', description: '拉丝钛银 · 冰蓝镶边', swatch: 'linear-gradient(135deg, #cbd9e6, #4a6278 26%, #11283d 33% 73%, #83dae9 77%, #bdcddb)', colorScheme: 'dark', fixedFrame: 'titanium' },
};

const themesById = new Map(DASHBOARD_THEME_IDS.map(id => [id, { id, ...details[id] }]));
export const DASHBOARD_THEMES = Array.from(themesById.values());

export function getDashboardTheme(value: DashboardThemeId) {
  return themesById.get(value) ?? themesById.get(DEFAULT_DASHBOARD_THEME)!;
}

export function dashboardThemeAttributes(theme: DashboardThemeId, motion: boolean, transparency: boolean) {
  const { id, colorScheme, fixedFrame } = getDashboardTheme(theme);
  return {
    'data-dashboard-theme': id, 'data-color-scheme': colorScheme, 'data-fixed-frame': fixedFrame,
    'data-motion': motion ? 'full' : 'reduced', 'data-transparency': transparency ? 'glass' : 'solid',
  };
}
