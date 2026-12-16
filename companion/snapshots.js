import { readManifest } from '../src/approval/review.js';
import { valuesOf } from '../src/packages/batch.js';
import { validPath, validateFields, validateJSON } from '../src/packages/validation.js';
import {
  check,
  clip,
  object,
  id,
  label,
  safeOutput,
  sha,
  canonical,
  now,
  digest,
  limit,
  fields,
} from './common.js';

function descriptors(raw) {
  check(Array.isArray(raw) && raw.length <= 4096, '参数清单过大或格式无效');
  const keys = new Set();
  return raw.map((f) => {
    check(
      object(f) && validPath(f.path) && !keys.has(f.path) && typeof f.type === 'string',
      '存在无效或重名的参数路径',
    );
    keys.add(f.path);
    return {
      path: f.path,
      type: f.type,
      label: clip(f.label, 100),
      default: f.default,
      options: f.options || {},
      readonly: !!f.readonly,
      hidden: !!f.hidden,
      ...(f.target?.injector ? { target: { injector: f.target.injector } } : {}),
    };
  });
}

export function saveSnapshot(store, input, release) {
  const { edition, entries, baseIndex, params } = input;
  check(
    ['full', 'lite'].includes(edition) && release[edition].hash === input.exporterSha256,
    '工作台构建不匹配，请刷新后重试',
    'BUILD_CHANGED',
    409,
  );
  check(
    Array.isArray(entries) &&
      entries.length &&
      entries.length <= limit.packages &&
      Number.isInteger(baseIndex) &&
      entries[baseIndex],
    '包列表为空、超过 48 个或缺少基准包',
  );
  const names = new Set(),
    hashes = new Set();
  let total = 0;
  const packages = entries.map(({ name, hash, working }, index) => {
    safeOutput(name);
    check(/\.html?$/i.test(name) && !names.has(name.toLowerCase()), '只支持文件名不重复的 HTML');
    names.add(name.toLowerCase());
    for (const key of [hash, working]) {
      check(digest(key) && store.hasBlob(key), '包文件已失效，请重新同步', 'SNAPSHOT_UNAVAILABLE', 409);
      hashes.add(key);
    }
    const html = store.blob(working);
    const size = Buffer.byteLength(html);
    total += size;
    check(total <= limit.html && /<[a-z][\s\S]*>/i.test(html), '包体总量超过 150 MB 或 HTML 内容无效');
    const manifest = readManifest(html);
    const base = index === baseIndex;
    const schema = manifest ? descriptors(manifest.parameters) : null;
    const reported = base && params?.descriptors?.length ? descriptors(params.descriptors) : null;
    const available = reported || schema || [];
    const written = valuesOf(html);
    const values = Object.fromEntries(
      available.map((f) => [
        f.path,
        base && Object.hasOwn(params?.values || {}, f.path)
          ? params.values[f.path]
          : Object.hasOwn(written, f.path)
            ? written[f.path]
            : f.default,
      ]),
    );
    return {
      id: 'pkg_' + sha(name + '\0' + hash).slice(0, 18),
      name,
      hash,
      working,
      size,
      base,
      fields: available,
      values,
      hasManifest: !!schema,
    };
  });
  const base = packages[baseIndex];
  const changes = input.changes || {};
  check(object(changes), '基准包改动格式无效');
  validateJSON(changes);
  const data = { edition, exporterSha256: release[edition].hash, packages, baseId: base.id, changes };
  const text = canonical(data);
  check(Buffer.byteLength(text) <= limit.meta * 6, '参数元数据过大');
  const fingerprint = sha(text);
  const previous = store.get('snapshot');
  if (!store.get('dirty') && previous?.fingerprint === fingerprint) return previous;
  const snapshot = { ...data, fingerprint, id: id('snap'), time: now() };
  store.saveSnapshot(snapshot, [...hashes]);
  return snapshot;
}

export function currentSnapshot(store, expected) {
  const s = store.get('snapshot');
  check(s && !store.get('dirty'), '当前没有可用快照，请在协同面板同步试玩', 'SNAPSHOT_UNAVAILABLE', 409);
  check(!expected || s.id === expected, '工作副本已改变，请按新快照重新预检', 'STALE_PLAN', 409);
  return s;
}

