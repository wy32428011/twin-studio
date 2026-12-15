import { parseDxf } from './dxf-core';

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<ArrayBuffer>) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

worker.onmessage = (event) => {
  try {
    const data = parseDxf(event.data);
    worker.postMessage({ ok: true, data }, data.layers.map((layer) => layer.positions.buffer as ArrayBuffer));
  } catch (error) {
    worker.postMessage({ ok: false, message: error instanceof Error ? error.message : 'DXF 解析失败。' }, []);
  }
};
