import { withParams, withLayout, withMaterials } from '../source/index.js';
export function renderedGame(s, assets = s.workspace.applied) {
  const html = withMaterials(s.workspace.render(assets), s.config);
  return withParams(withLayout(html, s.layoutEdits), s.params);
}
export function reloadState(s) {
  const { workspace, config, params, sequence, layoutEdits, originalHTML, sourcePath, stageId } = s;
  return { workspace, config, params, sequence, layoutEdits, originalHTML, sourcePath, stageId };
}
