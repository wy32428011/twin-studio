import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { ApplicationError } from '../../../shared/errors';
import {
  DesktopConnectionProfileSchema,
  DesktopProjectBindingSchema,
  normalizePlatformBaseUrl,
  type DesktopConnectionProfile,
  type DesktopConnectionSaveInput,
  type DesktopProjectBinding
} from '../../../shared/publish';
import { atomicWrite, canonicalDirectory, digest, isMissing, jsonBytes, parseJson, readProjectFile } from '../../util/files';

const CONNECTIONS_FILE = 'platform-connections/profiles.json';
const BINDINGS_FILE = 'platform-connections/bindings.json';
const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_PROFILES = 50;
const MAX_BINDINGS = 500;

export const DEFAULT_LOOPBACK_PROFILE_ID = '00000000-0000-4000-8000-000000000001';

const ProfilesFileSchema = z.object({
  format: z.literal('twin-studio/platform-connections'),
  schemaVersion: z.literal(1),
  profiles: z.array(DesktopConnectionProfileSchema).max(MAX_PROFILES)
}).strict();

const StoredBindingSchema = DesktopProjectBindingSchema.omit({ resumableSession: true });
export type StoredProjectBinding = z.infer<typeof StoredBindingSchema>;

const BindingsFileSchema = z.object({
  format: z.literal('twin-studio/publish-bindings'),
  schemaVersion: z.literal(1),
  bindings: z.array(StoredBindingSchema).max(MAX_BINDINGS)
}).strict();

function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function defaultLoopbackProfile(): DesktopConnectionProfile {
  return {
    profileId: DEFAULT_LOOPBACK_PROFILE_ID,
    name: '本机回环中台（默认）',
    baseUrl: 'http://127.0.0.1:8080',
    lastVerifiedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z'
  };
}

async function userDataRoot(): Promise<string> {
  const directory = app.getPath('userData');
  await fs.mkdir(directory, { recursive: true });
  return canonicalDirectory(directory);
}

