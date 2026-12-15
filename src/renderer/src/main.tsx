import React from 'react';
import { createRoot } from 'react-dom/client';
import { App as AntApplication, ConfigProvider, theme as antTheme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'antd/dist/reset.css';
import './styles.css';
import { useAppStore } from './store/app';
import { TwinApp } from './TwinApp';

function Root() {
  const theme = useAppStore((state) => state.theme);
  return (
    <ConfigProvider
      locale={zhCN}
      input={{ className: 'twin-control-input' }}
      inputNumber={{ className: 'twin-control-number' }}
      select={{ className: 'twin-control-select', classNames: { popup: { root: 'twin-overlay-popup' } } }}
      dropdown={{ classNames: { root: 'twin-overlay-popup' } }}
      popover={{ classNames: { root: 'twin-overlay-popup' } }}
      colorPicker={{ classNames: { popup: { root: 'twin-overlay-popup' } } }}
      datePicker={{ classNames: { popup: { root: 'twin-overlay-popup' } } }}
      theme={{
        algorithm: theme === 'dark' ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
        token: {
          colorPrimary: theme === 'dark' ? '#3c82d2' : '#286abb',
          borderRadius: 5,
          fontFamily: '"Microsoft YaHei UI", "Segoe UI", sans-serif',
          fontSize: 13
        }
      }}
    >
      <AntApplication className="twin-app-root">
        <TwinApp />
      </AntApplication>
    </ConfigProvider>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('应用根节点不存在');
createRoot(root).render(<Root />);
