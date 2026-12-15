import type {
  HistoryAuditCursor,
  HistoryCapabilities,
  HistoryEvent,
  HistoryQuery,
  SceneVersionRecord
} from '../../../shared/types';

export const HISTORY_PAGE_SIZE = 500;
export const HISTORY_PAGE_EVENT_BYTES = 4 * 1024 * 1024;
export const HISTORY_MAX_EVENT_BYTES = 64 * 1024 * 1024;
export type HistoryCapabilitySummary = Pick<HistoryCapabilities, 'schemaVersion' | 'knownEventRange' | 'recordedVersions'>;

export interface HistoryWorkerOptions {
  databasePath: string;
  projectId: string;
  writable: boolean;
}

export interface CaptureStart {
  sessionId: string;
  sceneId: string;
  sceneName: string;
  startedAtUtcMs: number;
  version: SceneVersionRecord | null;
}

export interface HistoryObjectRemoval {
  sha256: string;
  size: number;
}

export interface HistoryPurgeCommit {
  events: number;
  checkpoints: number;
  versions: number;
  objects: HistoryObjectRemoval[];
}

export type HistoryWorkerCommand =
  | { kind: 'startCapture'; capture: CaptureStart }
  | { kind: 'openCoverage'; sessionId: string; timeUtcMs: number }
  | { kind: 'heartbeat'; sessionId: string; timeUtcMs: number }
  | { kind: 'closeCoverage'; sessionId: string; timeUtcMs: number }
  | { kind: 'stopCapture'; sessionId: string; timeUtcMs: number }
  | { kind: 'append'; sessionId: string; events: HistoryEvent[] }
  | { kind: 'startQuery'; queryId: string; query: HistoryQuery }
  | { kind: 'dataVersion' }
  | { kind: 'capabilities'; sceneId: string }
  | { kind: 'auditRead'; query: HistoryQuery }
  | { kind: 'readPage'; queryId: string; cursor?: string }
  | { kind: 'cancelQuery'; queryId: string }
  | { kind: 'listArchives'; currentSceneIds: string[] }
  | { kind: 'listAudit'; sceneId: string; cursor?: HistoryAuditCursor }
  | { kind: 'removeRange'; query: HistoryQuery }
  | { kind: 'purgeScene'; sceneId: string }
  | { kind: 'completeObjectRemoval'; sceneId: string; sha256: string[] }
  | { kind: 'hasAssetReferences'; assetId: string }
  | { kind: 'getAssetFile'; sceneVersionId: string; assetId: string; relativePath: string }
  | { kind: 'dispose' };

export interface HistoryWorkerRequest {
  id: string;
  command: HistoryWorkerCommand;
}

export type HistoryWorkerResponse =
  | { kind: 'ready' }
  | { kind: 'response'; id: string; ok: true; value: unknown }
  | { kind: 'response'; id: string; ok: false; error: { code: string; message: string; detail?: string } }
  | { kind: 'fatal'; error: { code: string; message: string; detail?: string } };
