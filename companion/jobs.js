import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { planBatch, currentSnapshot } from './snapshots.js';
import { stripAutoplayPreview } from '../src/source/autoplay.js';
import { readEntry, entryStatus } from './project.js';
import { openVerifier, runBuild } from './runner.js';
import { createGrant, permits } from './grants.js';
import { check, clip, label, canonical, id, now, safeOutput, sha, limit, fields } from './common.js';

const { zipSync } = createRequire(import.meta.url)('../vendor/fflate/fflate-0.8.2.min.js');
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'stale', 'interrupted']);
const stale = () => check(false, '包体、审批记录或工作台版本已变化，请重新生成计划', 'STALE_PLAN', 409);
const live = (job) => !terminal.has(job.state);
const uniqueKey = () => id('ui');
export const brief = ({ id, planDigest, state, progress, error, updatedAt, createdAt, artifacts, plan }) => ({
  id,
  planDigest,
  state,
  progress,
  error,
  updatedAt,
  createdAt,
  name: plan.name,
  kind: plan.kind,
  count: plan.outputs.length,
  artifactCount: artifacts?.length || 0,
  outputNames: plan.outputs.slice(0, 3).map((o) => o.name),
});

export class Jobs {
  constructor(store, release, notify, verifier = openVerifier) {
    this.store = store;
    this.project = store.project;
    this.release = release;
    this.notify = notify;
    this.verifier = verifier;
    this.waiting = [];
    this.running = null;
    this.closing = false;
    for (const j of store.activeJobs()) {
      if (j.state === 'running' || j.state === 'queued') {
        this.cleanStage(j.id);
        this.transition(j, 'interrupted', '上次服务已退出，请重新预检');
      } else if (!this.fresh(j)) this.transition(j, 'stale', '输入或导出器已更新');
    }
  }
  create(request, kind = 'batch', source = 'mcp') {
    check(this.store.activeJobs().length < 40, '待处理任务过多，请先取消旧计划');
    const project = this.project;
    let plan;
    if (kind === 'build') {
      fields(request, ['snapshotId', 'name']);
      check(project.build, '此工程没有注册构建配置');
      check(request.snapshotId, '请选择当前工程版本');
      const s = currentSnapshot(this.store, request.snapshotId);
      const entry = entryStatus(project);
      check(
        s.packages.find((p) => p.base)?.hash === entry?.hash || this.store.get('editBinding') === s.id,
        '当前试玩与源工程入口不符，不能构建',
        'UNBOUND_PROJECT',
        409,
      );
      plan = {
        kind,
        name: '工程构建',
        snapshotId: s.id,
        edition: s.edition,
        exporterSha256: s.exporterSha256,
        profileHash: sha(canonical(project.build)),
        entry: project.entry,
        entryHash: entry?.hash || null,
        outputs: [{ name: safeOutput(basename(project.entry)), variant: 0, diff: [] }],
        options: [{ values: {} }],
        strict: true,
      };
    } else plan = planBatch(this.store, request);
    plan.projectId = project.id;
    plan.reviewRevision = this.store.get('reviewRevision', 0);
    plan.checksHash = sha(canonical(project.checks));
    const planDigest = sha(canonical(plan));
    const existing = this.store
      .activeJobs()
      .find((j) => j.planDigest === planDigest && j.state === 'planned' && j.source === source);
    if (existing) return existing;
    const job = {
      id: id('job'),
      createdAt: now(),
      source,
      plan,
      planDigest,
      state: 'planned',
      progress: { done: 0, total: plan.outputs.length },
    };
    this.store.putJob(job);
    this.notify('jobs', brief(job));
    return job;
  }
  submit({ planId, planDigest, idempotencyKey }) {
    const key = label(idempotencyKey, 150);
    const old = this.store.byKey(key);
    if (old) {
      check(
        old.id === planId && old.planDigest === planDigest,
        '请求编号已用于其他计划',
        'IDEMPOTENCY_CONFLICT',
        409,
      );
      return old;
    }
    const job = this.store.job(planId);
    check(job.planDigest === planDigest, '计划摘要不匹配', 'PLAN_MISMATCH', 409);
    this.guard(job);
    check(job.state === 'planned', '已提交的计划请用原编号查询，不能重复执行', 'ALREADY_SUBMITTED', 409);
    job.idempotencyKey = key;
    if (job.source === 'mcp' && permits(this.grant, job.plan)) {
      this.grant.remaining--;
      job.grantId = this.grant.id;
      return this.authorize(job);
    }
    return this.transition(job, 'waiting');
  }
  request(request, kind, source = 'workbench') {
    const j = this.create(request, kind, source);
    return this.submit({ planId: j.id, planDigest: j.planDigest, idempotencyKey: uniqueKey() });
  }
  fresh(job) {
    const p = job.plan;
    if (
      p.projectId !== this.project.id ||
      p.exporterSha256 !== this.release[p.edition]?.hash ||
      this.store.get('dirty') ||
      this.store.get('snapshot')?.id !== p.snapshotId ||
      this.store.get('reviewRevision', 0) !== p.reviewRevision ||
      p.checksHash !== sha(canonical(this.project.checks)) ||
      sha(canonical(p)) !== job.planDigest
    )
      return false;
    if (p.kind === 'build')
      return (
        p.profileHash === sha(canonical(this.project.build)) &&
        p.entryHash === (entryStatus(this.project)?.hash || null)
      );
    return true;
  }
  guard(job) {
    if (!this.fresh(job)) {
      if (live(job)) this.transition(job, 'stale', '输入或审批已变更');
      stale();
    }
  }
  invalidate() {
    if (this.grant) this.revoke();
    for (const j of this.store.activeJobs()) {
      if (j.plan.kind === 'build' && j.state === 'running') continue;
      if (!this.fresh(j)) {
        if (this.running?.job.id === j.id) this.running.controller.abort();
        this.transition(j, 'stale', '快照、审批或验证条件已变更');
      }
    }
  }
  revoke() {
    this.grant = null;
    this.notify('grant', null);
  }
  get activeGrant() {
    if (!this.grant || this.grant.remaining === 0 || this.grant.expires <= Date.now()) return null;
    return this.grant;
  }
  // This method is only routed from the paired human interface.
  confirm({ jobId, planDigest, bounds }) {
    const job = this.store.job(jobId);
    check(!this.closing && job.planDigest === planDigest, '确认请求与计划不匹配', 'PLAN_MISMATCH', 409);
    this.guard(job);
    check(job.state === 'waiting', '计划未提交或已确认', 'INVALID_STATE', 409);
    if (bounds) {
      const snapshot = currentSnapshot(this.store, job.plan.snapshotId);
      this.grant = createGrant(
        job.plan,
        bounds,
        snapshot.packages.find((p) => p.base),
      );
      job.granted = this.grant.id;
    }
    return this.authorize(job);
  }
  authorize(job) {
    job.confirmedAt = now();
    this.transition(job, 'queued');
    this.waiting.push(job.id);
    queueMicrotask(() => this.pump());
    return job;
  }
  cancel(jobId) {
    const j = this.store.job(jobId);
    if (!live(j)) return j;
    if (this.running?.job.id === jobId) this.running.controller.abort();
    return this.transition(j, 'cancelled', '任务已取消');
  }
  transition(j, state, error) {
    j.state = state;
    if (error) j.error = clip(error, 600);
    this.store.putJob(j);
    const summary = brief(j);
    if (terminal.has(state) || state === 'waiting' || state === 'queued') {
      this.store.event({ kind: 'job.' + state, title: j.plan.name + ' · ' + state, payload: summary });
    }
    this.notify('jobs', summary);
    return j;
  }
  async pump() {
    if (this.running || this.closing) return;
    let j;
    while (this.waiting.length) {
      j = this.store.job(this.waiting.shift());
      if (j.state === 'queued') break;
      j = null;
    }
    if (!j) return;
    const controller = new AbortController();
    const running = { job: j, controller };
    this.running = running;
    running.done = this.execute(j, controller.signal)
      .catch((e) => {
        const current = this.store.job(j.id);
        if (live(current)) {
          const state =
            e.code === 'STALE_PLAN' ? 'stale' : controller.signal.aborted ? 'cancelled' : 'failed';
          this.transition(current, state, clip(e.message, 600));
        }
      })
      .finally(() => {
        this.running = null;
        this.pump();
      });
    await running.done;
  }
  assertRunning(job, signal, built) {
    signal.throwIfAborted();
    if (job.plan.kind === 'build' && built) {
      if (
        this.store.get('dirty') ||
        this.store.get('snapshot')?.id !== job.plan.snapshotId ||
        job.plan.reviewRevision !== this.store.get('reviewRevision', 0) ||
        entryStatus(this.project)?.hash !== built.hash
      )
        stale();
    } else this.guard(job);
  }
  stage(jobId) {
    check(/^job_[0-9a-f]{24}$/.test(jobId), '任务编号无效');
    check(
      realpathSync(this.project.output) === this.project.output &&
        !lstatSync(this.project.output).isSymbolicLink(),
      '候选目录已发生变化',
    );
    return resolve(this.project.output, '.staging-' + jobId);
  }
  cleanStage(jobId) {
    const stage = this.stage(jobId);
    if (existsSync(stage) && !lstatSync(stage).isSymbolicLink())
      rmSync(stage, { recursive: true, force: true });
  }
  async execute(job, signal) {
    this.guard(job);
    this.transition(job, 'running');
    const { plan } = job;
    const snap = currentSnapshot(this.store, plan.snapshotId);
    const base = snap.packages.find((p) => p.base);
    const stage = this.stage(job.id);
    const target = join(this.project.output, job.id);
    mkdirSync(stage, { mode: 0o700 });
    let browser, built;
    const artifacts = [];
    const zip = Object.create(null);
    let total = 0;
    const write = (kind, name, content, attributes = {}) => {
      safeOutput(name);
      const bytes = Buffer.from(content);
      const item = {
        id: 'file_' + artifacts.length,
        kind,
        name,
        bytes: bytes.length,
        sha256: sha(bytes),
        ...attributes,
      };
      writeFileSync(join(stage, name), bytes, { flag: 'wx' });
      artifacts.push(item);
      if (kind === 'html') zip[name] = bytes;
    };
    try {
      if (plan.kind === 'build') {
        job.progress.phase = '正在执行已登记的工程构建';
        this.transition(job, 'running');
        await runBuild(this.project, signal);
        built = readEntry(this.project);
        check(built, '构建没有产生注册的 HTML 文件');
      }
      browser = await this.verifier(this.release[plan.edition], signal);
      for (const out of plan.outputs) {
        this.assertRunning(job, signal, built);
        job.progress.phase = '正在重开 · ' + out.name;
        this.transition(job, 'running');
        const values = plan.options[out.variant].values;
        // Keep the snapshot and source hash intact. Verify and publish the
        // same release bytes, with the optional preview-only block removed.
        const source = built?.html ?? this.store.blob(out.workingSha256);
        let result;
        try {
          result = await browser.check(
            { html: stripAutoplayPreview(source), values, name: out.name, descriptors: base.fields },
            this.project.checks,
          );
        } catch (e) {
          throw Error(out.name + ' · ' + e.message);
        }
        total += Buffer.byteLength(result.html);
        check(total <= limit.html, '实际产物超过 150 MB，请拆分批次');
        this.assertRunning(job, signal, built);
        write('html', out.name, result.html, {
          sourceSha256: out.originalSha256 || built.hash,
          verification: result.verified,
          checks: result.evidence,
          approval: 'pending',
        });
        job.progress.done++;
        this.transition(job, 'running');
      }
      await browser.close();
      browser = null;
      this.assertRunning(job, signal, built);
      if (plan.outputs.length > 1)
        write('zip', plan.name + '.zip', zipSync(zip, { level: 6, mtime: new Date(2000, 0, 1) }));
      write(
        'report',
        'verification.json',
        JSON.stringify(
          {
            version: 1,
            jobId: job.id,
            planDigest: job.planDigest,
            confirmedAt: job.confirmedAt,
            finishedAt: now(),
            plan,
            artifacts,
          },
          null,
          2,
        ),
      );
      this.stage(job.id);
      check(!existsSync(target), '目标已存在，已停止写入');
      renameSync(stage, target);
      job.artifacts = artifacts;
      job.progress.phase = '已验证 · 等待人工复验';
      this.transition(job, 'succeeded');
    } finally {
      await browser?.close();
      this.cleanStage(job.id);
    }
  }
  details(jobId) {
    const job = this.store.job(jobId);
    if (job.artifacts) {
      for (const f of job.artifacts) if (f.kind === 'html') f.approval = this.store.decision(f.sha256);
    }
    return job;
  }
  artifact(jobId, fileId) {
    const job = this.store.job(jobId);
    check(job.state === 'succeeded', '任务没有可交付结果', 'NOT_FOUND', 404);
    const file = job.artifacts.find((item) => item.id === fileId);
    check(file, '文件不存在', 'NOT_FOUND', 404);
    this.stage(job.id);
    const path = join(this.project.output, job.id, safeOutput(file.name));
    check(
      realpathSync(path) === path && lstatSync(path).isFile() && lstatSync(path).size === file.bytes,
      '文件已被替换',
      'HASH_MISMATCH',
      409,
    );
    const bytes = readFileSync(path);
    check(sha(bytes) === file.sha256, '候选文件摘要已变化', 'HASH_MISMATCH', 409);
    return { file, bytes };
  }
  async close() {
    this.closing = true;
    this.running?.controller.abort();
    await this.running?.done;
  }
}
