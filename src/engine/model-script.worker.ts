import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';

interface Request {
  source: string;
  input: string;
}

self.onmessage = async (event: MessageEvent<Request>) => {
  try {
    const quickjs = await newQuickJSWASMModuleFromVariant(RELEASE_SYNC);
    const runtime = quickjs.newRuntime();
    runtime.setMemoryLimit(16 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    const deadline = performance.now() + 250;
    runtime.setInterruptHandler(() => performance.now() > deadline);
    const context = runtime.newContext();
    try {
      const input = context.newString(event.data.input);
      context.setProp(context.global, '__twinInput', input);
      input.dispose();
      const code = `(() => {
        'use strict';
        const input = JSON.parse(globalThis.__twinInput);
        const update = (function () {\n${event.data.source}\n;return typeof updateModel === 'function' ? updateModel : null; })();
        if (!update) throw new Error('脚本未提供 updateModel 函数');
        const result = update(input.parameters, input.message);
        if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.then === 'function') throw new Error('脚本必须同步返回参数对象');
        if (Object.keys(result).length > 64) throw new Error('脚本返回的参数过多');
        const output = JSON.stringify(result);
        if (typeof output !== 'string' || output.length > 65536) throw new Error('脚本返回的数据过大');
        return output;
      })()`;
      const result = context.evalCode(code, 'model-script.js');
      if (result.error) {
        const detail = context.dump(result.error) as unknown;
        result.error.dispose();
        const message = detail && typeof detail === 'object' && 'message' in detail ? String(detail.message) : String(detail);
        self.postMessage({ ok: false, message: message.slice(0, 300) });
      } else {
        const output = context.dump(result.value) as unknown;
        result.value.dispose();
        if (typeof output !== 'string' || output.length > 65536) throw new Error('脚本返回的数据无效');
        self.postMessage({ ok: true, output });
      }
    } finally {
      context.dispose();
      runtime.dispose();
    }
  } catch (error) {
    self.postMessage({ ok: false, message: error instanceof Error ? error.message.slice(0, 300) : '脚本解释器运行失败' });
  }
};
