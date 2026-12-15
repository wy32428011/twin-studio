import { app } from 'electron';
import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { ApplicationError } from '../../../shared/errors';
import { MAX_SAFE_REVISION, type DesktopProjectBinding } from '../../../shared/publish';
import { atomicWrite, canonicalDirectory, digest, isMissing, jsonBytes, parseJson, projectPath, readProjectFile } from '../../util/files';

const MAX_CHECKPOINT_BYTES = 16 * 1024 * 1024;
const Uuid = z.string().uuid();
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const IsoTimestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)));

export const PublishResumeCheckpointSchema = z.object({
  format: z.literal('twin-studio/publish-resume'),
  schemaVersion: z.literal(1),
  localProjectId: Uuid,
  profileId: Uuid,
  remoteProjectId: Uuid,
  sessionId: Uuid,
  idempotencyKey: Uuid,
  commitIdempotencyKey: Uuid,
  snapshotDigest: Sha256Hex,
  expectedProjectRevision: z.number().int().nonnegative().max(MAX_SAFE_REVISION),
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
  completedChunks: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  receivedChunksByBlob: z.record(Sha256Hex, z.array(z.number().int().nonnegative())),
  completedBlobs: z.array(Sha256Hex),
  uploadedDocuments: z.array(z.string().max(300))
}).strict();

export type PublishResumeCheckpoint = z.infer<typeof PublishResumeCheckpointSchema>;

function checkpointRelativePath(localProjectId: string): string {
  const safeId = Uuid.parse(localProjectId).toLowerCase();
  return `publish-sessions/${safeId}.json`;
}

async function userDataRoot(): Promise<string> {
  const directory = app.getPath('userData');
  await fs.mkdir(directory, { recursive: true });
  return canonicalDirectory(directory);
}

export class ResumeStore {
  private tail: Promise<void> = Promise.resolve();

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation);
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }

  load(localProjectId: string, profileId?: string): Promise<PublishResumeCheckpoint | null> {
    return this.run(async () => {
      const root = await userDataRoot();
      const relative = checkpointRelativePath(localProjectId);
      try {
        const bytes = await readProjectFile(root, relative, MAX_CHECKPOINT_BYTES);
        const parsed = PublishResumeCheckpointSchema.safeParse(parseJson(bytes, '发布断点记录'));
        if (!parsed.success) return null;
        if (profileId && parsed.data.profileId.toLowerCase() !== profileId.toLowerCase()) return null;
        return structuredClone(parsed.data);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    });
  }

  save(checkpoint: PublishResumeCheckpoint): Promise<void> {
    return this.run(async () => {
      const parsed = PublishResumeCheckpointSchema.parse(checkpoint);
      const root = await userDataRoot();
      const relative = checkpointRelativePath(parsed.localProjectId);
      let previousHash: string | null = null;
      try {
        const existing = await readProjectFile(root, relative, MAX_CHECKPOINT_BYTES);
        previousHash = digest(existing);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      await atomicWrite(root, relative, jsonBytes(parsed), previousHash);
    });
  }

  clear(localProjectId: string, profileId?: string): Promise<void> {
    return this.run(async () => {
      const root = await userDataRoot();
      const relative = checkpointRelativePath(localProjectId);
      try {
        if (profileId) {
          const bytes = await readProjectFile(root, relative, MAX_CHECKPOINT_BYTES);
          const parsed = PublishResumeCheckpointSchema.safeParse(parseJson(bytes, '发布断点记录'));
          if (parsed.success && parsed.data.profileId.toLowerCase() !== profileId.toLowerCase()) {
            return;
          }
        }
        const target = await projectPath(root, relative);
        const stat = await fs.lstat(target);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new ApplicationError('UNSAFE_LINK', '发布断点路径不安全，拒绝删除。', relative);
        }
        await fs.unlink(target);
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
    });
  }
}

export function toResumableSummary(
  checkpoint: PublishResumeCheckpoint | null
): DesktopProjectBinding['resumableSession'] {
  if (!checkpoint) return null;
  return {
    sessionId: checkpoint.sessionId,
    idempotencyKey: checkpoint.idempotencyKey,
    snapshotDigest: checkpoint.snapshotDigest,
    createdAt: checkpoint.createdAt,
    completedChunks: checkpoint.completedChunks,
    totalChunks: checkpoint.totalChunks
  };
}