export class ConnectionStore {
  private tail: Promise<void> = Promise.resolve();

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation);
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }

  private async readProfilesUnlocked(): Promise<{ root: string; profiles: DesktopConnectionProfile[]; hash: string | null; persisted: boolean }> {
    const root = await userDataRoot();
    try {
      const bytes = await readProjectFile(root, CONNECTIONS_FILE, MAX_STORE_BYTES);
      const parsed = ProfilesFileSchema.safeParse(parseJson(bytes, '中台连接配置'));
      if (!parsed.success) {
        throw new ApplicationError('INVALID_PUBLISH_CONNECTIONS', '中台连接配置文件损坏，未自动覆盖。', parsed.error.message);
      }
      return { root, profiles: parsed.data.profiles, hash: digest(bytes), persisted: true };
    } catch (error) {
      if (isMissing(error)) {
        return { root, profiles: [defaultLoopbackProfile()], hash: null, persisted: false };
      }
      throw error;
    }
  }

  private async readBindingsUnlocked(): Promise<{ root: string; bindings: StoredProjectBinding[]; hash: string | null }> {
    const root = await userDataRoot();
    try {
      const bytes = await readProjectFile(root, BINDINGS_FILE, MAX_STORE_BYTES);
      const parsed = BindingsFileSchema.safeParse(parseJson(bytes, '项目发布绑定记录'));
      if (!parsed.success) {
        throw new ApplicationError('INVALID_PUBLISH_BINDINGS', '项目发布绑定记录损坏，未自动覆盖。', parsed.error.message);
      }
      return { root, bindings: parsed.data.bindings, hash: digest(bytes) };
    } catch (error) {
      if (isMissing(error)) {
        return { root, bindings: [], hash: null };
      }
      throw error;
    }
  }

  listConnections(): Promise<DesktopConnectionProfile[]> {
    return this.run(async () => {
      const { profiles } = await this.readProfilesUnlocked();
      return structuredClone(profiles);
    });
  }

  getConnection(profileId: string): Promise<DesktopConnectionProfile> {
    return this.run(async () => {
      const { profiles } = await this.readProfilesUnlocked();
      const found = profiles.find((item) => sameId(item.profileId, profileId));
      if (!found) {
        throw new ApplicationError('PUBLISH_CONNECTION_NOT_FOUND', '所选中台连接不存在，请重新选择或添加。');
      }
      return structuredClone(found);
    });
  }

  saveConnection(input: DesktopConnectionSaveInput): Promise<DesktopConnectionProfile> {
    return this.run(async () => {
      const normalizedUrl = normalizePlatformBaseUrl(input.baseUrl);
      const cleanName = input.name.trim().normalize('NFC');
      if (!cleanName || cleanName.length > 200 || cleanName.includes('\0')) {
        throw new ApplicationError('INVALID_ARGUMENT', '中台连接名称不能为空。');
      }
      const { root, profiles, hash } = await this.readProfilesUnlocked();
      const now = new Date().toISOString();
      const next = [...profiles];
      const existingIndex = input.profileId
        ? next.findIndex((item) => sameId(item.profileId, input.profileId!))
        : -1;
      const duplicateUrl = next.find(
        (item, index) => index !== existingIndex && item.baseUrl.toLowerCase() === normalizedUrl.toLowerCase()
      );
      if (duplicateUrl) {
        throw new ApplicationError('PUBLISH_CONNECTION_EXISTS', `中台地址已存在于连接「${duplicateUrl.name}」中。`);
      }

      let saved: DesktopConnectionProfile;
      if (existingIndex >= 0) {
        const previous = next[existingIndex];
        saved = DesktopConnectionProfileSchema.parse({
          profileId: previous.profileId,
          name: cleanName,
          baseUrl: normalizedUrl,
          lastVerifiedAt: previous.baseUrl === normalizedUrl ? previous.lastVerifiedAt : null,
          createdAt: previous.createdAt
        });
        next[existingIndex] = saved;
      } else {
        if (next.length >= MAX_PROFILES) {
          throw new ApplicationError('PUBLISH_CONNECTION_LIMIT', `最多只能保存 ${MAX_PROFILES} 个中台连接。`);
        }
        saved = DesktopConnectionProfileSchema.parse({
          profileId: input.profileId ?? randomUUID(),
          name: cleanName,
          baseUrl: normalizedUrl,
          lastVerifiedAt: null,
          createdAt: now
        });
        next.push(saved);
      }

      const payload = ProfilesFileSchema.parse({
        format: 'twin-studio/platform-connections',
        schemaVersion: 1,
        profiles: next
      });
      await atomicWrite(root, CONNECTIONS_FILE, jsonBytes(payload), hash);
      return structuredClone(saved);
    });
  }

  markVerified(profileId: string, verifiedAt: string): Promise<void> {
    return this.run(async () => {
      const { root, profiles, hash } = await this.readProfilesUnlocked();
      const index = profiles.findIndex((item) => sameId(item.profileId, profileId));
      if (index < 0) return;
      const next = [...profiles];
      next[index] = DesktopConnectionProfileSchema.parse({ ...next[index], lastVerifiedAt: verifiedAt });
      const payload = ProfilesFileSchema.parse({
        format: 'twin-studio/platform-connections',
        schemaVersion: 1,
        profiles: next
      });
      await atomicWrite(root, CONNECTIONS_FILE, jsonBytes(payload), hash);
    });
  }

  removeConnection(profileId: string): Promise<void> {
    return this.run(async () => {
      const { root, profiles, hash } = await this.readProfilesUnlocked();
      const next = profiles.filter((item) => !sameId(item.profileId, profileId));
      const payload = ProfilesFileSchema.parse({
        format: 'twin-studio/platform-connections',
        schemaVersion: 1,
        profiles: next
      });
      await atomicWrite(root, CONNECTIONS_FILE, jsonBytes(payload), hash);

      const { bindings, hash: bindingsHash } = await this.readBindingsUnlocked();
      const filteredBindings = bindings.filter((item) => !sameId(item.profileId, profileId));
      if (filteredBindings.length !== bindings.length) {
        const bindingsPayload = BindingsFileSchema.parse({
          format: 'twin-studio/publish-bindings',
          schemaVersion: 1,
          bindings: filteredBindings
        });
        await atomicWrite(root, BINDINGS_FILE, jsonBytes(bindingsPayload), bindingsHash);
      }
    });
  }

  getBinding(localProjectId: string, profileId: string): Promise<StoredProjectBinding | null> {
    return this.run(async () => {
      const { bindings } = await this.readBindingsUnlocked();
      const found = bindings.find(
        (item) => sameId(item.localProjectId, localProjectId) && sameId(item.profileId, profileId)
      );
      return found ? structuredClone(found) : null;
    });
  }

  saveBinding(binding: StoredProjectBinding): Promise<StoredProjectBinding> {
    return this.run(async () => {
      const validated = StoredBindingSchema.parse(binding);
      const { root, bindings, hash } = await this.readBindingsUnlocked();
      const next = [...bindings];
      const index = next.findIndex(
        (item) => sameId(item.localProjectId, validated.localProjectId) && sameId(item.profileId, validated.profileId)
      );
      if (index >= 0) {
        next[index] = validated;
      } else {
        if (next.length >= MAX_BINDINGS) next.shift();
        next.push(validated);
      }
      const payload = BindingsFileSchema.parse({
        format: 'twin-studio/publish-bindings',
        schemaVersion: 1,
        bindings: next
      });
      await atomicWrite(root, BINDINGS_FILE, jsonBytes(payload), hash);
      return structuredClone(validated);
    });
  }
}
