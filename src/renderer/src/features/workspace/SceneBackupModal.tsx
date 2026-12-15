import { useRef, useState } from 'react';
import { Alert, App as AntApplication, Modal } from 'antd';
import type { SceneDraftBackupResult } from '@shared/types';
import { errorText } from './types';

export interface SceneBackupModalProps {
  open: boolean;
  hasUnknownComponents: boolean;
  onBackupDraft(): Promise<SceneDraftBackupResult | null>;
  onClose(): void;
}

export function SceneBackupModal({ open, hasUnknownComponents, onBackupDraft, onClose }: SceneBackupModalProps) {
  const { modal } = AntApplication.useApp();
  const [backupBusy, setBackupBusy] = useState(false);
  const backupPending = useRef(false);

  async function submitBackupDraft() {
    if (backupPending.current) return;
    backupPending.current = true;
    setBackupBusy(true);
    try {
      const result = await onBackupDraft();
      if (!result) return;
      onClose();
      const content = (
        <div>
          <p>草稿文件：{result.path}</p>
          <p>备份不包含资源文件，原草稿的未保存状态不变。</p>
          {result.missingAssetIds.length > 0 && (
            <p>
              有 {result.missingAssetIds.length} 个资源版本未记录，当前不能自动恢复：
              {result.missingAssetIds.slice(0, 10).join('、')}
              {result.missingAssetIds.length > 10 ? '…' : ''}
            </p>
          )}
          {result.temporaryPath && <p>暂存文件未能清理，请检查：{result.temporaryPath}</p>}
        </div>
      );
      if (result.missingAssetIds.length || result.temporaryPath) {
        modal.warning({ title: '草稿已备份，请检查提示', content });
      } else {
        modal.success({ title: '草稿已备份', content });
      }
    } catch (error) {
      modal.error({ title: '草稿备份未完成', content: errorText(error) });
    } finally {
      backupPending.current = false;
      setBackupBusy(false);
    }
  }

  return (
    <Modal
      title="备份场景草稿"
      open={open}
      onCancel={() => {
        if (!backupBusy) onClose();
      }}
      onOk={() => void submitBackupDraft()}
      okText="选择位置并备份"
      cancelText="取消"
      confirmLoading={backupBusy}
      closable={!backupBusy}
      mask={{ closable: !backupBusy }}
      keyboard={!backupBusy}
      destroyOnHidden
    >
      <p className="dialog-description">
        将当前草稿保存到项目目录之外的新文件，不会覆盖已有文件或清除未保存状态。备份包含场景配置、设备绑定和参数，可能含敏感信息，请妥善保管。
      </p>
      <p className="dialog-description">
        备份只记录资源版本，不包含模型、图片或其他资源文件；请另行备份项目与资源。项目恢复可写后，只有同一项目且资源版本一致时才能自动恢复为新场景。
      </p>
      {hasUnknownComponents && (
        <Alert type="warning" showIcon title="草稿包含未知组件" description="备份会保留这些数据，但当前不能安全重映射，无法自动恢复为新场景。" />
      )}
    </Modal>
  );
}
