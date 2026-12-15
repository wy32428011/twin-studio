import type { BrowserWindow } from 'electron';
import type { Id, ProjectSession } from '../shared/types';

export interface MainServicesContext {
  getWindow(): BrowserWindow | null;
  requireProject(projectId: Id): Promise<ProjectSession>;
  isDirty(): boolean;
  isDashboardDirty(): boolean;
  withProjectLock<T>(projectId: Id, action: () => Promise<T>): Promise<T>;
  handle<TArgs extends unknown[], TResult>(
    channel: string,
    handler: (...args: TArgs) => Promise<TResult> | TResult
  ): void;
  emit(channel: string, payload: unknown): void;
}

export interface ManagedMainService {
  closeProject(projectId: Id, closingSession: ProjectSession): Promise<void>;
  dispose(): Promise<void>;
}

export interface ExportMainService extends ManagedMainService {
  hasActiveTasks(): boolean;
  hasPendingReports(): boolean;
  settleAfterRendererFailure(): Promise<string[]>;
}

export interface PublishMainService extends ManagedMainService {
  hasActiveTasks(): boolean;
  hasPendingReports(): boolean;
  settleAfterRendererFailure(): Promise<string[]>;
}

export interface TelemetryMainService extends ManagedMainService {
  hasActiveHistoryExports(): boolean;
  hasPendingHistoryExportReports(): boolean;
  settleHistoryExportsAfterRendererFailure(): Promise<string[]>;
  hasHistoricalAssetReferences(projectId: Id, assetId: Id): Promise<boolean>;
  resolveHistoricalAsset(projectId: Id, sceneVersionId: Id, assetId: Id, relativePath: string): Promise<string>;
}
