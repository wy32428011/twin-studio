import { app } from 'electron';
import { createHash } from 'node:crypto';
import { ApplicationError } from '../../../shared/errors';
import {
  DesktopCapabilitiesResponseSchema,
  DesktopPublishCommitResponseSchema,
  DesktopPublishSessionInitResponseSchema,
  DesktopPublishSessionStatusSchema,
  PUBLISH_ERROR_CODES,
  RemoteProjectAssetItemSchema,
  RemoteProjectSummarySchema,
  normalizePlatformBaseUrl,
  type DesktopCapabilitiesResponse,
  type DesktopDocumentBindBlobRequest,
  type DesktopPublishCommitRequest,
  type DesktopPublishCommitResponse,
  type DesktopPublishSessionInitRequest,
  type DesktopPublishSessionInitResponse,
  type DesktopPublishSessionStatus,
  type RemoteProjectAssetItem,
  type RemoteProjectCreateInput,
  type RemoteProjectSummary
} from '../../../shared/publish';

const DEFAULT_TIMEOUT_MS = 30_000;
const CHUNK_TIMEOUT_MS = 120_000;
const VALIDATE_COMMIT_TIMEOUT_MS = 300_000;
const MAX_RETRY_429 = 4;
const MAX_RETRY_PROMOTING = 8;
const MAX_RETRY_NETWORK = 3;

export interface PlatformErrorIssue {
  code?: string;
  path?: string;
  message: string;
}

export class PlatformHttpError extends ApplicationError {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly issues: PlatformErrorIssue[];

  constructor(
    status: number,
    code: string,
    message: string,
    detail?: string,
    retryable = false,
    retryAfterMs: number | null = null,
    issues: PlatformErrorIssue[] = []
  ) {
    super(code, message, detail, retryable);
    this.name = 'PlatformHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.issues = issues;
  }
}

export interface RemotePublishLinkInfo {
  desktopProjectId: string;
  lastReleaseVersion: number | null;
  lastPublishedAt: string | null;
  lastContentDigest: string | null;
  sceneIdMap: Record<string, string>;
  dashboardIdMap: Record<string, string>;
}

function desktopVersionHeader(): string {
  try {
    return app.getVersion() || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.max(seconds * 1000, 300), 15_000);
    }
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const delta = timestamp - Date.now();
    if (delta > 0) return Math.min(Math.max(delta, 300), 15_000);
  }
  return null;
}

async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_CANCELLED, '发布已取消。');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_CANCELLED, '发布已取消。'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function projectRemoteProjectSummary(raw: unknown): RemoteProjectSummary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台返回的项目数据格式无效。');
  }
  const item = raw as Record<string, unknown>;
  const projected = {
    id: item.id,
    name: item.name,
    code: item.code,
    description: typeof item.description === 'string' ? item.description : '',
    category: item.category,
    status: item.status,
    revision: item.revision,
    ...(Object.hasOwn(item, 'activeReleaseVersion') ? { activeReleaseVersion: item.activeReleaseVersion } : {}),
    updatedAt: item.updatedAt ?? item.createdAt
  };
  const parsed = RemoteProjectSummarySchema.safeParse(projected);
  if (!parsed.success) {
    throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台返回的项目摘要不符合协议要求。', parsed.error.message);
  }
  return parsed.data;
}

function parsePlatformError(status: number, text: string, retryAfterMs: number | null): PlatformHttpError {
  let code = `PLATFORM_HTTP_${status}`;
  let message = `中台服务返回错误（HTTP ${status}）。`;
  let detail: string | undefined;
  let issues: PlatformErrorIssue[] = [];

  if (text.trim()) {
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      const envelope = json.error && typeof json.error === 'object' && !Array.isArray(json.error)
        ? json.error as Record<string, unknown>
        : json;
      if (typeof envelope.code === 'string' && envelope.code.trim()) code = envelope.code.trim();
      if (typeof envelope.message === 'string' && envelope.message.trim()) message = envelope.message.trim();
      if (typeof envelope.detail === 'string' && envelope.detail.trim()) detail = envelope.detail.trim();
      const rawIssues = Array.isArray(envelope.issues)
        ? envelope.issues
        : Array.isArray(json.issues)
          ? json.issues
          : [];
      issues = rawIssues
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
        .slice(0, 50)
        .map((entry) => ({
          code: typeof entry.code === 'string' ? entry.code : undefined,
          path: typeof entry.path === 'string' ? entry.path : undefined,
          message: typeof entry.message === 'string' ? entry.message : JSON.stringify(entry)
        }));
      if (!detail && issues.length > 0) {
        detail = issues
          .slice(0, 5)
          .map((item) => [item.path, item.message].filter(Boolean).join('：'))
          .join('；');
      }
    } catch {
      detail = text.slice(0, 300);
    }
  }

  const retryable = status === 429 || status === 502 || status === 503 || status === 504 ||
    code === PUBLISH_ERROR_CODES.BLOB_PROMOTING_RETRY ||
    code === PUBLISH_ERROR_CODES.VALIDATOR_BUSY;
  return new PlatformHttpError(status, code, message, detail, retryable, retryAfterMs, issues);
}

