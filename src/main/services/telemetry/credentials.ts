import { app, dialog, safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { ApplicationError } from '../../../shared/errors';
import type { MqttCredentialEntry, ProjectSession } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { atomicWrite, canonicalDirectory, digest, isMissing, projectPath, readProjectFile } from '../../util/files';

const Id = z.string().uuid();
const StoredCredential = z.object({
  version: z.literal(1), credentialRef: Id, projectId: Id, sceneId: Id,
  url: z.string().max(2000), username: z.string().max(500), password: z.string().max(10_000)
}).strict();

function secureUrl(value: string): string {
  try {
    const url = new URL(value);
    if (!['mqtts:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) throw new Error();
    return url.href;
  } catch {
    throw new ApplicationError('MQTT_CREDENTIAL_TLS_REQUIRED', '本机保存的凭据只能用于不含账号或参数的 mqtts / wss 加密地址。');
  }
}

export class MqttCredentialStore {
  constructor(private readonly context: MainServicesContext) {}

  private async checkProject(projectId: string) {
    Id.parse(projectId);
    const session = await this.context.requireProject(projectId);
    if (session.project.projectId !== projectId) throw new ApplicationError('PROJECT_NOT_AUTHORIZED', '项目不属于当前授权会话。');
    return session;
  }

  private async checkScene(projectId: string, sceneId: string, writable = false): Promise<ProjectSession> {
    Id.parse(sceneId);
    const session = await this.checkProject(projectId);
    if (!session.project.scenes.some((scene) => scene.sceneId === sceneId)) {
      throw new ApplicationError('SCENE_NOT_FOUND', '场景不属于当前授权项目。');
    }
    if (writable && (session.readOnly || session.recoveryRequired)) throw new ApplicationError('PROJECT_READ_ONLY', '项目当前为只读，不能更改场景凭据关联。');
    return session;
  }

  private async encryptionAvailable(): Promise<boolean> {
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) return false;
      if (process.platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend())) return false;
      return true;
    } catch {
      return false;
    }
  }

  private async root(): Promise<string> {
    return canonicalDirectory(app.getPath('userData'));
  }

  private directory(projectId: string, sceneId: string): string {
    return `mqtt-credentials/${projectId}/${sceneId}`;
  }

  private filename(projectId: string, sceneId: string, credentialRef: string): string {
    Id.parse(credentialRef);
    return `${this.directory(projectId, sceneId)}/${credentialRef}.bin`;
  }

  async list(projectId: string, sceneId: string): Promise<string[]> {
    await this.checkScene(projectId, sceneId);
    const root = await this.root();
    try {
      const directory = await projectPath(root, this.directory(projectId, sceneId));
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const refs = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.bin') && Id.safeParse(entry.name.slice(0, -4)).success)
        .map((entry) => entry.name.slice(0, -4)).sort();
      return refs;
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  async listProject(projectId: string): Promise<MqttCredentialEntry[]> {
    await this.checkProject(projectId);
    const root = await this.root();
    let directories: import('node:fs').Dirent[];
    try { directories = await fs.readdir(await projectPath(root, `mqtt-credentials/${projectId}`), { withFileTypes: true }); }
    catch (error) { if (isMissing(error)) return []; throw error; }
    const result: MqttCredentialEntry[] = [];
    for (const directory of directories) {
      if (!directory.isDirectory() || !Id.safeParse(directory.name).success) continue;
      let files: import('node:fs').Dirent[];
      try { files = await fs.readdir(await projectPath(root, this.directory(projectId, directory.name)), { withFileTypes: true }); }
      catch (error) { if (isMissing(error)) continue; throw error; }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.bin')) continue;
        const credentialRef = file.name.slice(0, -4);
        if (!Id.safeParse(credentialRef).success) continue;
        result.push({ sceneId: directory.name, credentialRef });
      }
    }
    return result.sort((left, right) => left.sceneId.localeCompare(right.sceneId) || left.credentialRef.localeCompare(right.credentialRef));
  }

  async save(projectId: string, sceneId: string, rawUrl: string, username: string, password: string): Promise<string> {
    const original = await this.checkScene(projectId, sceneId, true);
    const url = secureUrl(rawUrl);
    if (!username && !password) throw new ApplicationError('MQTT_CREDENTIAL_EMPTY', '请输入要保存的用户名或密码。');
    if (!await this.encryptionAvailable()) throw new ApplicationError('MQTT_CREDENTIAL_UNAVAILABLE', '系统安全存储不可用，未保存凭据。');
    const credentialRef = randomUUID();
    const value = StoredCredential.parse({ version: 1, credentialRef, projectId, sceneId, url, username, password });
    let encrypted: Buffer;
    try { encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value)); }
    catch { throw new ApplicationError('MQTT_CREDENTIAL_ENCRYPT_FAILED', '系统无法加密凭据，未保存。'); }
    return this.context.withProjectLock(projectId, async () => {
      const current = await this.checkScene(projectId, sceneId, true);
      if (current.rootPath !== original.rootPath) throw new ApplicationError('PROJECT_CHANGED', '项目已切换，未保存本机凭据。');
      const root = await this.root();
      await atomicWrite(root, this.filename(projectId, sceneId, credentialRef), encrypted, null);
      return credentialRef;
    });
  }

  async remove(projectId: string, sceneId: string, credentialRef: string): Promise<void> {
    const original = await this.checkProject(projectId);
    Id.parse(sceneId);
    Id.parse(credentialRef);
    const window = this.context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用，无法确认删除凭据。');
    const sceneName = original.project.scenes.find((scene) => scene.sceneId === sceneId)?.name ?? `已删除场景 ${sceneId}`;
    const answer = await dialog.showMessageBox(window, { type: 'warning', title: '删除本机 MQTT 凭据',
      message: `确定删除本机凭据 ${credentialRef.slice(0, 8)}…${credentialRef.slice(-4)} 吗？`,
      detail: `项目：${original.project.name}\n场景：${sceneName}\n密文会立即删除且不能撤销；场景文件不会修改，仍引用此凭据的场景将无法使用它。`,
      buttons: ['取消', '删除'], defaultId: 0, cancelId: 0, noLink: true });
    if (answer.response !== 1) throw new ApplicationError('CANCELLED', '已取消删除本机凭据。');
    await this.context.withProjectLock(projectId, async () => {
      const current = await this.checkProject(projectId);
      if (current.rootPath !== original.rootPath) throw new ApplicationError('PROJECT_CHANGED', '项目已切换，未删除本机凭据。');
      const root = await this.root();
      const file = await projectPath(root, this.filename(projectId, sceneId, credentialRef));
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new ApplicationError('MQTT_CREDENTIAL_INVALID', '本机凭据不是可安全删除的普通文件。');
      await fs.unlink(file);
    });
  }

  async resolve(projectId: string, sceneId: string, credentialRef: string, rawUrl: string): Promise<{ username: string; password: string }> {
    const original = await this.checkScene(projectId, sceneId);
    const url = secureUrl(rawUrl);
    if (!await this.encryptionAvailable()) throw new ApplicationError('MQTT_CREDENTIAL_UNAVAILABLE', '系统安全存储不可用，请输入本次连接凭据。');
    const root = await this.root();
    const relative = this.filename(projectId, sceneId, credentialRef);
    let bytes: Buffer;
    try { bytes = await readProjectFile(root, relative, 256 * 1024); }
    catch (error) {
      if (isMissing(error)) throw new ApplicationError('MQTT_CREDENTIAL_MISSING', '本机未找到该场景的凭据，请重新输入或保存。');
      throw new ApplicationError('MQTT_CREDENTIAL_UNAVAILABLE', '无法安全读取本机凭据，请重新输入或保存。');
    }
    let decrypted: Electron.DecryptStringAsyncReturnValue;
    try { decrypted = await safeStorage.decryptStringAsync(bytes); }
    catch { throw new ApplicationError('MQTT_CREDENTIAL_DECRYPT_FAILED', '系统无法解密本机凭据，请重新输入或保存。'); }
    let value: z.infer<typeof StoredCredential>;
    try { value = StoredCredential.parse(JSON.parse(decrypted.result)); }
    catch { throw new ApplicationError('MQTT_CREDENTIAL_INVALID', '本机凭据内容无效，请重新保存。'); }
    if (value.credentialRef !== credentialRef || value.projectId !== projectId || value.sceneId !== sceneId || value.url !== url) {
      throw new ApplicationError('MQTT_CREDENTIAL_MISMATCH', '本机凭据与当前项目、场景或服务地址不匹配，请重新保存。');
    }
    if (decrypted.shouldReEncrypt) {
      try {
        const updated = await safeStorage.encryptStringAsync(decrypted.result);
        await this.context.withProjectLock(projectId, async () => {
          const current = await this.checkScene(projectId, sceneId);
          if (current.rootPath !== original.rootPath) throw new ApplicationError('PROJECT_CHANGED', '项目已切换。');
          await atomicWrite(root, relative, updated, digest(bytes));
        });
      } catch {
        throw new ApplicationError('MQTT_CREDENTIAL_REENCRYPT_FAILED', '本机凭据需要更新系统保护，但更新失败；请重新保存。');
      }
    }
    const current = await this.checkScene(projectId, sceneId);
    if (current.rootPath !== original.rootPath) throw new ApplicationError('PROJECT_CHANGED', '项目已切换，未使用本机凭据。');
    return { username: value.username, password: value.password };
  }
}
