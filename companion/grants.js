import { check, canonical, sha, id, fields, object } from './common.js';

// Optional, in-memory and deliberately narrow. The server derives the project,
// target set, parameter names, original bytes and revision from a human plan.
// A model can never construct a grant through the tools it sees.
function scope(plan) {
  return sha(
    canonical({
      project: plan.projectId,
      snapshot: plan.snapshotId,
      revision: plan.reviewRevision,
      checks: plan.checksHash,
      exporter: plan.exporterSha256,
      targets: plan.outputs.map((o) => [o.packageId, o.workingSha256]),
      keys: Object.keys(plan.options[0].values).sort(),
    }),
  );
}
export function createGrant(plan, bounds, base) {
  check(
    plan.kind === 'batch' && plan.options.length === 1 && object(bounds),
    '只能为单个参数方案设置临时授权',
  );
  const entries = Object.entries(plan.options[0].values);
  check(
    entries.length > 0 && entries.length <= 8 && Object.keys(bounds).length === entries.length,
    '请为每个参数设置范围，最多 8 个数值字段',
  );
  for (const [path, value] of entries) {
    const field = base.fields.find((f) => f.path === path);
    const rule = bounds[path];
    fields(rule, ['min', 'max']);
    const { min, max } = rule;
    check(
      [min, max, value, field?.options?.min, field?.options?.max].every(Number.isFinite) &&
        field.options.min <= min &&
        min <= value &&
        value <= max &&
        max <= field.options.max,
      '授权范围须包含本次值，并位于参数允许范围内 · ' + path,
    );
  }
  return {
    id: id('grant'),
    scope: scope(plan),
    bounds: structuredClone(bounds),
    remaining: 3,
    expires: Date.now() + 1800000,
    sources: plan.outputs.map((o) => o.sourceName),
  };
}
export function permits(grant, plan) {
  if (
    !grant ||
    grant.expires <= Date.now() ||
    grant.remaining <= 0 ||
    plan.kind !== 'batch' ||
    plan.options.length !== 1 ||
    grant.scope !== scope(plan)
  )
    return false;
  return Object.entries(plan.options[0].values).every(([path, value]) => {
    const rule = grant.bounds[path];
    return rule && Number.isFinite(value) && value >= rule.min && value <= rule.max;
  });
}