export class PlatformDesktopClient {
  private async requestJson<T>(
    baseUrl: string,
    path: string,
    options: {
      method: 'GET' | 'POST' | 'PUT' | 'DELETE';
      headers?: Record<string, string>;
      body?: string | Uint8Array;
      timeoutMs?: number;
      signal?: AbortSignal;
      idempotent?: boolean;
      retryPromoting?: boolean;
    }
  ): Promise<{ status: number; data: T }> {
    const normalizedBase = normalizePlatformBaseUrl(baseUrl);
    const url = `${normalizedBase}${path}`;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let rateRetries = 0;
    let promotingRetries = 0;
    let networkRetries = 0;

    for (;;) {
      if (options.signal?.aborted) {
        throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_CANCELLED, '发布已取消。');
      }
      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
      const onCallerAbort = () => timeoutController.abort();
      options.signal?.addEventListener('abort', onCallerAbort, { once: true });

      try {
        const headers: Record<string, string> = {
          Accept: 'application/json',
          'X-Twin-Desktop-Version': desktopVersionHeader(),
          ...(options.headers ?? {})
        };
        const requestBody =
          options.body === undefined
            ? undefined
            : typeof options.body === 'string'
              ? options.body
              : new Uint8Array(options.body);
        const response = await fetch(url, {
          method: options.method,
          headers,
          body: requestBody,
          redirect: 'error',
          signal: timeoutController.signal
        });
        const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
        const text = await response.text();

        if (!response.ok) {
          const httpError = parsePlatformError(response.status, text, retryAfterMs);
          if (
            options.retryPromoting &&
            httpError.status === 409 &&
            httpError.code === PUBLISH_ERROR_CODES.BLOB_PROMOTING_RETRY &&
            promotingRetries < MAX_RETRY_PROMOTING
          ) {
            promotingRetries += 1;
            const waitMs = Math.min(200 * Math.pow(2, promotingRetries - 1), 2500);
            await sleepWithSignal(waitMs, options.signal);
            continue;
          }
          if (
            (httpError.status === 429 || (httpError.status === 503 && httpError.code === PUBLISH_ERROR_CODES.VALIDATOR_BUSY)) &&
            rateRetries < MAX_RETRY_429
          ) {
            rateRetries += 1;
            const waitMs = httpError.retryAfterMs ?? Math.min(500 * Math.pow(2, rateRetries - 1), 8000);
            await sleepWithSignal(waitMs, options.signal);
            continue;
          }
          throw httpError;
        }

        if (!text.trim()) {
          return { status: response.status, data: undefined as T };
        }
        try {
          return { status: response.status, data: JSON.parse(text) as T };
        } catch (error) {
          throw new ApplicationError(
            'PLATFORM_INVALID_RESPONSE',
            '中台返回了无法解析的 JSON 响应。',
            error instanceof Error ? error.message : String(error)
          );
        }
      } catch (error) {
        if (options.signal?.aborted) {
          throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_CANCELLED, '发布已取消。');
        }
        if (error instanceof ApplicationError) {
          throw error;
        }
        const isTimeout = isAbortError(error) && timeoutController.signal.aborted;
        const canRetry = Boolean(options.idempotent) && networkRetries < MAX_RETRY_NETWORK;
        if (canRetry) {
          networkRetries += 1;
          await sleepWithSignal(Math.min(400 * Math.pow(2, networkRetries - 1), 4000), options.signal);
          continue;
        }
        if (isTimeout) {
          throw new ApplicationError('PLATFORM_TIMEOUT', `连接中台服务超时（${Math.round(timeoutMs / 1000)} 秒）。`, url, true);
        }
        const detail = error instanceof Error ? error.message : String(error);
        throw new ApplicationError('PLATFORM_NETWORK_ERROR', '无法连接到中台服务，请检查服务地址与网络连通性。', detail, true);
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  async getCapabilities(baseUrl: string, signal?: AbortSignal): Promise<{ response: DesktopCapabilitiesResponse; latencyMs: number }> {
    const start = Date.now();
    const { data } = await this.requestJson<unknown>(baseUrl, '/api/v1/desktop/capabilities', {
      method: 'GET',
      timeoutMs: 12_000,
      signal,
      idempotent: true
    });
    const parsed = DesktopCapabilitiesResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台能力探测响应不符合协议版本。', parsed.error.message);
    }
    return { response: parsed.data, latencyMs: Math.max(0, Date.now() - start) };
  }

