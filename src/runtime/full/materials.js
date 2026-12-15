import { createReviewModelReader } from '../models.js';
import { captureReviewShaders } from '../../materials/shaders.js';
import { createReviewMaterials } from '../../materials/driver.js';

export function createMaterialHandler({ dom, clock, redraw }) {
  const modelReader = createReviewModelReader();
  const { nextFrameId, rafs, gameTime } = clock;
  const shaderCapture = (window.__reviewShaderCapture ||= captureReviewShaders());
  const projectMaterials = (window.__reviewMaterials ||= createReviewMaterials(null));
  const shaderMaterials = (window.__reviewShaderMaterials ||= createReviewMaterials(shaderCapture, true));
  let shaderWasConfigured = false;
  const hasMaterialAPI = () => !!(window.项目材质?.schema || window.cc?.director?.getScene());
  function materialConfig() {
    const shader = shaderMaterials.snapshot();
    if (!hasMaterialAPI()) return shader;
    if (projectMaterials.snapshot().engine === '') projectMaterials.scan();
    const material = projectMaterials.snapshot();
    shaderWasConfigured ||= !!shader.overrides?.length || !!document.getElementById('review-shader-loader');
    return shaderWasConfigured ? { version: 2, material, shader: { ...shader, engine: 'webgl' } } : material;
  }
  function importMaterials(config) {
    if (config?.version === 2 && config.material && config.shader) {
      projectMaterials.scan();
      shaderMaterials.scan();
      const before = projectMaterials.snapshot();
      projectMaterials.apply(config.material);
      try {
        shaderMaterials.apply(config.shader);
      } catch (e) {
        projectMaterials.apply(before);
        throw e;
      }
    } else {
      const target = config?.engine === 'webgl' ? shaderMaterials : projectMaterials;
      target.scan();
      target.apply(config);
    }
  }

  return function handle(p) {
    let value;
    const native = hasMaterialAPI(),
      materials = p.layer === 'shader' || !native ? shaderMaterials : projectMaterials;
    const redrawFrom = nextFrameId();
    switch (p.action) {
      case 'sceneModels':
      case 'previewModels':
        value = modelReader(p);
        break;
      case 'list':
        value = { ...materials.scan(p.node, dom.elementFor(p.node), dom.idFor), advanced: native };
        break;
      case 'fields':
        value = materials.describe(p.group);
        break;
      case 'set':
        value = materials.set(p.group, p.key, p.value);
        break;
      case 'reset':
        if (p.group !== undefined) materials.reset(p.group);
        else {
          projectMaterials.reset();
          shaderMaterials.reset();
        }
        break;
      case 'config':
        value = materialConfig();
        break;
      case 'import':
        importMaterials(p.config);
        break;
      default:
        throw Error('未知材质操作');
    }
    if (['set', 'reset', 'import'].includes(p.action)) {
      if (clock.paused && window.项目材质) {
        for (const [id, callback] of Array.from(rafs))
          if (id >= redrawFrom) {
            rafs.delete(id);
            callback(gameTime());
          }
      }
      redraw();
    }
    return value;
  };
}
