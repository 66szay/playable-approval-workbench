import { $ } from '../ui/dom.js';

export function createDrafts({ state }) {
  const { review } = state;
  const storageKey = 'playable-review.workspace.v1';
  let timer = 0;
  let standalone = null;
  function restore() {
    try {
      const data = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (data?.version === 1 && Array.isArray(data.sessions)) {
        review.sessions = data.sessions.filter(
          (s) =>
            s &&
            s.id &&
            s.source &&
            Array.isArray(s.records) &&
            Array.isArray(s.events) &&
            Array.isArray(s.performance),
        );
      }
    } catch {
      $('save-state').textContent = '本地草稿不可用，请导出';
    }
  }
  function saveNow() {
    clearTimeout(timer);
    timer = 0;
    if (standalone) {
      $('save-state').textContent = '工程会话';
      return;
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify({ version: 1, sessions: review.sessions }));
      $('save-state').textContent = '草稿已保存到本机';
    } catch {
      $('save-state').textContent = '本地存储已满或不可用，请导出';
    }
  }
  function scheduleSave() {
    if (!timer) timer = setTimeout(saveNow, 1000);
  }

  function projectScope(enabled) {
    clearTimeout(timer);
    timer = 0;
    if (enabled) {
      if (!standalone) {
        saveNow();
        standalone = review.sessions;
      }
      review.sessions = [];
    } else if (standalone) {
      review.sessions = standalone;
      standalone = null;
    }
    review.browseId = review.sessions.at(-1)?.id || null;
    $('save-state').textContent = enabled ? '工程会话' : '本地草稿';
  }
  return { restore, saveNow, scheduleSave, projectScope };
}
