// Only imported by the explicit desktop QA --live run. The test exercises
// an isolated synthetic demo and must never create a permanent Codex thread.
import { CodexProcess } from './companion/codex-process.js';
import { join, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';

const original = CodexProcess.prototype.request;
CodexProcess.prototype.request = async function (method, params, timeout) {
  if (method === 'thread/start') {
    if (
      resolve(params.cwd).toLowerCase() !== resolve(process.env.WORKBENCH_QA_HOME, 'demo').toLowerCase() ||
      params.sandbox !== 'read-only'
    )
      throw Error('Live test requires a clean read-only demo');
    params = { ...params, ephemeral: true };
  }
  if (method === 'turn/start')
    writeFileSync(
      join(process.env.WORKBENCH_QA_OUT, 'live-turn.json'),
      JSON.stringify({ model: params.model, effort: params.effort }),
    );
  const result = await original.call(this, method, params, timeout);
  if (method === 'thread/start')
    writeFileSync(
      join(process.env.WORKBENCH_QA_OUT, 'live-thread.json'),
      JSON.stringify({
        ephemeral: params.ephemeral,
        selected: params.model,
        actual: result.model,
        sandbox: result.sandbox?.type,
        provider: result.modelProvider,
      }),
    );
  return result;
};
