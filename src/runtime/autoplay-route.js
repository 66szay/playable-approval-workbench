import { checkpointName, checkpointPosition, target } from '../source/autoplay.js';

const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

// Plans are already validated. Only live target values cross the boundary
// here. They must resolve directly to concrete, ordinary input targets.
export function resolveAutoplayTargets(step, state) {
  let resolved;
  for (const field of ['target', 'from', 'to']) {
    const ref = step[field];
    if (typeof ref !== 'string' || !ref.startsWith('$')) continue;
    const name = ref.slice(1);
    const targets = state?.targets;
    if (!object(targets) || !Object.hasOwn(targets, name)) throw Error('缺少当前操作目标 ' + ref);
    resolved ||= { ...step };
    resolved[field] = target(targets[name]);
    if (step.text && resolved[field][0] === '@') throw Error('场景节点只支持等待可见状态');
  }
  return resolved || step;
}

function locateCheckpoint(steps, state, previousIndex) {
  const { stage, point, completed = [] } = state;
  checkpointName(stage);
  if (point !== undefined) checkpointName(point);
  const position = state.position === undefined ? undefined : checkpointPosition(state.position);
  if (state.targets !== undefined && !object(state.targets)) throw Error('操作目标表无效');
  if (!Array.isArray(completed) || completed.length > 300) throw Error('已完成检查点列表无效');
  const excluded = new Set();
  for (const name of completed) excluded.add(checkpointName(name));

  let index,
    distance = Infinity,
    count = 0;
  for (let i = 0; i < steps.length; i++) {
    const cp = steps[i].checkpoint;
    if (cp?.stage !== stage || excluded.has(cp.point)) continue;
    if (cp.point === point) return i;
    count++;
    if (!position) {
      if (!point && count === 1) index = i;
      continue;
    }
    if (cp.position?.length !== position.length) continue;
    const d = Math.hypot(...position.map((n, axis) => n - cp.position[axis]));
    if (!Number.isFinite(d)) continue;
    if (d < distance || (d === distance && Math.abs(i - previousIndex) < Math.abs(index - previousIndex))) {
      index = i;
      distance = d;
    }
  }
  if (!point && !position && count > 1) throw Error('当前阶段有多个未完成检查点，需要提供当前点或位置');
  if (index === undefined) throw Error('当前阶段没有匹配的未完成检查点');
  return index;
}

// A checkpoint starts a contiguous group of actions. Never run the next
// group until the game has supplied a fresh state, even across stage changes.
export function resolveAutoplayRoute(plan, state, previousIndex = 0) {
  if (!object(state)) throw Error('未取得当前玩法状态');
  const { busy = false, done = false } = state;
  if (typeof busy !== 'boolean' || typeof done !== 'boolean' || (busy && done))
    throw Error('玩法状态标志无效');
  if (done) return { done: true };
  if (busy) return { busy: true };
  const { steps } = plan;
  const index = locateCheckpoint(steps, state, previousIndex);
  const step = resolveAutoplayTargets(steps[index], state);
  const { stage, point } = step.checkpoint;
  let end = index + 1;
  while (end < steps.length && !steps[end].checkpoint) end++;
  return { index, end, step, stage, point };
}
