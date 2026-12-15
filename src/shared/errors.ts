import type { AppError, Result } from './types';

export class ApplicationError extends Error {
  readonly code: string;
  readonly detail?: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, detail?: string, retryable = false) {
    super(message);
    this.name = 'ApplicationError';
    this.code = code;
    this.detail = detail;
    this.retryable = retryable;
  }
}

export function success<T>(data: T): Result<T> {
  return { ok: true, data };
}

export function failure(error: unknown): Result<never> {
  if (error instanceof ApplicationError) {
    const result: AppError = { code: error.code, message: error.message, retryable: error.retryable };
    if (error.detail) result.detail = error.detail;
    return { ok: false, error: result };
  }
  const detail = error instanceof Error ? error.message : String(error);
  return { ok: false, error: { code: 'INTERNAL_ERROR', message: '操作失败，请查看详细信息。', detail } };
}
