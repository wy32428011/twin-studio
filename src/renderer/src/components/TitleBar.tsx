import { App as AntApplication, Button, Tooltip } from 'antd';
import {
  AppstoreOutlined,
  BorderOutlined,
  CloseOutlined,
  MinusOutlined,
  MoonOutlined,
  SunOutlined
} from '@ant-design/icons';
import { bridge, unwrap, useAppStore } from '../store/app';

interface TitleBarProps {
  subtitle?: string;
  onDashboardComponents?: () => void;
}

export function TitleBar({ subtitle = '数字孪生场景编辑器', onDashboardComponents }: TitleBarProps) {
  const { message } = AntApplication.useApp();
  const theme = useAppStore((state) => state.theme);
  const setTheme = useAppStore((state) => state.setTheme);

  async function changeTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    try {
      const preferences = unwrap(await bridge().app.setPreferences({ theme: next }));
      setTheme(preferences.theme);
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法保存主题设置');
    }
  }

  async function windowAction(action: 'minimize' | 'toggleMaximize' | 'requestClose') {
    try {
      unwrap(await bridge().app[action]());
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '窗口操作失败');
    }
  }

  return (
    <header className="titlebar" onDoubleClick={() => void windowAction('toggleMaximize')}>
      <div className="brand"><span className="brand-mark" aria-hidden="true">◇</span><strong>Twin Studio</strong></div>
      <span className="titlebar-subtitle">{subtitle}</span>
      <div className="titlebar-actions no-drag" onDoubleClick={(event) => event.stopPropagation()}>
        {onDashboardComponents ? <Button className="titlebar-btn" type="text" size="small" onClick={onDashboardComponents} icon={<AppstoreOutlined />}>大屏组件</Button> : null}
        <Tooltip title={theme === 'light' ? '切换暗黑主题' : '切换明亮主题'}>
          <Button type="text" size="small" className="titlebar-btn theme-toggle" onClick={() => void changeTheme()} icon={theme === 'light' ? <MoonOutlined /> : <SunOutlined />}>
            {theme === 'light' ? '明亮' : '暗黑'}
          </Button>
        </Tooltip>
        <Button className="titlebar-btn" aria-label="最小化" type="text" size="small" onClick={() => void windowAction('minimize')} icon={<MinusOutlined />} />
        <Button className="titlebar-btn" aria-label="最大化或还原" type="text" size="small" onClick={() => void windowAction('toggleMaximize')} icon={<BorderOutlined />} />
        <Button aria-label="关闭窗口" type="text" size="small" className="titlebar-btn window-close" onClick={() => void windowAction('requestClose')} icon={<CloseOutlined />} />
      </div>
    </header>
  );
}
