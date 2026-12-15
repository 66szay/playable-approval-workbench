import { captureReviewShaders } from '../materials/shaders.js';
import { createReviewMaterials } from '../materials/driver.js';
function bootSettings(config, createReviewMaterials, captureReviewShaders) {
  const driver =
    config.engine === 'webgl'
      ? (window.__reviewShaderMaterials ||= createReviewMaterials(
          (window.__reviewShaderCapture ||= captureReviewShaders()),
          true,
        ))
      : (window.__reviewMaterials ||= createReviewMaterials(null));
  if (config.engine === 'webgl') driver.prime(config.overrides);
  let timer = 0,
    delay = 100,
    director = null,
    applied = new Set();
  function applyAvailable() {
    clearTimeout(timer);
    if (config.engine === 'cocos' && !director && window.cc?.director) {
      director = cc.director;
      director.on(cc.Director.EVENT_AFTER_SCENE_LAUNCH, () => {
        applied.clear();
        delay = 100;
        clearTimeout(timer);
        timer = setTimeout(applyAvailable, 0);
      });
    }
    const list = driver.scan();
    if (config.材质) {
      if (list.engine === 'project') {
        driver.apply(config);
        return;
      }
    } else {
      for (const [i, r] of config.overrides.entries())
        if (!applied.has(i) && driver.hasGroup(r.group)) {
          driver.set(r.group, r.key, r.value);
          applied.add(i);
        }
      if (applied.size === config.overrides.length) return;
    }
    delay = Math.min(delay * 1.5, 4000);
    timer = setTimeout(applyAvailable, delay);
  }
  window.addEventListener('load', applyAvailable, { once: true });
}
export function withMaterials(html, config) {
  if (!config) return html;
  if (config.version === 2 && config.material && config.shader)
    return withMaterials(withMaterials(html, config.material), config.shader);
  const safe = JSON.stringify(config).replace(/</g, '\\u003c');
  const preset = /(<script\b[^>]*\bid=["']material-preset["'][^>]*>)[\s\S]*?(<\/script>)/i;
  if (config.材质 && preset.test(html)) return html.replace(preset, (_, open, close) => open + safe + close);
  const gpu = config.engine === 'webgl';
  html = html.replace(
    gpu
      ? /<script id="review-shader-loader">[\s\S]*?<\/script>/i
      : /<script id="review-material-loader">[\s\S]*?<\/script>/i,
    '',
  );
  if (!config.材质 && !config.overrides?.length) return html;
  const code =
    '(' +
    bootSettings.toString() +
    ')(' +
    safe +
    ',' +
    createReviewMaterials.toString() +
    ',' +
    (gpu ? captureReviewShaders.toString() : 'null') +
    ');';
  const tag =
    '<script id="' +
    (gpu ? 'review-shader-loader' : 'review-material-loader') +
    '">' +
    code.replace(/<\/script/gi, '<\\/script') +
    '<' +
    '/script>';
  const head = /<head(?:\s[^>]*)?>/i;
  if (head.test(html)) return html.replace(head, (match) => match + tag);
  return html.replace(/^(\uFEFF?\s*(?:<!doctype\b[^>]*>)?)/i, (match) => match + tag);
}
