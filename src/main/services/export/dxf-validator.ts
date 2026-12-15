import { parentPort } from 'node:worker_threads';
import { parseDxf } from '../../../engine/dxf-core';

if (!parentPort) throw new Error('DXF 校验 worker 缺少通信端口');
parentPort.on('message', (bytes: ArrayBuffer) => {
  try {
    const result = parseDxf(bytes);
    parentPort!.postMessage({ ok: true, warnings: result.warnings });
  } catch (error) {
    parentPort!.postMessage({ ok: false, message: error instanceof Error ? error.message : 'DXF 校验失败。' });
  }
});
