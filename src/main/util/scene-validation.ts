import { ApplicationError } from '../../shared/errors';

// 旧场景必须显式迁移凭据；不在读取或导入时悄悄清除并保存。
export function rejectEmbeddedMqttCredentials(value: unknown): void {
  if (!value || typeof value !== 'object' || !('mqtt' in value)) return;
  const mqtt = value.mqtt;
  if (!mqtt || typeof mqtt !== 'object' || Array.isArray(mqtt)) return;
  const fields = mqtt as Record<string, unknown>;
  const credentialKeys = /^(?:user(?:name)?|password|passwd|passphrase|token|secret|api[_-]?key|authorization)$/i;
  const containsCredential = Object.entries(fields).some(([key, item]) => credentialKeys.test(key) && item !== undefined && item !== null && item !== '');
  let credentialInUrl = false;
  if (typeof fields.url === 'string' && fields.url) {
    try {
      const url = new URL(fields.url);
      credentialInUrl = Boolean(url.username || url.password || url.search || url.hash);
    } catch { /* 无效 URL 由共享 schema 报告。 */ }
  }
  if (containsCredential || credentialInUrl) {
    throw new ApplicationError('SCENE_CREDENTIAL_MIGRATION_REQUIRED', '场景包含旧版 MQTT 账号、密码或带参数的地址。请先备份并明确迁移或清除相关信息，再打开或导入。');
  }
}

// 缺字段表示旧格式；仅用户或迁移过程可以决定是否设置为空。
export function requireExplicitBindingTtl(value: unknown): void {
  if (!value || typeof value !== 'object' || !('mqtt' in value)) return;
  const mqtt = value.mqtt;
  if (!mqtt || typeof mqtt !== 'object' || !('bindings' in mqtt) || !Array.isArray(mqtt.bindings)) return;
  const index = mqtt.bindings.findIndex((binding: unknown) =>
    !!binding && typeof binding === 'object' && !Array.isArray(binding) &&
    (!Object.hasOwn(binding, 'ttlMs') || (binding as Record<string, unknown>).ttlMs === undefined)
  );
  if (index !== -1) {
    throw new ApplicationError('SCENE_MIGRATION_REQUIRED', '旧场景的设备绑定缺少 ttlMs；请先明确迁移，未配置时可设为 null。', `mqtt.bindings[${index}].ttlMs`);
  }
}
