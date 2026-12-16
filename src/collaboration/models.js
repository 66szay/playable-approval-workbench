import { $ } from '../ui/dom.js';
import { desktop } from './client.js';

export function showModels(chat) {
  const choices = chat?.models || [],
    ready = chat?.status === 'connected';
  const busy = !!chat?.busy || chat?.refreshing || chat?.status === 'connecting';
  const profile = choices.find((m) => m.id === chat.followModel);
  const loading = chat?.status === 'connecting';
  const fallback = loading
    ? '正在获取模型…'
    : !chat
      ? '服务未连接'
      : ready
        ? chat.model || 'Codex 配置'
        : '连接 Codex';
  const version = [chat?.source, chat?.version].filter(Boolean).join(' · ');
  const key = JSON.stringify([choices, chat?.followModel, fallback]);
  for (const id of desktop ? ['ds-model', 'co-model'] : ['co-model']) {
    const picker = $(id);
    if (picker.dataset.items !== key) {
      picker.dataset.items = key;
      const options = choices.map((m) => new Option(m.name, m.id));
      if (profile)
        options.unshift(new Option((id === 'ds-model' ? '跟随 · ' : '自动 · ') + profile.name, ''));
      picker.replaceChildren(...(options.length ? options : [new Option(fallback, '')]));
    }
    picker.value = choices.length && !chat.following ? chat.model : '';
    picker.disabled = !!busy || !choices.length || !ready;
    picker.title =
      chat?.error ||
      [
        version,
        chat?.following ? '跟随 Codex 配置或推荐模型' : '',
        chat?.model,
        choices.length ? choices.length + ' 个可选模型' : '',
      ]
        .filter(Boolean)
        .join('\n');
  }
  const model = choices.find((m) => m.id === chat.model);
  const levels = model?.efforts || [];
  const display = (v) => (v === 'xhigh' ? 'XHigh' : v?.[0]?.toUpperCase() + v?.slice(1));
  for (const id of desktop ? ['co-effort', 'ds-effort'] : ['co-effort']) {
    const picker = $(id);
    picker.hidden = !levels.length;
    if (!levels.length) continue;
    const signature = JSON.stringify([levels, model.effort]);
    if (picker.dataset.items !== signature) {
      picker.dataset.items = signature;
      picker.replaceChildren(
        new Option((id === 'ds-effort' ? '跟随 Codex · ' : '自动 · ') + display(model.effort), ''),
        ...levels.map((value) => new Option(display(value), value)),
      );
    }
    picker.disabled = !!busy || !ready;
    picker.value = chat.followingEffort ? '' : chat.effort;
    picker.title = '推理强度 · ' + display(chat.effort) + (chat.followingEffort ? '（跟随 Codex）' : '');
  }
  if (desktop) $('ds-effort-field').hidden = !levels.length;
  $('co-refresh-models').disabled = !chat || !!busy;
  if (desktop) {
    $('ds-version').textContent = version;
    $('ds-version').title = chat?.binary || '';
    $('ds-refresh').disabled = !chat || !!busy;
    $('ds-refresh').toggleAttribute('data-busy', !!chat?.refreshing || loading);
    $('ds-refresh').title = ready ? '刷新模型列表 · ' + choices.length + ' 个可选模型' : '连接本机 Codex';
    $('ds-runtime').textContent =
      chat?.error ||
      [
        version || '启动服务后显示本机 Codex 版本',
        choices.length ? choices.length + ' 个可用模型' : '',
        chat?.model || '',
      ]
        .filter(Boolean)
        .join(' · ');
    $('ds-binary').textContent = chat?.binary || '';
  }
}
export function wireModels({ api, refresh, state, notice, toast }) {
  const announce = (message) => (desktop ? toast(message) : notice(message));
  for (const id of desktop ? ['co-model', 'ds-model'] : ['co-model']) {
    $(id).onchange = async () => {
      const model = $(id).value;
      $(id).disabled = true;
      try {
        const result = await api('chat/model', { model });
        await refresh();
        announce((model ? '当前模型 · ' : '跟随 Codex · ') + result.model);
      } catch (e) {
        announce(e.message);
        showModels(state()?.chat);
      }
    };
  }
  for (const id of desktop ? ['co-effort', 'ds-effort'] : ['co-effort']) {
    $(id).onchange = async () => {
      $(id).disabled = true;
      const effort = $(id).value;
      try {
        const result = await api('chat/effort', { model: state().chat.model, effort });
        await refresh();
        announce('推理强度 · ' + result.effort);
      } catch (e) {
        announce(e.message);
      } finally {
        showModels(state()?.chat);
      }
    };
  }
  for (const id of desktop ? ['ds-refresh', 'co-refresh-models'] : ['co-refresh-models']) {
    $(id).onclick = async () => {
      $(id).disabled = true;
      try {
        const result = await api('chat/models');
        await refresh();
        announce(
          result.models.length
            ? '已刷新 · ' + result.models.length + ' 个可用模型'
            : '已连接，使用 Codex 当前配置',
        );
      } catch (e) {
        announce(e.message);
      } finally {
        showModels(state()?.chat);
      }
    };
  }
}