  async listProjects(baseUrl: string, query?: string, signal?: AbortSignal): Promise<RemoteProjectSummary[]> {
    const PAGE_LIMIT = 100;
    const MAX_PAGES = 20;
    const trimmedQuery = query?.trim() ?? '';
    const collected: RemoteProjectSummary[] = [];
    const seenIds = new Set<string>();

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const offset = page * PAGE_LIMIT;
      const params = new URLSearchParams({ limit: String(PAGE_LIMIT), offset: String(offset) });
      if (trimmedQuery) params.set('q', trimmedQuery);
      const { data } = await this.requestJson<unknown>(baseUrl, `/api/v1/desktop/projects?${params.toString()}`, {
        method: 'GET',
        signal,
        idempotent: true
      });
      const isPlainArray = Array.isArray(data);
      const envelope = !isPlainArray && data && typeof data === 'object'
        ? data as { items?: unknown; hasMore?: unknown }
        : null;
      const rawItems = isPlainArray
        ? data
        : envelope && Array.isArray(envelope.items)
          ? envelope.items
          : null;
      if (!rawItems) {
        throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台项目列表格式无效。');
      }
      for (const raw of rawItems) {
        const item = projectRemoteProjectSummary(raw);
        const key = item.id.toLowerCase();
        if (!seenIds.has(key)) {
          seenIds.add(key);
          collected.push(item);
        }
      }
      if (isPlainArray || envelope?.hasMore !== true || rawItems.length === 0) {
        break;
      }
    }
    return collected;
  }

  async createProject(baseUrl: string, input: RemoteProjectCreateInput, signal?: AbortSignal): Promise<RemoteProjectSummary> {
    const { data } = await this.requestJson<unknown>(baseUrl, '/api/v1/desktop/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal
    });
    const unwrapped = data && typeof data === 'object' && !Array.isArray(data) && 'project' in data
      ? (data as { project: unknown }).project
      : data;
    return projectRemoteProjectSummary(unwrapped);
  }

  async getPublishLinks(
    baseUrl: string,
    remoteProjectId: string,
    desktopProjectId: string,
    signal?: AbortSignal
  ): Promise<RemotePublishLinkInfo | null> {
    try {
      const params = new URLSearchParams({ desktopProjectId });
      const { data } = await this.requestJson<unknown>(
        baseUrl,
        `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-links?${params.toString()}`,
        { method: 'GET', signal, idempotent: true }
      );
      if (!data || typeof data !== 'object') return null;
      const list = Array.isArray(data)
        ? data
        : Array.isArray((data as { items?: unknown }).items)
          ? (data as { items: unknown[] }).items
          : [data];
      const match = list.find((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const id = (entry as Record<string, unknown>).desktopProjectId;
        return typeof id === 'string' && id.toLowerCase() === desktopProjectId.toLowerCase();
      }) as Record<string, unknown> | undefined;
      if (!match) return null;
      const toStringMap = (value: unknown): Record<string, string> => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(value)) {
          if (typeof v === 'string') out[k] = v;
        }
        return out;
      };
      return {
        desktopProjectId: String(match.desktopProjectId),
        lastReleaseVersion: typeof match.lastReleaseVersion === 'number' ? match.lastReleaseVersion : null,
        lastPublishedAt: typeof match.lastPublishedAt === 'string' ? match.lastPublishedAt : null,
        lastContentDigest: typeof match.lastContentDigest === 'string' ? match.lastContentDigest : null,
        sceneIdMap: toStringMap(match.sceneIdMap),
        dashboardIdMap: toStringMap(match.dashboardIdMap)
      };
    } catch (error) {
      if (error instanceof PlatformHttpError && error.status === 404) return null;
      throw error;
    }
  }

  async initSession(
    baseUrl: string,
    remoteProjectId: string,
    payload: DesktopPublishSessionInitRequest,
    signal?: AbortSignal
  ): Promise<DesktopPublishSessionInitResponse> {
    const { data } = await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': payload.idempotencyKey
        },
        body: JSON.stringify(payload),
        timeoutMs: 60_000,
        signal,
        idempotent: true
      }
    );
    const parsed = DesktopPublishSessionInitResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台发布会话初始化响应格式无效。', parsed.error.message);
    }
    return parsed.data;
  }

  async getSessionStatus(
    baseUrl: string,
    remoteProjectId: string,
    sessionId: string,
    signal?: AbortSignal
  ): Promise<DesktopPublishSessionStatus> {
    const { data } = await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions/${encodeURIComponent(sessionId)}`,
      { method: 'GET', signal, idempotent: true }
    );
    const parsed = DesktopPublishSessionStatusSchema.safeParse(data);
    if (!parsed.success) {
      throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台发布会话状态响应格式无效。', parsed.error.message);
    }
    return parsed.data;
  }

  async uploadBlobChunk(
    baseUrl: string,
    remoteProjectId: string,
    sessionId: string,
    sha256: string,
    chunkIndex: number,
    chunkBytes: Uint8Array,
    chunkSha256: string,
    signal?: AbortSignal
  ): Promise<void> {
    await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions/${encodeURIComponent(sessionId)}/blobs/${sha256}/chunks/${chunkIndex}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Chunk-SHA256': chunkSha256
        },
        body: chunkBytes,
        timeoutMs: CHUNK_TIMEOUT_MS,
        signal,
        idempotent: true
      }
    );
  }

  async completeBlob(
    baseUrl: string,
    remoteProjectId: string,
    sessionId: string,
    sha256: string,
    signal?: AbortSignal
  ): Promise<void> {
    await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions/${encodeURIComponent(sessionId)}/blobs/${sha256}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        timeoutMs: CHUNK_TIMEOUT_MS,
        signal,
        idempotent: true,
        retryPromoting: true
      }
    );
  }

  async uploadInlineDocument(
    baseUrl: string,
    remoteProjectId: string,
    sessionId: string,
    docKind: 'scene' | 'dashboard',
    docId: string,
    rawJsonBytes: Uint8Array,
    documentSha256: string,
    signal?: AbortSignal
  ): Promise<void> {
    await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions/${encodeURIComponent(sessionId)}/documents/${docKind}/${encodeURIComponent(docId)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Document-SHA256': documentSha256
        },
        body: rawJsonBytes,
        timeoutMs: VALIDATE_COMMIT_TIMEOUT_MS,
        signal,
        idempotent: true
      }
    );
  }

  async bindChunkedDocument(
    baseUrl: string,
    remoteProjectId: string,
    sessionId: string,
    docKind: 'scene' | 'dashboard',
    docId: string,
    body: DesktopDocumentBindBlobRequest,
    signal?: AbortSignal
  ): Promise<void> {
    await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions/${encodeURIComponent(sessionId)}/documents/${docKind}/${encodeURIComponent(docId)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Document-Upload-Mode': 'blob_chunked',
          'X-Document-SHA256': body.blobSha256
        },
        body: JSON.stringify(body),
        timeoutMs: VALIDATE_COMMIT_TIMEOUT_MS,
        signal,
        idempotent: true
      }
    );
  }

  async validateSession(
    baseUrl: string,
    remoteProjectId: string,
    sessionId: string,
    signal?: AbortSignal
  ): Promise<void> {
    await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions/${encodeURIComponent(sessionId)}/validate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        timeoutMs: VALIDATE_COMMIT_TIMEOUT_MS,
        signal,
        idempotent: true
      }
    );
  }

  async commitSession(
    baseUrl: string,
    remoteProjectId: string,
    sessionId: string,
    payload: DesktopPublishCommitRequest,
    signal?: AbortSignal
  ): Promise<DesktopPublishCommitResponse> {
    const { data } = await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions/${encodeURIComponent(sessionId)}/commit`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': payload.commitIdempotencyKey
        },
        body: JSON.stringify(payload),
        timeoutMs: VALIDATE_COMMIT_TIMEOUT_MS,
        signal,
        idempotent: true
      }
    );
    const parsed = DesktopPublishCommitResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台发布提交回执格式无效。', parsed.error.message);
    }
    return parsed.data;
  }

  async cancelSession(
    baseUrl: string,
    remoteProjectId: string,
    sessionId: string,
    signal?: AbortSignal
  ): Promise<void> {
    try {
      await this.requestJson<unknown>(
        baseUrl,
        `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/publish-sessions/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE', timeoutMs: 10_000, signal, idempotent: true }
      );
    } catch (error) {
      if (error instanceof PlatformHttpError && (error.status === 404 || error.status === 409)) return;
      throw error;
    }
  }

  async listProjectAssets(
    baseUrl: string,
    remoteProjectId: string,
    kinds?: readonly string[],
    signal?: AbortSignal
  ): Promise<{ projectRevision: number; items: RemoteProjectAssetItem[] }> {
    const params = new URLSearchParams();
    if (kinds && kinds.length > 0) {
      params.set('kinds', kinds.join(','));
    }
    const qs = params.toString();
    const { data } = await this.requestJson<unknown>(
      baseUrl,
      `/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/assets${qs ? `?${qs}` : ''}`,
      { method: 'GET', signal, idempotent: true }
    );
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台项目资源列表响应格式无效。');
    }
    const envelope = data as { projectRevision?: unknown; items?: unknown };
    if (!Array.isArray(envelope.items)) {
      throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台项目资源列表缺少 items 数组。');
    }
    const projectRevision =
      typeof envelope.projectRevision === 'number' && Number.isInteger(envelope.projectRevision) && envelope.projectRevision >= 0
        ? envelope.projectRevision
        : 0;
    const items: RemoteProjectAssetItem[] = [];
    for (const raw of envelope.items) {
      const parsed = RemoteProjectAssetItemSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApplicationError('PLATFORM_INVALID_RESPONSE', '中台资源条目不符合同步契约。', parsed.error.message);
      }
      items.push(parsed.data);
    }
    return { projectRevision, items };
  }

  async downloadProjectAsset(
    baseUrl: string,
    remoteProjectId: string,
    assetId: string,
    revision: number,
    expectedSha256: string,
    expectedSize: number,
    signal?: AbortSignal
  ): Promise<Buffer> {
    const normalizedBase = normalizePlatformBaseUrl(baseUrl);
    const url = `${normalizedBase}/api/v1/desktop/projects/${encodeURIComponent(remoteProjectId)}/assets/${encodeURIComponent(assetId)}/download?revision=${encodeURIComponent(String(revision))}`;
    let rateRetries = 0;
    let networkRetries = 0;

    for (;;) {
      if (signal?.aborted) {
        throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_CANCELLED, '同步已取消。');
      }
      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), CHUNK_TIMEOUT_MS);
      const onCallerAbort = () => timeoutController.abort();
      signal?.addEventListener('abort', onCallerAbort, { once: true });

      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: {
            Accept: 'application/octet-stream',
            'X-Twin-Desktop-Version': desktopVersionHeader()
          },
          redirect: 'error',
          signal: timeoutController.signal
        });

        if (!response.ok) {
          const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
          const text = await response.text();
          const httpError = parsePlatformError(response.status, text, retryAfterMs);
          if (httpError.status === 429 && rateRetries < MAX_RETRY_429) {
            rateRetries += 1;
            await sleepWithSignal(httpError.retryAfterMs ?? Math.min(500 * Math.pow(2, rateRetries - 1), 8000), signal);
            continue;
          }
          throw httpError;
        }

        const headerSha = response.headers.get('x-content-sha256')?.trim().toLowerCase();
        if (headerSha && headerSha !== expectedSha256.toLowerCase()) {
          throw new ApplicationError('CHECKSUM_MISMATCH', '中台下载响应头摘要与资源声明不一致。');
        }
        const arrayBuf = await response.arrayBuffer();
        const buf = Buffer.from(arrayBuf);
        if (buf.byteLength !== expectedSize) {
          throw new ApplicationError('CHECKSUM_MISMATCH', `资源下载字节数不匹配（预期 ${expectedSize}，实际 ${buf.byteLength}）。`);
        }
        const actualSha = createHash('sha256').update(buf).digest('hex');
        if (actualSha !== expectedSha256.toLowerCase()) {
          throw new ApplicationError('CHECKSUM_MISMATCH', '资源下载内容 SHA-256 校验未通过。');
        }
        return buf;
      } catch (error) {
        if (signal?.aborted) {
          throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_CANCELLED, '同步已取消。');
        }
        if (error instanceof ApplicationError) {
          throw error;
        }
        if (networkRetries < MAX_RETRY_NETWORK) {
          networkRetries += 1;
          await sleepWithSignal(Math.min(400 * Math.pow(2, networkRetries - 1), 4000), signal);
          continue;
        }
        const isTimeout = isAbortError(error) && timeoutController.signal.aborted;
        if (isTimeout) {
          throw new ApplicationError('PLATFORM_TIMEOUT', '下载中台资源超时，请检查网络连接后重试。', url, true);
        }
        throw new ApplicationError(
          'PLATFORM_NETWORK_ERROR',
          '下载中台资源失败，请检查中台服务状态。',
          error instanceof Error ? error.message : String(error),
          true
        );
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onCallerAbort);
      }
    }
  }
}