export function summarize(snapshot, offset = 0, count = 80) {
  if (!snapshot) return null;
  const base = snapshot.packages.find((p) => p.base);
  const available = base.fields.filter((f) => !f.hidden);
  return {
    id: snapshot.id,
    time: snapshot.time,
    edition: snapshot.edition,
    exporterSha256: snapshot.exporterSha256,
    baseId: snapshot.baseId,
    changes: snapshot.changes,
    packages: snapshot.packages.map(({ fields, values, ...p }) => ({ ...p, fieldCount: fields.length })),
    totalFields: available.length,
    offset,
    parameters: available.slice(offset, offset + count).map((f) => ({ ...f, value: base.values[f.path] })),
  };
}

export function planBatch(store, request) {
  fields(request, ['snapshotId', 'packageIds', 'overrides', 'variants', 'includeChanges', 'name']);
  check(typeof request.snapshotId === 'string' && request.snapshotId, '请先获取协同快照');
  const snap = currentSnapshot(store, request.snapshotId);
  const base = snap.packages.find((p) => p.base);
  const ids = request.packageIds ?? snap.packages.map((p) => p.id);
  check(
    Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= snap.packages.length &&
      new Set(ids).size === ids.length,
    '请指定非空且不重复的包列表',
  );
  const packages = ids.map((key) => {
    const entry = snap.packages.find((p) => p.id === key);
    check(entry, '输入包已移除，请重新预检', 'STALE_PLAN', 409);
    return entry;
  });
  if (request.includeChanges != null)
    check(typeof request.includeChanges === 'boolean', 'includeChanges 必须为布尔值');
  const common = request.overrides ?? {};
  check(object(common), '参数覆盖值格式无效');
  const variants = request.variants ?? [{}];
  check(
    Array.isArray(variants) && variants.length > 0 && variants.length <= limit.variants,
    '每批允许 1 至 24 个方案',
  );
  check(
    variants.length * ids.length <= limit.outputs &&
      packages.reduce((n, p) => n + p.size, 0) * variants.length <= limit.html,
    '预计超过 96 个文件或 150 MB，请拆分批次',
  );
  const used = new Set();
  const outputs = [];
  const options = variants.map((variant, i) => {
    fields(variant, ['name', 'overrides']);
    const suffix =
      variant.name != null ? safeOutput(label(variant.name, 50)) : variants.length > 1 ? String(i + 1) : '';
    check(object(variant.overrides ?? {}), '变体参数格式无效');
    const values = {
      ...(request.includeChanges === false ? {} : snap.changes),
      ...common,
      ...variant.overrides,
    };
    check(
      Object.keys(values).length <= 512 && Buffer.byteLength(JSON.stringify(values)) <= limit.meta / 4,
      '参数过多，请分批操作',
    );
    validateFields(base.fields, values);
    for (const pkg of packages) {
      const name = safeOutput(pkg.name.replace(/\.html?$/i, '') + (suffix ? '-' + suffix : '') + '.html');
      check(!used.has(name.toLowerCase()), '输出名称重复 · ' + name);
      used.add(name.toLowerCase());
      if (pkg.fields.length) {
        try {
          validateFields(pkg.fields, values);
          for (const key of Object.keys(values)) {
            check(
              pkg.fields.find((f) => f.path === key).type === base.fields.find((f) => f.path === key).type,
              '字段声明类型不一致 · ' + key,
            );
          }
        } catch (e) {
          throw Error(pkg.name + ' · ' + e.message);
        }
      }
      const diff = Object.entries(values).map(([path, after]) => ({ path, before: pkg.values[path], after }));
      outputs.push({
        packageId: pkg.id,
        sourceName: pkg.name,
        originalSha256: pkg.hash,
        workingSha256: pkg.working,
        variant: i,
        name,
        diff,
        startupRequired: !pkg.hasManifest,
      });
    }
    return { name: suffix, values };
  });
  const plan = {
    kind: 'batch',
    name: safeOutput(label(request.name ?? '试玩候选', 80)),
    snapshotId: snap.id,
    baseId: base.id,
    edition: snap.edition,
    exporterSha256: snap.exporterSha256,
    options,
    outputs,
    strict: true,
  };
  check(Buffer.byteLength(JSON.stringify(plan)) <= limit.meta * 2, '导出计划过大，请分批生成');
  return plan;
}
