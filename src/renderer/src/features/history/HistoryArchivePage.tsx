import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Checkbox, Empty, Modal, Spin, Tag } from 'antd';
import { ArrowLeftOutlined, DeleteOutlined, DownloadOutlined, HistoryOutlined } from '@ant-design/icons';
import type { HistoryArchiveSummary, HistoryAuditCursor, HistoryAuditPage, HistoryQuery, Id } from '@shared/types';
import { bridge, BridgeError, unwrap, useAppStore } from '../../store/app';
import { HistoryRangeFields } from './HistoryRangeFields';
import { convertRangeTimeZone, errorText, formatTimeWithZone, makeRange, parseTimeInput, timeZoneName, toTimeInput } from './historyUtils';
import type { HistoryTimeZone } from './historyUtils';
import './history.css';

export interface HistoryArchivePageProps {
  projectId: Id;
  onOpen: (sceneId: Id, sceneName: string) => Promise<void>;
  onBack: () => void;
}

export function HistoryArchivePage({ projectId, onOpen, onBack }: HistoryArchivePageProps) {
  const theme = useAppStore((state) => state.theme);
  const readOnly = useAppStore((state) => state.session?.readOnly ?? true);
  const { message, modal } = AntApplication.useApp();
  const [archives, setArchives] = useState<HistoryArchiveSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<HistoryArchiveSummary | null>(null);
  const [timeZone, setTimeZone] = useState<HistoryTimeZone>('local');
  const formatZoneTime = (value: number) => formatTimeWithZone(value, timeZone);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [includeVersions, setIncludeVersions] = useState(true);
  const [exactRange, setExactRange] = useState<HistoryQuery | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestedRange, setSuggestedRange] = useState<{ query: HistoryQuery; retentionDays: number; calculatedAtUtcMs: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportCancelling, setExportCancelling] = useState(false);
  const [exportProgress, setExportProgress] = useState('');
  const [pendingAck, setPendingAck] = useState<{ projectId: Id; operationId: Id; closeAfterAck: boolean } | null>(null);
  const [ackError, setAckError] = useState<string | null>(null);
  const exportOperation = useRef<{ projectId: Id; operationId: Id } | null>(null);
  const cancelRequested = useRef(false);
  const [confirmation, setConfirmation] = useState<HistoryQuery | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<HistoryArchiveSummary | null>(null);
  const [purgeAcknowledged, setPurgeAcknowledged] = useState(false);
  const [auditScene, setAuditScene] = useState<HistoryArchiveSummary | null>(null);
  const [auditPage, setAuditPage] = useState<HistoryAuditPage | null>(null);
  const [auditPageIndex, setAuditPageIndex] = useState(0);
  const [auditCursors, setAuditCursors] = useState<Array<HistoryAuditCursor | undefined>>([undefined]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const auditSequence = useRef(0);
  const alive = useRef(false);
  const activeProject = useRef(projectId);
  activeProject.current = projectId;
  const listSequence = useRef(0);

  const refresh = useCallback(async () => {
    if (!alive.current || activeProject.current !== projectId) return;
    const sequence = ++listSequence.current;
    setLoading(true);
    setError(null);
    try {
      const result = unwrap(await bridge().history.listArchives(projectId));
      if (alive.current && activeProject.current === projectId && sequence === listSequence.current) setArchives(result);
    } catch (failure) {
      if (alive.current && activeProject.current === projectId && sequence === listSequence.current) setError(errorText(failure));
    } finally {
      if (alive.current && activeProject.current === projectId && sequence === listSequence.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    alive.current = true;
    setArchives([]);
    setBusy(false);
    setSuggesting(false);
    setSelected(null);
    setTimeZone('local');
    setExactRange(null);
    setSuggestedRange(null);
    setExporting(false);
    setExportCancelling(false);
    setExportProgress('');
    setPendingAck(null);
    setAckError(null);
    exportOperation.current = null;
    cancelRequested.current = false;
    setConfirmation(null);
    setPurgeTarget(null);
    setPurgeAcknowledged(false);
    auditSequence.current += 1;
    setAuditScene(null);
    setAuditPage(null);
    setAuditPageIndex(0);
    setAuditCursors([undefined]);
    setAuditLoading(false);
    setAuditError(null);
    void refresh();
    return () => { alive.current = false; listSequence.current += 1; auditSequence.current += 1; };
  }, [refresh]);

  function changeTimeZone(next: HistoryTimeZone) {
    if (!selected) return;
    try {
      const converted = convertRangeTimeZone(start, end, timeZone, next, exactRange ?? undefined);
      setStart(converted.start);
      setEnd(converted.end);
      setExactRange({ projectId, sceneId: selected.sceneId, startUtcMs: converted.startUtcMs, endUtcMsExclusive: converted.endUtcMsExclusive });
      setTimeZone(next);
      setError(null);
    } catch (failure) { setError(errorText(failure)); }
  }

  function selectArchive(archive: HistoryArchiveSummary) {
    const now = Date.now();
    const validActivity = typeof archive.startUtcMs === 'number' && typeof archive.endUtcMsExclusive === 'number' &&
      Number.isSafeInteger(archive.startUtcMs) && Number.isSafeInteger(archive.endUtcMsExclusive) && archive.startUtcMs < archive.endUtcMsExclusive &&
      Number.isFinite(new Date(archive.startUtcMs).getTime()) && Number.isFinite(new Date(archive.endUtcMsExclusive).getTime());
    const startInput = validActivity ? toTimeInput(archive.startUtcMs!, timeZone) : '';
    const endInput = validActivity ? toTimeInput(archive.endUtcMsExclusive!, timeZone) : '';
    const representable = validActivity && parseTimeInput(startInput, timeZone) !== null && parseTimeInput(endInput, timeZone) !== null;
    setStart(representable ? startInput : toTimeInput(now - 24 * 60 * 60 * 1000, timeZone));
    setEnd(representable ? endInput : toTimeInput(now, timeZone));
    setExactRange(representable ? { projectId, sceneId: archive.sceneId, startUtcMs: archive.startUtcMs!, endUtcMsExclusive: archive.endUtcMsExclusive! } : null);
    setIncludeVersions(true);
    setSuggestedRange(null);
    setError(validActivity && !representable ? '归档事件范围超出所选时区的时间输入框支持范围，请手动选择。' : null);
    setSelected(archive);
  }

  async function openArchive(archive: HistoryArchiveSummary) {
    setBusy(true);
    setError(null);
    try { await onOpen(archive.sceneId, archive.sceneName); }
    catch (failure) { if (alive.current && activeProject.current === projectId) setError(`无法打开历史回放：${errorText(failure)}`); }
    finally { if (alive.current && activeProject.current === projectId) setBusy(false); }
  }

  async function suggestRetentionRange() {
    if (!selected || busy) return;
    const archive = selected;
    setBusy(true);
    setSuggesting(true);
    setError(null);
    try {
      const { retentionDays } = unwrap(await bridge().history.getSettings(projectId));
      if (!alive.current || activeProject.current !== projectId) return;
      if (retentionDays === null) throw new Error('尚未设置保留期限，请先在历史记录设置中设置。');
      if (!Number.isSafeInteger(retentionDays) || retentionDays <= 0) throw new Error('保存的保留期限无效。');
      const { startUtcMs, endUtcMsExclusive } = archive;
      if (startUtcMs === null || endUtcMsExclusive === null) throw new Error('此归档没有已知历史事件。');
      if (!Number.isSafeInteger(startUtcMs) || !Number.isSafeInteger(endUtcMsExclusive) || startUtcMs >= endUtcMsExclusive ||
          !Number.isFinite(new Date(startUtcMs).getTime()) || !Number.isFinite(new Date(endUtcMsExclusive).getTime())) {
        throw new Error('归档的事件时间范围无效。');
      }
      const calculatedAtUtcMs = Date.now();
      const cutoff = BigInt(calculatedAtUtcMs) - BigInt(retentionDays) * 86_400_000n;
      if (cutoff <= BigInt(startUtcMs)) throw new Error('此归档没有早于保留期限的已知事件。');
      const query: HistoryQuery = {
        projectId, sceneId: archive.sceneId, startUtcMs,
        endUtcMsExclusive: cutoff < BigInt(endUtcMsExclusive) ? Number(cutoff) : endUtcMsExclusive
      };
      const startInput = toTimeInput(query.startUtcMs, timeZone);
      const endInput = toTimeInput(query.endUtcMsExclusive, timeZone);
      if (parseTimeInput(startInput, timeZone) === null || parseTimeInput(endInput, timeZone) === null) {
        throw new Error('建议范围超出所选时区的时间输入框支持范围。');
      }
      setStart(startInput);
      setEnd(endInput);
      setExactRange(query);
      setSuggestedRange({ query, retentionDays, calculatedAtUtcMs });
    } catch (failure) {
      if (alive.current && activeProject.current === projectId) setError(`未生成保留期限建议：${errorText(failure)} 当前范围未改变。`);
    } finally {
      if (alive.current && activeProject.current === projectId) { setBusy(false); setSuggesting(false); }
    }
  }

  async function exportRange() {
    if (!selected || busy || pendingAck || exportOperation.current) return;
    let query: HistoryQuery;
    try { query = exactRange ?? makeRange(projectId, selected.sceneId, start, end, timeZone); }
    catch (failure) { setError(errorText(failure)); return; }
    const operation = { projectId, operationId: crypto.randomUUID() };
    exportOperation.current = operation;
    cancelRequested.current = false;
    setBusy(true);
    setExporting(true);
    setExportCancelling(false);
    setExportProgress('正在准备历史包。');
    setError(null);
    setAckError(null);
    let closeAfterAck = false;
    try {
      const result = unwrap(await bridge().history.exportOffline({ ...query, includeSceneVersions: includeVersions }, operation.operationId));
      if (!alive.current || activeProject.current !== projectId) return;
      if (result !== null) {
        if (result.backupPath || result.temporaryPath) {
          modal.warning({ title: '历史包已导出，仍有文件需检查', content: <div><p>导出位置：{result.path}</p>{result.backupPath && <p>原文件已保留：{result.backupPath}</p>}{result.temporaryPath && <p>临时目录未能清理：{result.temporaryPath}</p>}</div> });
        } else void message.success(`历史包已导出：${result.path}`);
        closeAfterAck = true;
      } else {
        void message.info('已取消导出，未生成历史包。');
      }
    } catch (failure) {
      if (alive.current && activeProject.current === projectId) {
        if (failure instanceof BridgeError && failure.code === 'HISTORY_EXPORT_CANCELLED') void message.info('历史包导出已取消。');
        else setError(`导出失败：${errorText(failure)}`);
      }
    } finally {
      if (exportOperation.current === operation) exportOperation.current = null;
      cancelRequested.current = false;
      if (alive.current && activeProject.current === projectId) { setExporting(false); setExportCancelling(false); setExportProgress(''); }
      try {
        unwrap(await bridge().history.acknowledgeExport(operation.projectId, operation.operationId));
        if (alive.current && activeProject.current === projectId && closeAfterAck) setSelected(null);
      } catch (failure) {
        if (alive.current && activeProject.current === projectId) {
          setPendingAck({ ...operation, closeAfterAck });
          setAckError(errorText(failure));
        }
      } finally { if (alive.current && activeProject.current === projectId) setBusy(false); }
    }
  }

  async function cancelExport() {
    const operation = exportOperation.current;
    if (!operation || cancelRequested.current) return;
    cancelRequested.current = true;
    setExportCancelling(true);
    try {
      const result = unwrap(await bridge().history.cancelExport(operation.projectId, operation.operationId));
      if (exportOperation.current !== operation) return;
      if (result === 'requested') setExportProgress('正在取消导出并清理临时文件。');
      else {
        cancelRequested.current = false;
        setExportCancelling(false);
        setExportProgress(result === 'target-dialog' ? '请在系统选择或确认窗口中取消。' :
          result === 'committing' ? '已进入安全提交阶段，不能再取消。' : '导出已结束，正在获取结果。');
      }
    } catch (failure) {
      if (exportOperation.current === operation) {
        cancelRequested.current = false;
        setExportCancelling(false);
        setError(`无法取消导出：${errorText(failure)}`);
      }
    }
  }

  async function retryExportAcknowledgement() {
    if (!pendingAck || busy) return;
    const operation = pendingAck;
    setBusy(true);
    setAckError(null);
    try {
      unwrap(await bridge().history.acknowledgeExport(operation.projectId, operation.operationId));
      if (alive.current && activeProject.current === operation.projectId) {
        setPendingAck(null);
        if (operation.closeAfterAck) setSelected(null);
      }
    } catch (failure) {
      if (alive.current && activeProject.current === operation.projectId) setAckError(errorText(failure));
    } finally { if (alive.current && activeProject.current === operation.projectId) setBusy(false); }
  }

  async function loadAudit(archive: HistoryArchiveSummary, pageIndex: number, cursors: Array<HistoryAuditCursor | undefined>) {
    const sequence = ++auditSequence.current;
    setAuditLoading(true);
    setAuditError(null);
    try {
      const page = unwrap(await bridge().history.listAudit(projectId, archive.sceneId, cursors[pageIndex]));
      if (!alive.current || activeProject.current !== projectId || sequence !== auditSequence.current) return;
      setAuditPage(page);
      setAuditPageIndex(pageIndex);
      setAuditCursors(cursors);
    } catch (failure) {
      if (alive.current && activeProject.current === projectId && sequence === auditSequence.current) setAuditError(errorText(failure));
    } finally {
      if (alive.current && activeProject.current === projectId && sequence === auditSequence.current) setAuditLoading(false);
    }
  }

  function openAudit(archive: HistoryArchiveSummary) {
    setAuditScene(archive);
    setAuditPage(null);
    setAuditPageIndex(0);
    setAuditCursors([undefined]);
    void loadAudit(archive, 0, [undefined]);
  }

  function closeAudit() {
    auditSequence.current += 1;
    setAuditScene(null);
    setAuditPage(null);
    setAuditLoading(false);
    setAuditError(null);
  }

  function requestRemoval() {
    if (!selected || busy) return;
    try {
      setConfirmation(exactRange ?? makeRange(projectId, selected.sceneId, start, end, timeZone));
      setError(null);
    } catch (failure) { setError(errorText(failure)); }
  }

  async function removeRange() {
    if (!confirmation || busy) return;
    setBusy(true);
    setError(null);
    try {
      const removed = unwrap(await bridge().history.removeRange(confirmation));
      if (!alive.current || activeProject.current !== projectId) return;
      setConfirmation(null);
      if (removed) {
        setSelected(null);
        void message.success('所选范围内的历史事件已删除');
        await refresh();
      } else {
        void message.info('未删除记录：可能已取消系统确认，或该范围内没有可删除的事件。');
      }
    } catch (failure) {
      if (alive.current && activeProject.current === projectId) setError(`删除未完成：${errorText(failure)}`);
    } finally { if (alive.current && activeProject.current === projectId) setBusy(false); }
  }

  async function purgeHistory() {
    if (!purgeTarget || !purgeAcknowledged || busy || readOnly) return;
    setBusy(true);
    setError(null);
    try {
      const result = unwrap(await bridge().history.purgeScene(projectId, purgeTarget.sceneId));
      if (!alive.current || activeProject.current !== projectId) return;
      if (result === null) { void message.info('已取消，历史保留'); return; }
      setPurgeTarget(null);
      setPurgeAcknowledged(false);
      const content = <div><p>删除 {result.events} 条事件、{result.checkpoints} 个设备快照、{result.versions} 个场景版本；移除 {result.objectsRemoved} 个独占历史资源文件。</p>
        <p>当前场景、项目资源、其他场景历史和审计保留。此操作不安全擦除数据库空闲页、磁盘残留、已有导出或备份。</p>
        {result.warning && <p>{result.warning}</p>}{result.objectsPending > 0 && <p>仍有 {result.objectsPending} 个历史资源待处理，可从本场景再次确认清空以重试。</p>}</div>;
      if (result.warning || result.objectsPending) modal.warning({ title: '历史记录已清空，资源清理需处理', content });
      else modal.success({ title: '场景历史已清空', content });
      await refresh();
    } catch (failure) {
      if (alive.current && activeProject.current === projectId) setError(`清空未完成：${errorText(failure)}`);
    } finally { if (alive.current && activeProject.current === projectId) setBusy(false); }
  }

  const locked = busy || pendingAck !== null;

  return <main className={`history-archive history-content history-theme-${theme}`}>
    <header className="history-archive-heading">
      <div><Button icon={<ArrowLeftOutlined />} onClick={onBack} disabled={locked}>返回</Button><h1>历史归档</h1><p>查看项目中保留的场景历史，或选择范围导出、清理。</p></div>
      <Button onClick={() => void refresh()} loading={loading} disabled={locked}>刷新</Button>
    </header>
    <Alert type="info" showIcon title="已知事件范围不等于完整历史" description={`以下范围仅由已记录的最早和最晚事件确定，不表示持续采集或记录完整；应用关闭、断线或休眠期间可能存在缺口。显示时区：${timeZoneName(timeZone)}。`} />
    {error && !selected && <Alert type="error" showIcon title="历史归档操作未完成" description={error} className="history-alert" />}
    {loading ? <div className="history-loading"><Spin /> 正在读取历史归档</div> : archives.length === 0 && !error ?
      <div className="history-archive-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="此项目暂无历史归档" /><p>启用本地记录并产生记录后，场景历史会出现在这里。</p></div> :
      <div className="history-archive-list">{archives.map((archive) => <article className="history-archive-card" key={archive.sceneId}>
        <div className="history-archive-icon"><HistoryOutlined /></div>
        <div className="history-archive-details">
          <div className="history-card-title"><strong>{archive.sceneName || '场景名称未知'}</strong>{archive.deleted && <Tag>场景已删除</Tag>}</div>
          <p>场景 ID：{archive.sceneId}</p>
          <p>已知事件范围，完整性未知：{archive.startUtcMs !== null && archive.endUtcMsExclusive !== null ? `${formatZoneTime(archive.startUtcMs)} 至 ${formatZoneTime(archive.endUtcMsExclusive)}（结束不含）` : '未知'}</p>
          <p>已保留场景版本：{archive.versionCount}{archive.pendingObjectCount > 0 && <Tag color="warning">待清理历史资源：{archive.pendingObjectCount}</Tag>}</p>
        </div>
        <div className="history-archive-actions"><Button type="primary" disabled={locked} onClick={() => void openArchive(archive)}>打开回放</Button><Button disabled={locked} onClick={() => selectArchive(archive)}>导出 / 清理</Button><Button disabled={locked} onClick={() => openAudit(archive)}>查看审计</Button>
          <Button danger disabled={locked || readOnly} onClick={() => { setPurgeTarget(archive); setPurgeAcknowledged(false); setError(null); }}>{archive.pendingObjectCount > 0 ? '清空 / 重试清理' : '清空场景历史'}</Button></div>
      </article>)}</div>}
    <Modal title="历史读取与清理审计" open={auditScene !== null} width={760} onCancel={closeAudit}
      footer={<div className="history-modal-actions">
        <Button disabled={auditLoading || !auditScene || auditPageIndex === 0} onClick={() => { if (auditScene) void loadAudit(auditScene, auditPageIndex - 1, auditCursors); }}>上一页</Button>
        <Button disabled={auditLoading || !auditScene || !auditPage?.nextCursor} onClick={() => {
          if (auditScene && auditPage?.nextCursor) void loadAudit(auditScene, auditPageIndex + 1, [...auditCursors.slice(0, auditPageIndex + 1), auditPage.nextCursor]);
        }}>下一页</Button>
        <Button onClick={closeAudit}>关闭</Button>
      </div>} destroyOnHidden>
      <div className={`history-content history-theme-${theme}`}>
        <p className="history-intro">场景：<strong>{auditScene?.sceneName || '场景名称未知'}</strong>（{auditScene?.sceneId}）</p>
        <Alert type="info" showIcon title="审计范围" description="记录本机可写项目中的历史查询、导出读取、事件清理和整场景清空；只读查询、Viewer 离线读取和查看本审计不会写入记录。当前没有可验证用户身份，记录不代表完整访问日志。" />
        <p className="history-hint">按操作时间倒序，每页最多 50 条；切页时重新读取，不是跨页一致性快照。时间使用 {timeZoneName(timeZone)}，查询结束时间不含。</p>
        {auditError && <Alert type="error" showIcon title="无法读取审计" description={auditError} className="history-alert"
          action={<Button size="small" disabled={auditLoading || !auditScene} onClick={() => { if (auditScene) void loadAudit(auditScene, auditPageIndex, auditCursors); }}>重新读取当前页</Button>} />}
        {auditLoading && <div className="history-loading"><Spin /> 正在读取审计记录</div>}
        {!auditLoading && auditPage && (auditPage.entries.length ? <ol className="history-audit-list">{auditPage.entries.map((entry) => <li key={entry.cursor.auditId}>
          <div className="history-audit-heading"><strong>{entry.action === 'read' ? '读取历史' : entry.action === 'purge' ? '清空场景历史' : '清理事件'}</strong><span>{formatZoneTime(entry.cursor.timeUtcMs)}</span></div>
          {entry.action === 'purge' ? <p>范围：该场景全部时间、全部设备；删除 {entry.affectedCount} 条事件、{entry.checkpointCount} 个设备快照、{entry.versionCount} 个场景版本。资源回收状态另见归档卡片。</p> : <>
            <p>范围：{formatZoneTime(entry.startUtcMs)} 至 {formatZoneTime(entry.endUtcMsExclusive)}（结束不含）</p>
            <p>{entry.deviceCount === null ? '全部设备' : `${entry.deviceCount} 条设备筛选`}；{entry.action === 'read' ? '查询或导出读取' : `删除 ${entry.affectedCount} 条事件`}</p></>}
        </li>)}</ol> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="此页没有审计记录" />)}
        {auditPage && <p className="history-hint">第 {auditPageIndex + 1} 页</p>}
      </div>
    </Modal>
    <Modal title="选择历史范围" open={selected !== null} onCancel={() => { if (!locked) { setSelected(null); setError(null); } }}
      footer={<div className="history-modal-actions"><Button onClick={() => { setSelected(null); setError(null); }} disabled={locked}>取消</Button>{exporting && <Button danger onClick={() => void cancelExport()} loading={exportCancelling} disabled={exportCancelling}>取消导出</Button>}<Button danger icon={<DeleteOutlined />} onClick={requestRemoval} disabled={locked || readOnly}>删除范围</Button><Button type="primary" icon={<DownloadOutlined />} onClick={() => void exportRange()} loading={exporting} disabled={locked}>导出离线包</Button></div>} destroyOnHidden>
      <div className={`history-content history-theme-${theme}`}>
        <p>场景：<strong>{selected?.sceneName || '场景名称未知'}</strong>{selected?.deleted && <Tag>场景已删除</Tag>}</p>
        <Button onClick={() => void suggestRetentionRange()} loading={suggesting} disabled={locked && !suggesting}>按保留期限建议范围</Button>
        <p className="history-hint">仅填入范围，不会自动删除；一天按 24 小时计算。</p>
        {suggestedRange && <p className="history-hint">按 {suggestedRange.retentionDays} 天保留期限，于 {formatZoneTime(suggestedRange.calculatedAtUtcMs)} 生成。</p>}
        <HistoryRangeFields idPrefix="archive-range" start={start} end={end} timeZone={timeZone} onTimeZoneChange={changeTimeZone} exactRange={exactRange ?? undefined}
          onStartChange={(value) => { setStart(value); setExactRange(null); setSuggestedRange(null); setError(null); }}
          onEndChange={(value) => { setEnd(value); setExactRange(null); setSuggestedRange(null); setError(null); }} disabled={locked} />
        {readOnly && <Alert type="info" showIcon title="只读项目不会写入读取审计" description="导出历史包时读取的范围不会写入项目历史数据库的审计记录。" className="history-alert" />}
        <Checkbox checked={includeVersions} onChange={(event) => setIncludeVersions(event.target.checked)} disabled={locked}>导出场景版本和相关资源</Checkbox>
        {!includeVersions && <Alert type="warning" showIcon title="仅导出设备数据" description="不包含历史场景版本时，离线回放不能宣称完整还原历史场景。" className="history-alert" />}
        <p className="history-hint">导出只覆盖所选时间范围，不包含范围前的设备基准；起始状态可能未知，凭据不会打包。删除只针对范围内的历史事件；相关设备状态快照会失效，但其数据不会物理删除，场景版本和资源快照也会保留。</p>
        {exportProgress && <p role="status" className="history-hint">{exportProgress}</p>}
        {pendingAck && <Alert type="warning" showIcon title="历史导出结果尚未确认" description={[ackError, '请重试确认，确认前不能切换项目或关闭窗口。'].filter(Boolean).join(' ')}
          action={<Button size="small" onClick={() => void retryExportAcknowledgement()} loading={busy}>重试确认</Button>} className="history-alert" />}
        {error && <Alert type="error" showIcon title="历史操作未完成" description={error} className="history-alert" />}
      </div>
    </Modal>
    <Modal title="清空场景全部历史" open={purgeTarget !== null} okText="清空场景历史" cancelText="保留历史"
      okButtonProps={{ danger: true, disabled: !purgeAcknowledged || readOnly }} confirmLoading={busy}
      onCancel={() => { if (!busy) { setPurgeTarget(null); setError(null); } }} onOk={() => void purgeHistory()} destroyOnHidden>
      <div className={`history-content history-theme-${theme}`}>
        <Alert type="warning" showIcon title="这不是按时间范围清理" description="此操作删除该场景全部时间的事件、设备快照、场景版本和采集记录；仅回收其他历史版本未引用的资源快照。当前场景、项目资源和审计保留。系统还会再次要求确认。" />
        <p>场景：<strong>{purgeTarget?.sceneName || '场景名称未知'}</strong><br />场景 ID：{purgeTarget?.sceneId}</p>
        <p className="history-hint">请先停止项目历史采集并关闭回放与导出。旧历史库首次清空会升级为版本 3，旧版应用将不能读取；建议先备份。操作不安全擦除磁盘残留，也不修改已有备份或导出包。</p>
        <Checkbox checked={purgeAcknowledged} onChange={(event) => setPurgeAcknowledged(event.target.checked)} disabled={busy}>我确认清空全部时间的历史，并接受旧历史库升级。</Checkbox>
        {error && <Alert type="error" showIcon title="清空未完成" description={error} className="history-alert" />}
      </div>
    </Modal>
    <Modal title="再次确认删除历史" open={confirmation !== null} okText="永久删除" cancelText="保留历史" okButtonProps={{ danger: true }} confirmLoading={busy}
      onCancel={() => { if (!busy) setConfirmation(null); }} onOk={() => void removeRange()} destroyOnHidden>
      <div className={`history-content history-theme-${theme}`}>
        <Alert type="warning" showIcon title="此操作不可撤销" description="将永久删除所选场景和时间范围内的历史事件，系统还会再次要求确认。相关设备状态快照会失效，但其数据不会物理删除；场景版本和资源快照也会保留。" />
        {confirmation && <p className="history-confirm-range">{selected?.sceneName || '场景名称未知'}<br />{formatZoneTime(confirmation.startUtcMs)} 至 {formatZoneTime(confirmation.endUtcMsExclusive)}（结束不含）</p>}
        {error && <Alert type="error" showIcon title="删除未完成" description={error} className="history-alert" />}
      </div>
    </Modal>
  </main>;
}
