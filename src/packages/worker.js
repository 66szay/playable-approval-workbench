import { prepareBatch } from './batch.js';
import { validateFields } from './validation.js';
import { probeStartup } from './probe.js';
import { withParams } from '../source/parameters.js';
import { prologue } from '../source/prologue.js';

// The isolated browser receives the same bundle as the originating edition.
// No DOM clicks on the editor, local service credentials or arbitrary eval API.
export async function prepareCandidate({ html, name, values, descriptors }) {
  const item = { html, name };
  const { results } = await prepareBatch({
    entries: [item],
    // A frozen input has not received external overrides yet, even if it
    // was the base in the editor. Write and verify every output independently.
    base: null,
    values,
    descriptors,
    strict: true,
    writeParams: withParams,
    probe: probeStartup,
    validateFields,
    status() {},
  });
  const candidate = results.get(item);
  const frame = document.createElement('iframe');
  frame.id = 'candidate-preview';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.style.cssText = 'position:fixed;left:0;top:0;width:390px;height:844px;border:none;z-index:2147483647';
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src blob: data:; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' data: blob:; connect-src blob: data:; form-action 'none'">`;
  frame.srcdoc = candidate.replace(prologue, (prefix) => prefix + csp);
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  document.body.append(frame);
  await loaded;
  return candidate;
}

if (location.origin === 'https://worker.playable.invalid' && window === window.top) {
  Object.defineProperty(window, 'workbenchPrepareCandidate', { value: prepareCandidate });
}
