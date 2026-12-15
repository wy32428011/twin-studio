import { useEffect, useRef, useState } from 'react';
import { App as AntApplication, Input, Modal } from 'antd';
import { errorText } from './types';

export interface SaveAsModalProps {
  open: boolean;
  sceneName: string;
  onSaveAs(name: string): Promise<boolean>;
  onClose(): void;
}

export function SaveAsModal({ open, sceneName, onSaveAs, onClose }: SaveAsModalProps) {
  const { message } = AntApplication.useApp();
  const [saveAsName, setSaveAsName] = useState('');
  const [saveAsBusy, setSaveAsBusy] = useState(false);
  const saveAsPending = useRef(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setSaveAsName(`${sceneName.slice(0, 190)} - 副本`);
    }
    wasOpen.current = open;
  }, [open, sceneName]);

  async function submitSaveAs() {
    const name = saveAsName.trim().normalize('NFC');
    if (!name) {
      void message.warning('请输入新场景名称');
      return;
    }
    if (saveAsPending.current) return;
    saveAsPending.current = true;
    setSaveAsBusy(true);
    try {
      if (await onSaveAs(name)) onClose();
    } catch (error) {
      void message.error(errorText(error));
    } finally {
      saveAsPending.current = false;
      setSaveAsBusy(false);
    }
  }

  return (
    <Modal
      title="另存为新场景"
      open={open}
      onCancel={() => {
        if (!saveAsBusy) onClose();
      }}
      onOk={() => void submitSaveAs()}
      okText="创建新场景"
      cancelText="取消"
      confirmLoading={saveAsBusy}
      closable={!saveAsBusy}
      mask={{ closable: !saveAsBusy }}
      keyboard={!saveAsBusy}
      destroyOnHidden
    >
      <p className="dialog-description">
        使用当前草稿创建独立场景，继续共享项目资源；原场景不会被覆盖，原草稿的未保存状态不会改变。本机 MQTT 凭据不会复制，新场景需重新配置。
      </p>
      <label className="field-label" htmlFor="save-as-scene-name">
        新场景名称
      </label>
      <Input
        id="save-as-scene-name"
        autoFocus
        maxLength={200}
        value={saveAsName}
        disabled={saveAsBusy}
        onChange={(event) => setSaveAsName(event.target.value)}
        onPressEnter={() => void submitSaveAs()}
      />
    </Modal>
  );
}
