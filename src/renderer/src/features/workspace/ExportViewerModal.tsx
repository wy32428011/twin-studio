import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Checkbox, Modal, Radio, Select } from 'antd';
import type { DashboardSummary } from '@shared/dashboard';
import type { Id, SceneListItem } from '@shared/types';
import { BridgeError, bridge, unwrap } from '../../store/app';
import { errorText } from './types';

export interface ExportViewerModalProps {
  open: boolean;
  projectId: Id;
  scenes: SceneListItem[];
  defaultSceneId: Id | null;
  onClose(): void;
}

export function ExportViewerModal({ open, projectId, scenes, defaultSceneId, onClose }: ExportViewerModalProps) {
  const { message, modal } = AntApplication.useApp();
  const [exportIds, setExportIds] = useState<Id[]>([]);
  const [entryId, setEntryId] = useState<Id | null>(null);
  const [dashboards, setDashboards] = useState<DashboardSummary[]>([]);
  const [dashboardsError, setDashboardsError] = useState<string | null>(null);
  const [selectedDashboardIds, setSelectedDashboardIds] = useState<Id[]>([]);
  const [primaryDashboardId, setPrimaryDashboardId] = useState<Id | null>(null);
  const [exportFormat, setExportFormat] = useState<'directory' | 'zip'>('directory');
  const [includeMqttBindings, setIncludeMqttBindings] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportCancelling, setExportCancelling] = useState(false);
  const [exportPhase, setExportPhase] = useState('idle');
  const [exportProgress, setExportProgress] = useState('');
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportWarning, setExportWarning] = useState<string | null>(null);
  const exportOperation = useRef<{ projectId: Id; operationId: Id } | null>(null);
  const exportCancellationRequested = useRef(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      const ids = scenes.map((item) => item.sceneId);
      const entry = defaultSceneId && ids.includes(defaultSceneId) ? defaultSceneId : null;
      setExportIds(ids);
      setEntryId(entry);
      setDashboards([]);
      setDashboardsError(null);
      setSelectedDashboardIds([]);
      setPrimaryDashboardId(null);
      setIncludeMqttBindings(false);
      setExportProgress('');
      setExportError(null);
      setExportWarning(null);
      setExportPhase('idle');
    }
    wasOpen.current = open;
  }, [open, scenes, defaultSceneId]);

  useEffect(() => {
    if (!open || !projectId) return;
    let alive = true;
    void bridge()
      .dashboards.list(projectId)
      .then((res) => {
        if (!alive) return;
        setDashboards(unwrap(res));
        setDashboardsError(null);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setDashboards([]);
        setDashboardsError(errorText(error));
      });
    return () => {
      alive = false;
    };
  }, [open, projectId]);

  useEffect(() => {
    if (!exporting) return;
    const preventReload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventReload);
    return () => window.removeEventListener('beforeunload', preventReload);
  }, [exporting]);

  async function exportViewer() {
    if (!projectId || !entryId || !exportIds.includes(entryId) || !exportIds.length || exportOperation.current) return;
    const task = { projectId, operationId: crypto.randomUUID() };
    exportOperation.current = task;
    exportCancellationRequested.current = false;
    setExporting(true);
    setExportCancelling(false);
    setExportPhase('starting');
    setExportError(null);
    setExportWarning(null);
    setExportProgress('正在准备导出');
    let unsubscribe = () => {};
    try {
      unsubscribe = bridge().exports.onProgress((progress) => {
        if (exportOperation.current !== task || progress.operationId !== task.operationId) return;
        if (progress.phase === 'cleanup-warning') {
          setExportWarning(progress.message);
          return;
        }
        setExportPhase(progress.phase);
        if (!exportCancellationRequested.current || ['cancelled', 'error', 'commit', 'complete'].includes(progress.phase)) {
          setExportProgress(progress.message);
        }
      });
      const effectivePrimaryDashboardId =
        selectedDashboardIds.length > 0
          ? primaryDashboardId && selectedDashboardIds.includes(primaryDashboardId)
            ? primaryDashboardId
            : selectedDashboardIds[0]
          : null;
      const result = unwrap(
        await bridge().exports.viewer(
          {
            projectId,
            sceneIds: exportIds,
            entrySceneId: entryId,
            format: exportFormat,
            includeMqttBindings,
            ...(selectedDashboardIds.length > 0
              ? { dashboardIds: selectedDashboardIds, primaryDashboardId: effectivePrimaryDashboardId }
              : {})
          },
          task.operationId
        )
      );
      if (result) {
        onClose();
        if (result.backupPath || result.temporaryPath) {
          modal.warning({
            title: 'Viewer 已导出，仍有文件需检查',
            content: (
              <div>
                <p>导出位置：{result.path}</p>
                {result.backupPath && <p>原目标已保留：{result.backupPath}</p>}
                {result.temporaryPath && <p>临时目录未能清理：{result.temporaryPath}</p>}
              </div>
            )
          });
        } else {
          void message.success(`Viewer 已导出：${result.path}`);
        }
      } else {
        setExportProgress('已取消导出');
      }
    } catch (error) {
      if (error instanceof BridgeError && error.code === 'EXPORT_CANCELLED') {
        setExportProgress('已取消导出，目标未更改。');
      } else {
        setExportError(errorText(error));
        setExportProgress('导出未完成');
      }
    } finally {
      unsubscribe();
      try {
        unwrap(await bridge().exports.acknowledgeViewer(task.projectId, task.operationId));
      } catch (error) {
        void message.warning(`导出结果通知未确认：${errorText(error)}`);
      }
      if (exportOperation.current === task) {
        exportOperation.current = null;
        exportCancellationRequested.current = false;
        setExportCancelling(false);
        setExporting(false);
      }
    }
  }

  async function cancelViewerExport() {
    const task = exportOperation.current;
    if (!task || exportCancellationRequested.current) return;
    exportCancellationRequested.current = true;
    setExportCancelling(true);
    setExportError(null);
    try {
      const result = unwrap(await bridge().exports.cancelViewer(task.projectId, task.operationId));
      if (exportOperation.current !== task) return;
      if (result === 'requested') setExportProgress('正在取消导出并清理临时文件。');
      else if (result === 'not-found') setExportProgress('导出已结束，正在获取结果。');
      else {
        exportCancellationRequested.current = false;
        setExportCancelling(false);
        setExportPhase(result === 'committing' ? 'commit' : 'target');
        setExportProgress(result === 'committing' ? '已进入安全提交阶段，不能再取消。' : '请在系统选择窗口中取消。');
      }
    } catch (error) {
      if (exportOperation.current === task) {
        exportCancellationRequested.current = false;
        setExportCancelling(false);
        setExportError(errorText(error));
      }
    }
  }

  return (
    <Modal
      title="导出只读 Viewer"
      open={open}
      onCancel={() => {
        if (!exporting) onClose();
      }}
      onOk={() => void exportViewer()}
      okText="选择位置并导出"
      cancelText="取消"
      closable={!exporting}
      mask={{ closable: !exporting }}
      keyboard={!exporting}
      okButtonProps={{ disabled: !entryId || !exportIds.includes(entryId) || !exportIds.length }}
      footer={
        exporting ? (
          <Button
            onClick={() => void cancelViewerExport()}
            loading={exportCancelling}
            disabled={exportCancelling || ['target', 'commit', 'complete', 'cancelled', 'error'].includes(exportPhase)}
          >
            取消导出
          </Button>
        ) : undefined
      }
      destroyOnHidden
    >
      <p className="dialog-description">
        选择要包含的场景和入口。Viewer 只使用已保存的数据，不包含 MQTT 凭据；场景引用的脚本源码会随包导出，默认不执行，查看者需自行授权。
      </p>
      <div className="export-fields">
        <label>导出场景</label>
        <Checkbox.Group
          className="export-scene-list"
          value={exportIds}
          disabled={exporting}
          options={scenes.map((item) => ({ label: item.name, value: item.sceneId }))}
          onChange={(values) => {
            const selected = values as Id[];
            setExportIds(selected);
            setEntryId((current) => (current && !selected.includes(current) ? null : current));
          }}
        />
        <label>入口场景</label>
        <Select
          aria-label="本次导出入口场景"
          value={entryId ?? undefined}
          disabled={exporting || !exportIds.length}
          onChange={setEntryId}
          options={scenes.filter((item) => exportIds.includes(item.sceneId)).map((item) => ({ value: item.sceneId, label: item.name }))}
          placeholder="选择入口场景"
        />
        {dashboards.length > 0 && (
          <>
            <label>附带只读大屏（可选，默认不选以保持纯 3D 导出零负担）</label>
            <Checkbox.Group
              className="export-scene-list"
              value={selectedDashboardIds}
              disabled={exporting}
              options={dashboards.map((item) => ({ label: item.name, value: item.dashboardId }))}
              onChange={(values) => {
                const selected = values as Id[];
                setSelectedDashboardIds(selected);
                setPrimaryDashboardId((current) => {
                  if (!selected.length) return null;
                  return current && selected.includes(current) ? current : selected[0];
                });
              }}
            />
            {selectedDashboardIds.length > 0 && (
              <>
                <label>默认主大屏</label>
                <Select
                  aria-label="本次导出默认主大屏"
                  value={primaryDashboardId ?? selectedDashboardIds[0]}
                  disabled={exporting}
                  onChange={setPrimaryDashboardId}
                  options={dashboards
                    .filter((item) => selectedDashboardIds.includes(item.dashboardId))
                    .map((item) => ({ value: item.dashboardId, label: item.name }))}
                  placeholder="选择默认主大屏"
                />
              </>
            )}
          </>
        )}
        {dashboardsError && (
          <Alert
            type="warning"
            showIcon
            title="读取项目大屏列表失败（仍可继续纯 3D 导出）"
            description={dashboardsError}
            className="modal-inline-alert"
          />
        )}
        <label>导出格式</label>
        <Radio.Group
          value={exportFormat}
          disabled={exporting}
          onChange={(event) => setExportFormat(event.target.value)}
          options={[
            { label: '文件夹', value: 'directory' },
            { label: 'ZIP', value: 'zip' }
          ]}
        />
      </div>
      {!entryId && (
        <Alert
          type="info"
          showIcon
          title={exportIds.length ? '请选择本次导出的入口场景' : '请先选择要导出的场景'}
          description="本次选择不会更改项目启动场景。"
          className="modal-inline-alert"
        />
      )}
      <Checkbox checked={includeMqttBindings} disabled={exporting} onChange={(event) => setIncludeMqttBindings(event.target.checked)}>
        包含设备绑定映射（可能包含设备编号和主题；不包含地址或凭据）
      </Checkbox>
      {exportError && <Alert type="error" showIcon title="导出未完成" description={exportError} />}
      {exportWarning && <Alert type="warning" showIcon title="临时目录需要检查" description={exportWarning} />}
      {exportProgress && (
        <p role="status" className="dialog-hint">
          {exportProgress}
        </p>
      )}
      {exporting && exportPhase === 'target' && <p className="dialog-hint">可在系统选择窗口中取消；关闭窗口后才能继续操作。</p>}
    </Modal>
  );
}
