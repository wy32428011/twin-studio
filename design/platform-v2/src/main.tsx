import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { App as AntApplication, ConfigProvider, theme as antTheme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'antd/dist/reset.css';
import { PrototypeProvider, usePrototype } from './state';
import { PrototypeApp } from './App';
import './styles.css';

function ThemedApplication() {
  const { state } = usePrototype();
  const dark = state.settings.theme === 'dark';
  useLayoutEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, [dark]);
  return <ConfigProvider locale={zhCN} theme={{
    algorithm: dark ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
    token: {
      motion: false,
      colorPrimary: dark ? '#72b0f0' : '#286abb',
      colorText: dark ? '#e1eaf2' : '#233d55',
      colorTextSecondary: dark ? '#a3bacb' : '#698197',
      colorBgContainer: dark ? '#1d3041' : '#ffffff',
      colorBgElevated: dark ? '#22394c' : '#ffffff',
      colorBgLayout: dark ? '#182b3c' : '#f1f5f9',
      colorBorder: dark ? '#354d60' : '#d7e3ed',
      colorBorderSecondary: dark ? '#354d60' : '#e2eaf0',
      colorFillAlter: dark ? '#22394c' : '#f6f9fc',
      borderRadius: 5,
      fontFamily: '"Microsoft YaHei UI", "Segoe UI", sans-serif',
      fontSize: 13,
      controlHeight: 32,
    },
    components: {
      Button: { primaryShadow: 'none' },
      Table: { headerBg: dark ? '#22394c' : '#f6f9fc', cellPaddingBlockSM: 11 },
    },
  }}><AntApplication><PrototypeApp /></AntApplication></ConfigProvider>;
}
const root = document.getElementById('root');
if (!root) throw new Error('UI 原型根节点不存在');
createRoot(root).render(<PrototypeProvider><ThemedApplication /></PrototypeProvider>);
