import { identityTransform } from '@shared/schema';
import type { Id, SceneEntity } from '@shared/types';
import type { SessionCredentials } from '../runtime/useRealtime';

export interface HistoryTarget {
  sceneId: Id;
  sceneName: string;
  returnTo: 'preview' | 'archive';
  currentSceneAvailable: boolean;
}

export interface ProjectLoadIssue {
  title: string;
  detail: string;
  recovery?: boolean;
  resetActiveScene?: boolean;
}

export type SceneTransitionStage = 'confirming' | 'restoring' | 'failed' | null;

export type DashboardPresentationMode = 'off' | 'hud' | 'split' | 'studio';
export type DashboardStudioTab = 'library' | 'workspace';

export const emptyCredentials: SessionCredentials = {
  username: '',
  password: '',
  useSavedCredential: true
};

export function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
    const bridgeErr = error as { message: unknown; detail?: unknown };
    if (typeof bridgeErr.message === 'string') {
      return [bridgeErr.message, typeof bridgeErr.detail === 'string' ? bridgeErr.detail : undefined]
        .filter(Boolean)
        .join('：');
    }
  }
  return error instanceof Error ? error.message : '操作未完成';
}

export function makeEntity(kind: string, name: string, assetId?: Id): SceneEntity {
  const transform = identityTransform();
  if (kind.endsWith('-light')) transform.position = [0, 3, 0];
  return {
    entityId: crypto.randomUUID(),
    name,
    kind,
    folderId: null,
    visible: true,
    locked: false,
    ...(assetId ? { assetId } : {}),
    transform,
    parameters:
      kind === 'patrol-route'
        ? { waypoints: [], loop: false }
        : kind === 'model-generator'
          ? { idPath: 'id', positionPath: 'position', rotationPath: '', scalePath: '', maxInstances: 100 }
          : {},
    components: {}
  };
}
