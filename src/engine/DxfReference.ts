export interface DxfLayerData {
  name: string;
  defaultVisible: boolean;
  positions: Float32Array;
}

export interface DxfData {
  layers: DxfLayerData[];
  warnings: string[];
}

type DxfWorkerReply = { ok: true; data: DxfData } | { ok: false; message: string };

export function parseDxfBytes(bytes: ArrayBuffer, signal: AbortSignal): Promise<DxfData> {
  if (signal.aborted) return Promise.reject(new DOMException('DXF 加载已取消', 'AbortError'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./dxf.worker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const finish = (error?: Error, data?: DxfData) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(data!);
    };
    const abort = () => finish(new DOMException('DXF 加载已取消', 'AbortError'));
    const timer = setTimeout(() => finish(new Error('DXF 解析超时，请检查文件复杂度。')), 15000);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<DxfWorkerReply>) => {
      if (event.data.ok) finish(undefined, event.data.data);
      else finish(new Error(event.data.message));
    };
    worker.onerror = (event) => finish(new Error(event.message || 'DXF 解析器运行失败。'));
    worker.onmessageerror = () => finish(new Error('DXF 解析结果无法传输。'));
    worker.postMessage(bytes, [bytes]);
    if (signal.aborted) abort();
  });
}
