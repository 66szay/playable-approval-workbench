import { hashText } from '../collaboration/client.js';
import { readKey, writeKey } from '../storage/database.js';
import { parseAutoplay, selectAutoplay, validateAutoplayPlan } from '../source/autoplay.js';
import { createAutoplayPanel } from '../ui/autoplay.js';

export function createAutoplayHost({ post, restart, resumeLive, toast, author, preview }) {
  const panel = createAutoplayPanel({ start, stop, change, upload, forget, author, preview });
  let source,
    run,
    timer,
    serial = 0;

  function change(value) {
    source.selected = value;
    source.chosen = true;
    panel.show(source);
    panel.update('idle');
  }
  function finish(state, message) {
    clearTimeout(timer);
    run = null;
    panel.update(state, message);
    if (message) toast(message);
  }
  function progress() {
    const { action, paused, index, count } = run;
    const recording = action === 'record';
    const state = paused ? 'paused' : recording ? 'recording' : 'running';
    const text =
      (paused ? '已暂停 · ' : '') +
      (recording
        ? '录制中 · ' + count + ' 步'
        : index == null
          ? '正在定位当前进度…'
          : '托管 ' + panel.step(index));
    panel.update(state, text, recording);
  }

  // A bundled plan can inspect this exact live frame. Only recording and
  // local demonstrations require the previous restart-based workflow.
  async function start(action) {
    if (!source || run || source.writing || (action === 'play' && !source[source.selected])) return;
    if (action === 'record' && source.local && !confirm('录制成功后将替换当前场景的本机脚本。继续吗？'))
      return;
    panel.close();
    const previous = source;
    const live = action === 'play' && source.selected === 'game';
    const intent = { action, live, id: ++serial, selected: source.selected, index: null, count: 0 };
    run = intent;
    panel.update('starting', live ? '正在定位当前进度…' : '正在重玩…');
    if (live) {
      source.intent = intent;
      launch();
    } else {
      await restart(intent);
      if (source === previous && run === intent) return finish('error', '未能重玩，请检查当前编辑后重试');
    }
    if (run !== intent) return;
    if (!run.started) {
      timer = setTimeout(() => {
        if (run === intent && !run.started) finish('error', '等候游戏或托管脚本就绪超时');
      }, 45000);
    }
  }
  function launch() {
    if (!run || run.started || source.intent !== run || !source.ready) return;
    const { action } = run;
    const plan = action === 'play' ? source[run.selected] : undefined;
    if (action === 'play' && !plan) {
      if (source.warning) finish('error', source.warning);
      return;
    }
    clearTimeout(timer);
    if (run.live) {
      try {
        resumeLive();
      } catch (err) {
        return finish('error', err.message);
      }
    }
    run.started = true;
    post('autoplay', { action, plan, live: run.live, runId: run.id });
    progress();
  }
  function stop() {
    if (!run) return;
    if (run.started && run.action === 'record') {
      if (run.saving) return;
      run.saving = true;
      panel.update('saving', '正在保存录制…', true);
      post('autoplay', { action: 'save' });
      timer = setTimeout(() => finish('error', '录制未响应，请重新录制'), 5000);
      return;
    }
    if (run.started) post('autoplay', { action: 'stop' });
    finish('stopped', '已停止托管');
  }
  function reset() {
    panel.close();
    finish('idle');
    source = null;
  }
  function restore() {
    if (run) finish('stopped', '已回溯，托管和操作录制已停止');
  }

  async function loadLocal(current) {
    try {
      const plan = await readKey('settings', await current.key);
      if (!plan || current !== source || current.local || run?.started) return;
      const local = validateAutoplayPlan(plan);
      if ((local.stageId || '') !== current.stageId) return;
      source.local = local;
      if (!source.game && !run) source.selected = 'local';
      panel.show(source);
    } catch {
      // Private browsing may disable persistent storage. Embedded scripts
      // still work, and newly recorded scripts remain available for export.
    }
  }
  function open({ originalHTML, stageId = '', sequence }, intent) {
    const same = source && source.sequence === sequence && source.stageId === stageId;
    const previous = same ? source : null;
    if (!same || !intent || intent !== run) reset();
    const embedded = parseAutoplay(originalHTML, stageId);
    source = {
      stageId,
      sequence,
      intent,
      game: embedded.plan,
      warning: embedded.warning,
      local: previous?.local,
      selected: previous?.selected || 'game',
      chosen: previous?.chosen,
      key: previous?.key ?? hashText(originalHTML).then((hash) => 'autoplay/v1/' + hash + '/' + stageId),
    };
    if (!source.local) loadLocal(source);
    panel.show(source);
  }
  async function save(current, plan) {
    current.writing = true;
    current.local = plan;
    current.selected = 'local';
    current.chosen = true;
    panel.show(current);
    let message = '已保存本机脚本 · ' + plan.steps.length + ' 步';
    try {
      await writeKey('settings', await current.key, plan);
    } catch {
      message = '本机存储不可用，脚本仅本轮有效，请及时导出 JSON';
    }
    current.writing = false;
    if (current === source) finish('saved', message);
  }
  async function forget() {
    const current = source;
    if (run || current.writing || !current.local || !confirm('删除本机保存的当前场景脚本？随包脚本会保留。'))
      return;
    current.writing = true;
    try {
      await writeKey('settings', await current.key, undefined);
      if (current !== source) return;
      source.local = null;
      change('game');
    } catch {
      if (current === source) finish('error', '本机存储不可用，无法删除脚本');
    } finally {
      current.writing = false;
    }
  }
  async function upload(file) {
    const current = source;
    if (!current || run || current.writing) return;
    try {
      if (file.size > 512 * 1024) throw Error('托管脚本不能超过 512 KiB');
      const data = JSON.parse(await file.text());
      if (current !== source || run || current.writing) return;
      const { plan, warning } = selectAutoplay(data, current.stageId);
      if (!plan) throw Error(warning);
      if (current.local && !confirm('导入后将替换当前场景的本机脚本。继续吗？')) return;
      await save(current, plan);
    } catch (error) {
      if (current === source && !run)
        finish('error', error instanceof SyntaxError ? '托管脚本 JSON 格式错误' : error.message);
    }
  }
  function register(json) {
    if (source.game || source.warning || source.registered) return;
    source.registered = true;
    try {
      if (typeof json !== 'string' || json.length > 131072) throw Error();
      const { plan, warning } = selectAutoplay(JSON.parse(json), source.stageId);
      source.game = plan;
      if (plan && !source.chosen && !run) source.selected = 'game';
      source.warning = warning;
    } catch {
      source.warning = '游戏注册的托管脚本无效或过大';
    }
    panel.show(source);
    launch();
  }
  function receive(type, payload) {
    if (!source) return;
    if (type === 'autoplayReady') {
      source.ready = true;
      return launch();
    }
    if (type === 'autoplayManifest') return register(payload.json);
    if (!run?.started || source.intent !== run) return;
    if (type !== 'mode' && payload.runId !== run.id) return;
    if (type === 'mode' && !run.saving) {
      run.paused = !!payload.paused;
      progress();
    }
    if (type === 'autoplayStatus') {
      const { state, index, message } = payload;
      const detail = typeof message === 'string' ? message.slice(0, 200) : '';
      if (state === 'error') {
        const at = run.index == null ? '无法接管 · ' : '第 ' + (run.index + 1) + ' 步 · ';
        return finish('error', at + (detail || '托管失败'));
      }
      if (run.action !== 'play') return;
      if (state === 'stopped') return finish('stopped', detail || '已停止托管');
      if (state === 'done') return finish('done', detail || '托管脚本已完成');
      if (
        state === 'running' &&
        Number.isInteger(index) &&
        index >= 0 &&
        index < source[run.selected].steps.length
      ) {
        run.index = index;
        progress();
      }
    }
    if (run.action !== 'record') return;
    if (type === 'autoplayCount' && !run.saving && Number.isInteger(payload.count)) {
      run.count = payload.count;
      progress();
    }
    if (type === 'autoplayRecording') {
      if (typeof payload.error === 'string') return finish('error', payload.error.slice(0, 200));
      if (!run.saving || source.writing) return;
      clearTimeout(timer);
      try {
        const plan = validateAutoplayPlan({
          name: '我的操作录制',
          goal: source.game?.goal || '按本机录制的顺序和时间重新操作',
          stageId: source.stageId,
          steps: payload.steps,
        });
        save(source, plan);
      } catch (e) {
        finish('error', '录制无效 · ' + e.message);
      }
    }
  }
  return { open, receive, reset, restore };
}
