import { useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { Alert, App as AntApplication, Button, Checkbox, Input, InputNumber, Modal, Radio, Select } from 'antd';
import { Timer } from 'three';
import type { ReplayDataset, ReplayFrame } from '@shared/replay';
import type { HistoryCapabilities, HistoryPage, HistoryQuery, Id, SceneSummary } from '@shared/types';
import { bridge, unwrap, useAppStore } from '../../store/app';
import { isRingBufferDataset, type SimulationRingBuffer } from '../runtime/SimulationRingBuffer';
import { HistoryInfo } from './HistoryInfo';
import { HistoryRangeFields } from './HistoryRangeFields';
import { HistoryTimeline } from './HistoryTimeline';
import { assembleDataset, convertRangeTimeZone, errorText, formatTimeWithZone, makeRange, parseTimeInput, toTimeInput } from './historyUtils';
import type { HistoryTimeZone } from './historyUtils';
import './history.css';

export interface HistorySceneSwitchRequest {
  dataset: ReplayDataset;
  timeUtcMs: number;
  allowCurrentScene: boolean;
  previous: { dataset: ReplayDataset; frame: ReplayFrame } | null;
}

export interface HistoryReplaySyncState {
  timeCursorUtcMs: number | null;
  timeRange: { startUtcMs: number; endUtcMsExclusive: number } | null;
  frame: ReplayFrame | null;
  playing: boolean;
}

export interface HistoryPanelControl {
  seek(utcMs: number, play?: boolean): void;
}

export interface HistoryPanelProps {
  projectId: Id;
  sceneId: Id;
  sceneName: string;
  scenes: SceneSummary[];
  exitLabel: '返回实时' | '返回归档';
  simulationRingBuffer?: SimulationRingBuffer | null;
  controlRef?: MutableRefObject<HistoryPanelControl | null>;
  onReplayStateChange?: (state: HistoryReplaySyncState) => void;
  onSeek: (
    dataset: ReplayDataset,
    timeUtcMs: number,
    allowCurrentScene: boolean,
    interpolate: boolean
  ) => Promise<ReplayFrame>;
  onSwitchScene: (request: HistorySceneSwitchRequest) => Promise<{ frame: ReplayFrame | null } | null>;
  onExit: () => Promise<void>;
}

interface SeekRequest {
  sequence: number;
  epoch: number;
  dataset: ReplayDataset;
  time: number;
  allowCurrentScene: boolean;
}

interface VersionPrompt {
  dataset: ReplayDataset;
  time: number;
  reason: string;
}

interface QueryLimits { events: number; eventMiB: number }
const DEFAULT_QUERY_LIMITS: QueryLimits = { events: 10_000, eventMiB: 64 };
const MAX_QUERY_EVENTS = 200_000;
const MAX_QUERY_EVENT_MIB = 128;

export function HistoryPanel({
  projectId,
  sceneId,
  sceneName,
  scenes,
  exitLabel,
  simulationRingBuffer,
  controlRef,
  onReplayStateChange,
  onSeek,
  onSwitchScene,
  onExit
}: HistoryPanelProps) {
  const theme = useAppStore((state) => state.theme);
  const contextState = useAppStore((state) => state.contextState);
  const runtimeError = useAppStore((state) => state.runtimeError);
  const readOnly = useAppStore((state) => state.session?.readOnly ?? true);
  const { message } = AntApplication.useApp();
  const [dataset, setDataset] = useState<ReplayDataset | null>(null);
  const [frameState, setFrameState] = useState<{ dataset: ReplayDataset; frame: ReplayFrame } | null>(null);
  const [position, setPosition] = useState<number | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [rangeSceneId, setRangeSceneId] = useState(sceneId);
  const [allowTargetFallback, setAllowTargetFallback] = useState(false);
  const [timeZone, setTimeZone] = useState<HistoryTimeZone>('local');
  const [rangeStart, setRangeStart] = useState(() => toTimeInput(Date.now() - 24 * 60 * 60 * 1000));
  const [rangeEnd, setRangeEnd] = useState(() => toTimeInput(Date.now()));
  const [exactRange, setExactRange] = useState<{ sceneId: Id; startUtcMs: number; endUtcMsExclusive: number } | null>(null);
  const [capabilities, setCapabilities] = useState<HistoryCapabilities | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(false);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [capabilitiesAttempt, setCapabilitiesAttempt] = useState(0);
  const [deviceScope, setDeviceScope] = useState<'all' | 'selected'>('all');
  const [deviceIdsText, setDeviceIdsText] = useState('');
  const [maxEvents, setMaxEvents] = useState<number | null>(DEFAULT_QUERY_LIMITS.events);
  const [maxEventMiB, setMaxEventMiB] = useState<number | null>(DEFAULT_QUERY_LIMITS.eventMiB);
  const [queryLoading, setQueryLoading] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [queryProgress, setQueryProgress] = useState('');
  const [queryError, setQueryError] = useState<string | null>(null);
  const [dataChange, setDataChange] = useState<'changed' | 'possible' | null>(null);
  const [auditRecorded, setAuditRecorded] = useState<boolean | null>(null);
  const [monitorError, setMonitorError] = useState<string | null>(null);
  const [seekError, setSeekError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [exitError, setExitError] = useState<string | null>(null);
  const [seeking, setSeeking] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [speed, setSpeed] = useState(1);
  const [interpolate, setInterpolate] = useState(true);
  const [fallbackAllowed, setFallbackAllowed] = useState(false);
  const [versionPrompt, setVersionPrompt] = useState<VersionPrompt | null>(null);
  const [versionBanner, setVersionBanner] = useState<VersionPrompt | null>(null);
  const [exiting, setExiting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const alive = useRef(false);
  const scopeSequence = useRef(0);
  const bootstrappedScopeRef = useRef<string | null>(null);
  const datasetRef = useRef<ReplayDataset | null>(null);
  const datasetLimits = useRef<QueryLimits>(DEFAULT_QUERY_LIMITS);
  const watchedSnapshot = useRef<{ dataset: ReplayDataset; version: number | null } | null>(null);
  const confirmedFrame = useRef<{ dataset: ReplayDataset; frame: ReplayFrame } | null>(null);
  const positionRef = useRef<number | null>(null);
  const clockPositionRef = useRef<number | null>(null);
  const interpolateRef = useRef(true);
  interpolateRef.current = interpolate;
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;
  const querySequence = useRef(0);
  const loadingQuery = useRef<{ sequence: number; query: HistoryQuery; changed: boolean } | null>(null);
  const activeQuery = useRef<Id | null>(null);
  const unclosedQueries = useRef(new Set<Id>());
  const startingQueries = useRef(new Set<Promise<Id>>());
  const closingQueries = useRef(new Map<Id, Promise<void>>());
  const seekSequence = useRef(0);
  const seekEpoch = useRef(0);
  const pendingSeek = useRef<SeekRequest | null>(null);
  const seekDrain = useRef<Promise<void> | null>(null);
  const playingRef = useRef(false);
  const contextInterrupted = useRef(false);
  const renderInterrupted = useRef(false);
  const fallbackRef = useRef(false);
  const exitingRef = useRef(false);
  const switchingRef = useRef(false);

  function pause() {
    playingRef.current = false;
    if (alive.current) setPlaying(false);
  }

  function closeQuery(queryId: Id): Promise<void> {
    const existing = closingQueries.current.get(queryId);
    if (existing) return existing;
    if (!unclosedQueries.current.has(queryId)) return Promise.resolve();
    const operation = (async () => {
      try {
        unwrap(await bridge().history.cancel(queryId));
        unclosedQueries.current.delete(queryId);
        if (activeQuery.current === queryId) activeQuery.current = null;
        if (alive.current && unclosedQueries.current.size === 0) setCancelError(null);
      } catch (failure) {
        const detail = `取消历史查询失败：${errorText(failure)}`;
        if (alive.current) setCancelError(detail);
        void message.error(detail);
        throw failure;
      }
    })().finally(() => {
      closingQueries.current.delete(queryId);
    });
    closingQueries.current.set(queryId, operation);
    return operation;
  }

  // 同项目内切换场景时保留回放，只有项目变化或面板卸载才重置。
  useEffect(() => {
    alive.current = true;
    scopeSequence.current += 1;
    bootstrappedScopeRef.current = null;
    exitingRef.current = false;
    switchingRef.current = false;
    playingRef.current = false;
    fallbackRef.current = false;
    datasetRef.current = null;
    datasetLimits.current = DEFAULT_QUERY_LIMITS;
    watchedSnapshot.current = null;
    confirmedFrame.current = null;
    positionRef.current = null;
    clockPositionRef.current = null;
    setDataset(null);
    setFrameState(null);
    setPosition(null);
    setFallbackAllowed(false);
    setVersionPrompt(null);
    setVersionBanner(null);
    setPlaying(false);
    setSeeking(false);
    setQueryLoading(false);
    setSwitching(false);
    setQueryProgress('');
    setExiting(false);
    setQueryError(null);
    setDataChange(null);
    setAuditRecorded(null);
    setMonitorError(null);
    setSeekError(null);
    setCancelError(null);
    setExitError(null);
    setNotice(null);
    setRangeOpen(false);
    setRangeSceneId(sceneId);
    setAllowTargetFallback(false);
    setTimeZone('local');
    const now = Date.now();
    setRangeStart(toTimeInput(now - 24 * 60 * 60 * 1000));
    setRangeEnd(toTimeInput(now));
    setExactRange(null);
    setDeviceScope('all');
    setDeviceIdsText('');
    setMaxEvents(DEFAULT_QUERY_LIMITS.events);
    setMaxEventMiB(DEFAULT_QUERY_LIMITS.eventMiB);
    const unsubscribe = bridge().history.onChanged((change) => {
      if (!alive.current || change.projectId !== projectId) return;
      const pending = loadingQuery.current;
      if (pending && change.sceneId === pending.query.sceneId && change.fromUtcMs < pending.query.endUtcMsExclusive) pending.changed = true;
      const current = datasetRef.current;
      if (current && !isRingBufferDataset(current) && change.sceneId === current.query.sceneId && change.fromUtcMs < current.query.endUtcMsExclusive) {
        setDataChange('changed');
        pause();
      }
    });
    return () => {
      unsubscribe();
      alive.current = false;
      loadingQuery.current = null;
      watchedSnapshot.current = null;
      scopeSequence.current += 1;
      playingRef.current = false;
      querySequence.current += 1;
      seekSequence.current += 1;
      seekEpoch.current += 1;
      pendingSeek.current = null;
      for (const queryId of unclosedQueries.current) void closeQuery(queryId).catch(() => undefined);
    };
  }, [projectId]);

  useEffect(() => {
    let active = true;
    setCapabilities(null);
    setCapabilitiesError(null);
    setCapabilitiesLoading(true);
    void bridge().history.getCapabilities(projectId, rangeSceneId).then((result) => {
      const value = unwrap(result);
      if (value.projectId !== projectId || value.sceneId !== rangeSceneId) throw new Error('历史来源能力不属于当前场景。');
      if (active) setCapabilities(value);
    }).catch((failure: unknown) => {
      if (active) setCapabilitiesError(errorText(failure));
    }).finally(() => {
      if (active) setCapabilitiesLoading(false);
    });
    return () => { active = false; };
  }, [projectId, rangeSceneId, capabilitiesAttempt]);

  function drainSeeks() {
    if (seekDrain.current) return;
    const work = (async () => {
      while (pendingSeek.current && !exitingRef.current) {
        const request = pendingSeek.current;
        pendingSeek.current = null;
        try {
          const frame = await onSeekRef.current(
            request.dataset,
            request.time,
            request.allowCurrentScene,
            interpolateRef.current
          );
          if (!alive.current || request.epoch !== seekEpoch.current || datasetRef.current !== request.dataset || exitingRef.current) continue;
          if (frame.timeUtcMs !== request.time) throw new Error('回放返回的时点与请求不一致，无法确认画面。');
          if (frame.fidelity === 'current-scene' && !request.allowCurrentScene) throw new Error('回放未经确认就返回了当前场景降级结果，已停止显示该结果。');
          confirmedFrame.current = { dataset: request.dataset, frame };
          setFrameState(confirmedFrame.current);
          setSeeking(request.sequence !== seekSequence.current);
          setSeekError(null);
        } catch (failure) {
          if (!alive.current || request.epoch !== seekEpoch.current || datasetRef.current !== request.dataset || exitingRef.current) continue;
          pause();
          pendingSeek.current = null;
          seekEpoch.current += 1;
          const previous = confirmedFrame.current;
          if (previous && previous.dataset === request.dataset) {
            positionRef.current = previous.frame.timeUtcMs;
            clockPositionRef.current = previous.frame.timeUtcMs;
            setPosition(previous.frame.timeUtcMs);
          }
          setSeeking(false);
          setSeekError(`历史定位失败，保留上次可用画面：${errorText(failure)}`);
        }
      }
    })();
    seekDrain.current = work;
    void work.finally(() => {
      if (seekDrain.current === work) seekDrain.current = null;
      if (pendingSeek.current && !exitingRef.current && alive.current) drainSeeks();
    });
  }

  function requestSeek(targetDataset: ReplayDataset, value: number, allowCurrentScene: boolean, origin: 'manual' | 'playback' = 'manual'): boolean {
    if (exitingRef.current || useAppStore.getState().contextState !== 'ready') return false;
    const time = Math.max(targetDataset.query.startUtcMs, Math.min(targetDataset.query.endUtcMsExclusive - 1, Math.round(value)));
    if (origin === 'manual') seekEpoch.current += 1;
    const sequence = ++seekSequence.current;
    pendingSeek.current = null;
    positionRef.current = time;
    clockPositionRef.current = value;
    setPosition(time);
    setSeekError(null);
    const matchingVersions = targetDataset.versions.filter((version) => version.effectiveFromUtcMs <= time && (version.effectiveToUtcMs === null || time < version.effectiveToUtcMs));
    if (!allowCurrentScene && matchingVersions.length !== 1) {
      pause();
      seekEpoch.current += 1;
      if (seekDrain.current) {
        confirmedFrame.current = null;
        setFrameState(null);
      }
      setSeeking(false);
      setVersionBanner({
        dataset: targetDataset,
        time,
        reason: matchingVersions.length === 0 ? '该时点没有可用的历史场景版本（可在下方确认使用当前场景降级回放）。' : '该时点存在多个重叠的历史场景版本，无法确定应使用哪一个。'
      });
      return false;
    }
    setVersionBanner(null);
    setVersionPrompt(null);
    pendingSeek.current = { sequence, epoch: seekEpoch.current, dataset: targetDataset, time, allowCurrentScene };
    setSeeking(true);
    drainSeeks();
    return true;
  }

  function loadRingBufferDataset(rbDataset: ReplayDataset) {
    pause();
    seekSequence.current += 1;
    seekEpoch.current += 1;
    pendingSeek.current = null;
    datasetRef.current = rbDataset;
    watchedSnapshot.current = null;
    fallbackRef.current = false;
    setFallbackAllowed(false);
    setDataChange(null);
    setAuditRecorded(null);
    setMonitorError(null);
    setQueryError(null);
    setVersionBanner(null);
    setVersionPrompt(null);
    setDataset(rbDataset);
    const targetTime = rbDataset.query.startUtcMs;
    setPosition(targetTime);
    positionRef.current = targetTime;
    clockPositionRef.current = targetTime;
    setNotice('已自动加载本次会话的内存仿真缓存（未持久化到 SQLite）。');
    requestSeek(rbDataset, targetTime, false);
  }

  useEffect(() => {
    if (contextState !== 'ready') {
      if (contextInterrupted.current) return;
      contextInterrupted.current = true;
      pause();
      seekSequence.current += 1;
      seekEpoch.current += 1;
      pendingSeek.current = null;
      confirmedFrame.current = null;
      setFrameState(null);
      setSeeking(false);
      setNotice('图形上下文不可用，历史回放已暂停；恢复后会重新确认当前时点。');
    } else if (contextInterrupted.current) {
      contextInterrupted.current = false;
      const current = datasetRef.current;
      if (current && positionRef.current !== null && (current.events.length || current.versions.length || current.checkpoints.length)) {
        requestSeek(current, positionRef.current, fallbackRef.current);
      }
      setNotice('图形上下文已恢复，历史回放保持暂停。');
    }
  }, [contextState]);

  useEffect(() => {
    if (runtimeError) {
      renderInterrupted.current = true;
      pause();
      setNotice('场景运行异常，历史回放已暂停；请先恢复视口。');
    } else if (renderInterrupted.current) {
      renderInterrupted.current = false;
      setNotice('视口已恢复，历史回放保持暂停。');
    }
  }, [runtimeError]);

  useEffect(() => {
    if (!readOnly || !dataset || isRingBufferDataset(dataset) || dataChange) return;
    const watched = watchedSnapshot.current;
    if (!watched || watched.dataset !== dataset) return;
    let cancelled = false;
    let checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const version = unwrap(await bridge().history.dataVersion(projectId));
        if (version !== null && (!Number.isSafeInteger(version) || version < 0)) throw new Error('历史数据库版本无效。');
        if (cancelled || watchedSnapshot.current !== watched) return;
        setMonitorError(null);
        if (version !== watched.version) {
          setDataChange((previous) => previous ?? 'possible');
          pause();
        }
      } catch (failure) {
        if (!cancelled && watchedSnapshot.current === watched) {
          setMonitorError(errorText(failure));
          pause();
        }
      } finally { checking = false; }
    };
    void check();
    const timer = setInterval(() => void check(), 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [readOnly, dataset, dataChange, projectId]);

  function seekFromControl(time: number) {
    const current = datasetRef.current;
    if (!current || exitingRef.current) return;
    pause();
    setNotice(null);
    requestSeek(current, time, fallbackRef.current);
  }

  async function loadRange(query: HistoryQuery, resume?: { time: number; allowCurrentScene: boolean }, allowTarget = false, limits: QueryLimits = datasetLimits.current) {
    if (!alive.current || exitingRef.current) return;
    const sequence = ++querySequence.current;
    const pending = { sequence, query, changed: false };
    loadingQuery.current = pending;
    pause();
    setNotice(null);
    setQueryLoading(true);
    setQueryProgress('正在建立查询');
    setQueryError(null);
    if (activeQuery.current) void closeQuery(activeQuery.current).catch(() => undefined);
    let queryId: Id | null = null;
    try {
      const source = unwrap(await bridge().history.getCapabilities(query.projectId, query.sceneId));
      if (source.projectId !== query.projectId || source.sceneId !== query.sceneId) throw new Error('历史来源能力与查询场景不一致。');
      if (source.state === 'unavailable' || !source.permissions.canRead) throw new Error(source.reason ?? '当前历史来源不可读取。');
      if (!alive.current || sequence !== querySequence.current || exitingRef.current) return;
      const starting = bridge().history.startQuery(query).then((response) => {
        const id = unwrap(response).queryId;
        unclosedQueries.current.add(id);
        return id;
      });
      startingQueries.current.add(starting);
      try { queryId = await starting; }
      finally { startingQueries.current.delete(starting); }
      if (!alive.current || sequence !== querySequence.current || exitingRef.current) return;
      activeQuery.current = queryId;
      const pages: HistoryPage[] = [];
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      let count = 0;
      let eventBytes = 0;
      while (true) {
        const page: HistoryPage = unwrap(await bridge().history.readPage(queryId, cursor));
        if (!alive.current || sequence !== querySequence.current || exitingRef.current) return;
        if (page.queryId !== queryId) throw new Error('历史服务返回了不属于当前查询的数据页。');
        if (page.databaseVersion !== null && (!Number.isSafeInteger(page.databaseVersion) || page.databaseVersion < 0)) throw new Error('历史数据库版本无效。');
        if (page.auditRecorded !== null && typeof page.auditRecorded !== 'boolean') throw new Error('历史读取审计状态无效。');
        if (pages.length && (page.databaseVersion !== pages[0].databaseVersion || page.auditRecorded !== pages[0].auditRecorded)) throw new Error('历史分页的数据库版本或审计状态不一致，不能合并。');
        count += page.events.length;
        if (count > limits.events || (count === limits.events && page.nextCursor !== null)) {
          throw new Error(`历史事件超过本次 ${limits.events} 条上限，未显示不完整结果；请缩小范围或调整上限。`);
        }
        if (!Number.isSafeInteger(page.eventBytes) || page.eventBytes < 0) throw new Error('历史分页的事件大小无效。');
        eventBytes += page.eventBytes;
        if (eventBytes > limits.eventMiB * 1024 * 1024) {
          throw new Error(`历史事件数据超过本次 ${limits.eventMiB} MiB 上限，未显示不完整结果；请缩小范围或调整上限。`);
        }
        pages.push(page);
        setQueryProgress(`已读取 ${pages.length} 页，${count} 条事件`);
        if (page.nextCursor === null) break;
        if (!page.nextCursor || seenCursors.has(page.nextCursor)) throw new Error('历史分页游标无效或重复，已停止查询。');
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      const result = assembleDataset(query, pages);
      if (!alive.current || sequence !== querySequence.current || exitingRef.current) return;
      const changingScene = query.sceneId !== sceneId;
      let targetTime = Math.max(query.startUtcMs, Math.min(query.endUtcMsExclusive - 1, resume?.time ?? query.startUtcMs));
      const allowCurrentScene = changingScene ? allowTarget : resume?.allowCurrentScene ?? false;
      let switched: { frame: ReplayFrame | null } | null = null;
      if (changingScene) {
        switchingRef.current = true;
        setSwitching(true);
        setQueryProgress('正在确认并准备目标历史场景。');
        pendingSeek.current = null;
        if (seekDrain.current) await seekDrain.current;
        if (!alive.current || sequence !== querySequence.current || exitingRef.current) return;
        seekSequence.current += 1;
        seekEpoch.current += 1;
        const previous = confirmedFrame.current;
        const previousTime = previous && previous.dataset === datasetRef.current ? previous.frame.timeUtcMs : positionRef.current;
        targetTime = Math.max(query.startUtcMs, Math.min(query.endUtcMsExclusive - 1, previousTime ?? query.startUtcMs));
        switched = await onSwitchScene({ dataset: result, timeUtcMs: targetTime, allowCurrentScene,
          previous: previous && previous.dataset === datasetRef.current ? previous : null });
        if (!switched) {
          if (alive.current && sequence === querySequence.current) setNotice('已取消场景切换，保留原回放。');
          return;
        }
        if (!alive.current || sequence !== querySequence.current || exitingRef.current) return;
      }
      seekSequence.current += 1;
      seekEpoch.current += 1;
      pendingSeek.current = null;
      datasetRef.current = result;
      datasetLimits.current = { ...limits };
      watchedSnapshot.current = { dataset: result, version: pages[0].databaseVersion };
      fallbackRef.current = allowCurrentScene;
      setFallbackAllowed(allowCurrentScene);
      setDataChange(pending.changed ? 'changed' : null);
      setAuditRecorded(pages[0].auditRecorded);
      setMonitorError(null);
      setDataset(result);
      setPosition(targetTime);
      positionRef.current = targetTime;
      clockPositionRef.current = targetTime;
      setRangeOpen(false);
      setVersionPrompt(null);
      setVersionBanner(null);
      setSeekError(null);
      const hasData = result.events.length > 0 || result.versions.length > 0 || result.checkpoints.length > 0;
      if (changingScene) {
        confirmedFrame.current = switched?.frame ? { dataset: result, frame: switched.frame } : null;
        setFrameState(confirmedFrame.current);
        setSeeking(false);
        if (hasData && !switched?.frame) {
          const matching = result.versions.filter((version) => version.effectiveFromUtcMs <= targetTime && (version.effectiveToUtcMs === null || targetTime < version.effectiveToUtcMs));
          setVersionBanner({
            dataset: result,
            time: targetTime,
            reason: matching.length === 0 ? '该时点没有可用的历史场景版本（可在下方确认使用当前场景降级回放）。' : '该时点存在多个重叠的历史场景版本，无法确定应使用哪一个。'
          });
        }
      } else if (hasData) requestSeek(result, targetTime, allowCurrentScene);
      else setSeeking(false);
    } catch (failure) {
      if (alive.current && sequence === querySequence.current && !exitingRef.current) setQueryError(`历史查询失败：${errorText(failure)}`);
    } finally {
      if (queryId) await closeQuery(queryId).catch(() => undefined);
      if (loadingQuery.current === pending) {
        loadingQuery.current = null;
        switchingRef.current = false;
        if (alive.current && sequence === querySequence.current && !exitingRef.current) setSwitching(false);
      }
      if (alive.current && sequence === querySequence.current && !exitingRef.current) setQueryLoading(false);
    }
  }

  function cancelLoading() {
    if (switchingRef.current) return;
    querySequence.current += 1;
    loadingQuery.current = null;
    if (activeQuery.current) void closeQuery(activeQuery.current).catch(() => undefined);
    setQueryLoading(false);
    setQueryProgress('');
    setNotice('查询已取消，保留上次可用的回放。');
  }

  function submitRange() {
    try {
      if (maxEvents === null || !Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > MAX_QUERY_EVENTS ||
          maxEventMiB === null || !Number.isSafeInteger(maxEventMiB) || maxEventMiB < 1 || maxEventMiB > MAX_QUERY_EVENT_MIB) {
        throw new Error(`事件数上限须为 1 至 ${MAX_QUERY_EVENTS} 的整数，事件大小上限须为 1 至 ${MAX_QUERY_EVENT_MIB} MiB 的整数。`);
      }
      const query: HistoryQuery = exactRange?.sceneId === rangeSceneId
        ? { projectId, sceneId: rangeSceneId, startUtcMs: exactRange.startUtcMs, endUtcMsExclusive: exactRange.endUtcMsExclusive }
        : makeRange(projectId, rangeSceneId, rangeStart, rangeEnd, timeZone);
      if (deviceScope === 'selected') {
        const deviceIds = [...new Set(deviceIdsText.split(/\r?\n/).filter((id) => id.length > 0))];
        if (!deviceIds.length) throw new Error('请输入至少一个设备 ID，或选择全部设备。');
        if (deviceIds.length > 10_000 || deviceIds.some((id) => id.length > 300)) {
          throw new Error('设备范围最多包含 10000 个 ID，每个 ID 最多 300 个字符。');
        }
        query.deviceIds = deviceIds;
      }
      void loadRange(query, undefined, allowTargetFallback, { events: maxEvents, eventMiB: maxEventMiB });
    } catch (failure) { setQueryError(errorText(failure)); }
  }

  function togglePlay() {
    const current = datasetRef.current;
    if (!current || positionRef.current === null || runtimeError) return;
    if (playingRef.current) { pause(); return; }
    let time = positionRef.current;
    if (direction === 1 && time >= current.query.endUtcMsExclusive - 1) time = current.query.startUtcMs;
    if (direction === -1 && time <= current.query.startUtcMs) time = current.query.endUtcMsExclusive - 1;
    if (!requestSeek(current, time, fallbackRef.current)) return;
    setNotice(null);
    playingRef.current = true;
    setPlaying(true);
  }

  useEffect(() => {
    if (!playing || !dataset) return;
    if (document.hidden) {
      pause();
      setNotice('窗口在后台，回放已暂停，不会跳过后台时间。');
      return;
    }
    const timer = new Timer();
    timer.connect(document);
    timer.reset();
    let animation = 0;
    const visibility = () => {
      if (document.hidden) {
        pause();
        setNotice('窗口在后台，回放已暂停，不会跳过后台时间。');
      }
    };
    document.addEventListener('visibilitychange', visibility);
    const tick = (timestamp: number) => {
      if (!playingRef.current || document.hidden || positionRef.current === null) return;
      timer.update(timestamp);
      const start = dataset.query.startUtcMs;
      const last = dataset.query.endUtcMsExclusive - 1;
      const next = Math.max(start, Math.min(last, (clockPositionRef.current ?? positionRef.current) + timer.getDelta() * 1000 * speed * direction));
      clockPositionRef.current = next;
      const rounded = Math.round(next);
      if (rounded !== positionRef.current && !requestSeek(dataset, next, fallbackRef.current, 'playback')) return;
      if ((direction === 1 && next >= last) || (direction === -1 && next <= start)) { pause(); return; }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(animation);
      document.removeEventListener('visibilitychange', visibility);
      timer.dispose();
    };
  }, [playing, dataset, speed, direction]);

  async function exitHistory() {
    if (exitingRef.current || switchingRef.current) return;
    exitingRef.current = true;
    const scope = scopeSequence.current;
    setExiting(true);
    setExitError(null);
    pause();
    querySequence.current += 1;
    loadingQuery.current = null;
    seekSequence.current += 1;
    seekEpoch.current += 1;
    pendingSeek.current = null;
    setSeeking(false);
    setQueryLoading(false);
    setQueryProgress('');
    let leaving = false;
    try {
      await Promise.all([
        ...Array.from(unclosedQueries.current, closeQuery),
        ...Array.from(startingQueries.current, (starting) => starting.then(closeQuery, () => undefined)),
      ]);
      if (seekDrain.current) await seekDrain.current;
      if (!alive.current || scope !== scopeSequence.current) return;
      leaving = true;
      await onExit();
    } catch (failure) {
      if (alive.current && scope === scopeSequence.current) {
        if (leaving) { confirmedFrame.current = null; setFrameState(null); }
        setExitError(`${exitLabel}失败：${leaving ? '无法确认当前视口状态：' : '历史查询尚未确认关闭，可重试退出：'}${errorText(failure)}`);
      }
    } finally {
      if (alive.current && scope === scopeSequence.current) {
        exitingRef.current = false;
        setExiting(false);
      }
    }
  }

  const source = capabilities?.projectId === projectId && capabilities.sceneId === rangeSceneId ? capabilities : null;
  const sourceError = capabilitiesError ?? (source?.state === 'unavailable' ? source.reason ?? '本地历史来源不可用。' : null);
  const recordedRange = source?.knownEventRange;
  const knownEventRange = recordedRange && Number.isSafeInteger(recordedRange.startUtcMs) && Number.isSafeInteger(recordedRange.endUtcMsExclusive) &&
    recordedRange.startUtcMs < recordedRange.endUtcMsExclusive && Number.isFinite(new Date(recordedRange.startUtcMs).getTime()) && Number.isFinite(new Date(recordedRange.endUtcMsExclusive).getTime())
    ? recordedRange : null;
  const rangeInputs = knownEventRange ? { start: toTimeInput(knownEventRange.startUtcMs, timeZone), end: toTimeInput(knownEventRange.endUtcMsExclusive, timeZone) } : null;
  const canUseKnownRange = Boolean(rangeInputs && parseTimeInput(rangeInputs.start, timeZone) !== null && parseTimeInput(rangeInputs.end, timeZone) !== null);

  // 无阻塞首屏自动加载：优先加载 SQLite 已知范围，其次回退内存仿真缓存，均无数据时直接呈现空时间轴。
  useEffect(() => {
    const scopeKey = `${projectId}:${sceneId}`;
    if (bootstrappedScopeRef.current === scopeKey) return;
    if (capabilitiesLoading || queryLoading || datasetRef.current !== null || rangeSceneId !== sceneId) return;
    if (!source && !capabilitiesError) return;

    bootstrappedScopeRef.current = scopeKey;
    if (knownEventRange && source?.permissions.canRead) {
      setExactRange({ sceneId, ...knownEventRange });
      setRangeStart(toTimeInput(knownEventRange.startUtcMs, timeZone));
      setRangeEnd(toTimeInput(knownEventRange.endUtcMsExclusive, timeZone));
      void loadRange(
        { projectId, sceneId, ...knownEventRange },
        { time: knownEventRange.startUtcMs, allowCurrentScene: false }
      );
      return;
    }

    const rbDataset = simulationRingBuffer?.toReplayDataset(projectId, sceneId) ?? null;
    if (rbDataset) {
      loadRingBufferDataset(rbDataset);
    }
  }, [
    projectId,
    sceneId,
    rangeSceneId,
    capabilitiesLoading,
    capabilitiesError,
    source,
    knownEventRange,
    queryLoading,
    simulationRingBuffer,
    timeZone
  ]);

  const frame = frameState && frameState.dataset === dataset ? frameState.frame : null;

  useEffect(() => {
    if (controlRef) {
      controlRef.current = {
        seek(utcMs, play) {
          const current = datasetRef.current;
          if (!current || exitingRef.current) return;
          setNotice(null);
          const ok = requestSeek(current, utcMs, fallbackRef.current, 'manual');
          if (play === true && ok && !playingRef.current) {
            playingRef.current = true;
            setPlaying(true);
          } else if (play === false && playingRef.current) {
            pause();
          }
        }
      };
    }
    return () => {
      if (controlRef) controlRef.current = null;
    };
  }, [controlRef]);

  useEffect(() => {
    onReplayStateChange?.({
      timeCursorUtcMs: position,
      timeRange: dataset ? { startUtcMs: dataset.query.startUtcMs, endUtcMsExclusive: dataset.query.endUtcMsExclusive } : null,
      frame,
      playing
    });
  }, [position, dataset, frame, playing, onReplayStateChange]);

  useEffect(() => () => {
    onReplayStateChange?.({ timeCursorUtcMs: null, timeRange: null, frame: null, playing: false });
  }, [onReplayStateChange]);

  function changeTimeZone(next: HistoryTimeZone) {
    try {
      const exact = exactRange?.sceneId === rangeSceneId ? exactRange : undefined;
      const converted = convertRangeTimeZone(rangeStart, rangeEnd, timeZone, next, exact);
      setRangeStart(converted.start);
      setRangeEnd(converted.end);
      setExactRange({ sceneId: rangeSceneId, startUtcMs: converted.startUtcMs, endUtcMsExclusive: converted.endUtcMsExclusive });
      setTimeZone(next);
      setQueryError(null);
    } catch (failure) { setQueryError(errorText(failure)); }
  }

  function useKnownEventRange() {
    if (!knownEventRange || !rangeInputs || !canUseKnownRange) return;
    setRangeStart(rangeInputs.start);
    setRangeEnd(rangeInputs.end);
    setExactRange({ sceneId: rangeSceneId, ...knownEventRange });
    setQueryError(null);
  }

  const ringBufferCount = simulationRingBuffer?.getStats(projectId, sceneId).count ?? 0;
  const activeSourceKind: 'sqlite' | 'ring-buffer' | null = dataset
    ? isRingBufferDataset(dataset)
      ? 'ring-buffer'
      : 'sqlite'
    : null;
  const canSwitchSource = Boolean(knownEventRange && source?.permissions.canRead && ringBufferCount > 0);
  const error = [queryError, seekError, cancelError, exitError].filter(Boolean).join(' ');

  return (
    <div className={`history-panel history-content history-theme-${theme}`}>
      {switching && (
        <div className="history-transition" role="status">
          <strong>正在准备目标历史场景</strong>
          <span>请等待查询、场景加载和状态确认完成。</span>
        </div>
      )}
      {!frame && !versionBanner && (
        <div className="history-unconfirmed" role="status">
          <strong>{queryLoading || capabilitiesLoading ? '正在加载历史时间线…' : '尚无可确认的历史画面'}</strong>
          <span>
            {queryLoading || capabilitiesLoading
              ? queryProgress || '正在读取本地历史范围或仿真缓存…'
              : '暂无已定位的历史帧；可通过下方“时间范围与筛选”查询本地记录，或在运行预览启动仿真后进入回溯。'}
          </span>
          {!queryLoading && !capabilitiesLoading && (
            <Button size="small" onClick={() => setRangeOpen(true)}>
              时间范围与筛选
            </Button>
          )}
        </div>
      )}
      {versionBanner && (
        <div className="history-version-banner" role="status">
          <Alert
            type="warning"
            showIcon
            title="缺少对应时刻的历史场景版本"
            description={versionBanner.reason}
          />
          <Button
            size="small"
            type="primary"
            onClick={() => {
              const target = versionBanner;
              fallbackRef.current = true;
              setFallbackAllowed(true);
              setVersionBanner(null);
              requestSeek(target.dataset, target.time, true);
            }}
          >
            使用当前场景降级回放
          </Button>
          <Button size="small" onClick={() => setVersionBanner(null)}>
            关闭提示
          </Button>
        </div>
      )}
      <HistoryInfo
        sceneName={sceneName}
        exitLabel={exitLabel}
        timeZone={timeZone}
        dataset={dataset}
        frame={frame}
        seeking={seeking}
        queryLoading={queryLoading}
        dataChange={dataChange}
        auditRecorded={auditRecorded}
        monitorError={monitorError}
        exiting={exiting}
        switching={switching}
        fallbackAllowed={fallbackAllowed}
        error={error || null}
        onSeek={seekFromControl}
        onExit={() => void exitHistory()}
        onRefresh={() => {
          const current = datasetRef.current;
          if (!current || exitingRef.current) return;
          if (isRingBufferDataset(current)) {
            const refreshed = simulationRingBuffer?.toReplayDataset(projectId, sceneId);
            if (refreshed) loadRingBufferDataset(refreshed);
            return;
          }
          if (positionRef.current !== null) {
            void loadRange(current.query, { time: positionRef.current, allowCurrentScene: fallbackRef.current });
          }
        }}
        onAllowFallback={() => {
          const current = datasetRef.current;
          if (current && positionRef.current !== null) {
            pause();
            setVersionPrompt({
              dataset: current,
              time: positionRef.current,
              reason: '可在历史场景版本缺失时使用当前场景，设备字段仍按实际质量显示。'
            });
          }
        }}
      />
      <HistoryTimeline
        dataset={dataset}
        timeZone={timeZone}
        position={position}
        playing={playing}
        direction={direction}
        speed={speed}
        interpolate={interpolate}
        dataSourceKind={activeSourceKind}
        canSwitchSource={canSwitchSource}
        seeking={seeking}
        disabled={queryLoading || exiting || contextState !== 'ready' || Boolean(runtimeError)}
        onChooseRange={() => {
          pause();
          setRangeSceneId(sceneId);
          setExactRange((range) => (range ? { ...range, sceneId } : null));
          setAllowTargetFallback(false);
          setRangeOpen(true);
        }}
        onSeek={seekFromControl}
        onTogglePlay={togglePlay}
        onToggleDirection={() => setDirection((value) => (value === 1 ? -1 : 1))}
        onSpeedChange={setSpeed}
        onInterpolateChange={(next) => {
          interpolateRef.current = next;
          setInterpolate(next);
          const current = datasetRef.current;
          if (current && positionRef.current !== null && !exitingRef.current) {
            requestSeek(current, positionRef.current, fallbackRef.current);
          }
        }}
        onSwitchSource={(nextKind) => {
          if (nextKind === 'ring-buffer') {
            const rb = simulationRingBuffer?.toReplayDataset(projectId, sceneId);
            if (rb) loadRingBufferDataset(rb);
          } else if (knownEventRange) {
            void loadRange(
              { projectId, sceneId, ...knownEventRange },
              { time: knownEventRange.startUtcMs, allowCurrentScene: false }
            );
          }
        }}
      />
      {notice && <div className="history-notice" role="status">{notice}</div>}
      <Modal
        className="history-range-modal"
        classNames={{ body: 'history-range-modal-body' }}
        title="时间范围与筛选"
        open={rangeOpen}
        closable={!switching}
        mask={{ closable: !switching }}
        keyboard={!switching}
        onCancel={() => {
          if (switchingRef.current) return;
          if (queryLoading) cancelLoading();
          setRangeOpen(false);
        }}
        footer={
          <div className="history-modal-actions">
            <Button
              disabled={switching}
              onClick={() => {
                if (queryLoading) cancelLoading();
                setRangeOpen(false);
              }}
            >
              {queryLoading ? '取消查询' : '取消'}
            </Button>
            <Button
              type="primary"
              onClick={submitRange}
              loading={queryLoading}
              disabled={exiting || switching || capabilitiesLoading || !source?.permissions.canRead}
            >
              查询本地记录
            </Button>
          </div>
        }
        destroyOnHidden
      >
        <div className={`history-content history-theme-${theme}`}>
          <p className="history-intro">查询范围按所选时区输入，存储和查询使用 UTC 毫秒。切换场景时先准备目标查询，并尽量保留当前时点；失败会保留原回放。</p>
          <div className="history-scene-scope">
            <label htmlFor="history-range-scene">回放场景</label>
            <Select
              id="history-range-scene"
              value={rangeSceneId}
              disabled={queryLoading}
              onChange={(value: Id) => {
                setRangeSceneId(value);
                setExactRange((range) => (range ? { ...range, sceneId: value } : null));
                setAllowTargetFallback(false);
                setQueryError(null);
              }}
              options={[
                ...(!scenes.some((item) => item.sceneId === sceneId) ? [{ value: sceneId, label: `${sceneName}（已归档）` }] : []),
                ...scenes.map((item) => ({ value: item.sceneId, label: item.name }))
              ]}
            />
          </div>
          <div className="history-source-summary">
            <strong>本地历史来源能力</strong>
            <p>以下是读取时的能力和权限快照；范围仅表示已记录事件的首尾，不代表连续覆盖或来源身份已验证。</p>
            {capabilitiesLoading || (!sourceError && !source) ? (
              <p role="status">正在读取来源能力…</p>
            ) : sourceError ? (
              <>
                <Alert type="warning" showIcon title="历史来源暂不可用" description={sourceError} className="history-alert" />
                <Button className="history-source-action" size="small" disabled={queryLoading} onClick={() => setCapabilitiesAttempt((value) => value + 1)}>
                  重新读取来源能力
                </Button>
              </>
            ) : source && (
              <>
                <p>权限：{source.permissions.canRead ? '允许读取' : '不可读取'}；项目{source.permissions.canWriteProject ? '可写（采集、清理仍需单独确认）' : '只读'}。读取审计：{source.permissions.readAudit === 'required' ? '查询前必须写入' : source.permissions.readAudit === 'read-only' ? '只读，不写入' : source.permissions.readAudit === 'no-database' ? '无历史库，不创建审计' : '无法确认'}。</p>
                <p>时间存储分辨率：{source.timestampResolutionMs} 毫秒，设备时间精度未知。记录可按源发生时间或接收时刻定位；仅有接收时间的记录不作为已确认设备状态。</p>
                <p>基准快照：部分设备状态；场景与绑定版本：支持归档，已记录 {source.recordedVersions ?? '未知'} 个场景版本；覆盖完整性未知。</p>
                <p>稳定来源事件 ID 仅确认应用生成的模拟记录；外部 ID 与序号不作为可靠的去重或因果顺序依据。</p>
                <p>分页：一致性快照游标，每页最多 {source.pagination.maxEventsPerPage} 条，通常不超过 {source.pagination.targetPageBytes / 1024 ** 2} MiB；单条上限 {source.pagination.maxEventBytes / 1024 ** 2} MiB。数据库格式：{source.schemaVersion ?? '尚未创建'}。</p>
                {knownEventRange ? (
                  <>
                    <p>已知事件范围：{formatTimeWithZone(knownEventRange.startUtcMs, timeZone)} 至 {formatTimeWithZone(knownEventRange.endUtcMsExclusive, timeZone)}（结束不含）。</p>
                    <Button className="history-source-action" size="small" disabled={queryLoading || !canUseKnownRange} onClick={useKnownEventRange}>
                      使用已知事件范围
                    </Button>
                    {!canUseKnownRange && <p>该范围超出所选时区的时间输入框支持范围。</p>}
                  </>
                ) : (
                  <p>{source.state === 'empty' ? '本地历史库尚未创建；查询不会补造此前数据或创建空库。' : '当前没有可确认的事件范围；仍可能有场景版本或缺口。'}</p>
                )}
                <p>远端历史服务尚未配置，当前仅查询本地来源。</p>
              </>
            )}
          </div>
          {rangeSceneId !== sceneId && (
            <div className="history-scene-fallback">
              <Checkbox checked={allowTargetFallback} disabled={queryLoading} onChange={(event) => setAllowTargetFallback(event.target.checked)}>
                允许目标缺失历史版本时使用当前场景
              </Checkbox>
              <p>仅对本次查询有效；降级画面会持续标识，未记录的设备状态仍为未知。</p>
            </div>
          )}
          <HistoryRangeFields
            idPrefix="replay-range"
            start={rangeStart}
            end={rangeEnd}
            timeZone={timeZone}
            onTimeZoneChange={changeTimeZone}
            exactRange={exactRange?.sceneId === rangeSceneId ? exactRange : undefined}
            onStartChange={(value) => { setRangeStart(value); setExactRange(null); }}
            onEndChange={(value) => { setRangeEnd(value); setExactRange(null); }}
            disabled={queryLoading}
          />
          <div className="history-query-limits">
            <div className="history-range-grid">
              <label htmlFor="history-max-events">
                本次事件数上限
                <InputNumber id="history-max-events" min={1} max={MAX_QUERY_EVENTS} precision={0} value={maxEvents} disabled={queryLoading} onChange={setMaxEvents} />
              </label>
              <label htmlFor="history-max-event-mib">
                事件数据上限（MiB）
                <InputNumber id="history-max-event-mib" min={1} max={MAX_QUERY_EVENT_MIB} precision={0} value={maxEventMiB} disabled={queryLoading} onChange={setMaxEventMiB} />
              </label>
            </div>
            <p>超过任一上限会停止查询，不显示截断结果。大小按事件原始 JSON 统计，不含场景版本、资源及运行内存，不能保证内存充足。</p>
          </div>
          <div className="history-device-scope">
            <span id="history-device-scope-label">设备范围</span>
            <Radio.Group
              aria-labelledby="history-device-scope-label"
              value={deviceScope}
              disabled={queryLoading}
              onChange={(event) => { setDeviceScope(event.target.value); setQueryError(null); }}
            >
              <Radio value="all">全部设备</Radio>
              <Radio value="selected">指定设备</Radio>
            </Radio.Group>
            {deviceScope === 'selected' && (
              <>
                <label htmlFor="history-device-ids">设备 ID</label>
                <Input.TextArea
                  id="history-device-ids"
                  rows={3}
                  value={deviceIdsText}
                  disabled={queryLoading}
                  onChange={(event) => { setDeviceIdsText(event.target.value); setQueryError(null); }}
                />
                <p>每行一个设备 ID，区分大小写和空格；空行会被忽略。未选择的设备不会参与此次回放。</p>
              </>
            )}
          </div>
          <Alert type="info" showIcon title="数据来源：本地历史记录" description="仅能查询实际记录的数据；记录未启用、服务停止、断线或休眠期间可能没有数据。" className="history-alert" />
          {queryLoading && <p role="status" className="history-hint">{queryProgress}</p>}
          {queryError && <Alert type="error" showIcon title="查询未完成" description={queryError} className="history-alert" />}
        </div>
      </Modal>
      <Modal
        title="确认使用当前场景"
        open={versionPrompt !== null}
        okText="确认降级回放"
        cancelText="取消"
        onCancel={() => {
          setVersionPrompt(null);
          const previous = confirmedFrame.current;
          if (previous && previous.dataset === datasetRef.current && !seekDrain.current) {
            positionRef.current = previous.frame.timeUtcMs;
            clockPositionRef.current = previous.frame.timeUtcMs;
            setPosition(previous.frame.timeUtcMs);
          }
        }}
        onOk={() => {
          const prompt = versionPrompt;
          if (!prompt) return;
          fallbackRef.current = true;
          setFallbackAllowed(true);
          setVersionPrompt(null);
          setVersionBanner(null);
          requestSeek(prompt.dataset, prompt.time, true);
        }}
        destroyOnHidden
      >
        <div className={`history-content history-theme-${theme}`}>
          <Alert
            type="warning"
            showIcon
            title={versionPrompt?.reason}
            description="确认后仅在所选查询范围内允许“当前场景 + 历史设备数据”。这不是完整历史场景；无法确认的设备字段保持未知，且不会发送设备命令。"
          />
          {versionPrompt && <p className="history-confirm-range">目标时点：{formatTimeWithZone(versionPrompt.time, timeZone)}</p>}
        </div>
      </Modal>
    </div>
  );
}
