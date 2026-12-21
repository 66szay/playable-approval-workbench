import { readArchive } from './archive.js';

// Source files and presets must never control the submission destination.
const jobsUrl = 'https://lsupload.iepose.cn/api/jobs';
const pollInterval = 2000;
const runLimit = 12 * 60 * 1000;
const states = new Set(['queued', 'running', 'done', 'failed']);

class ForwardError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function checkStopped(signal) {
  if (signal?.aborted) throw new DOMException('已停止本地等待', 'AbortError');
}

function pause(signal) {
  checkStopped(signal);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, pollInterval);
    function cancel() {
      clearTimeout(timer);
      reject(new DOMException('已停止本地等待', 'AbortError'));
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

function safeSegment(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 255 &&
    !/[\\/:"<>|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[. ]$|%(?:2e|2f|5c|25)/iu.test(value) &&
    !/[\ud800-\udfff]/u.test(value)
  );
}

function basicToken({ username, password }) {
  const valid = (v) => typeof v === 'string' && v && !/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(v);
  if (!valid(username) || !valid(password) || username.includes(':'))
    throw new ForwardError('AUTH', '账号和密码不能为空或含控制字符，账号不能含冒号。');
  const bytes = new TextEncoder().encode(username + ':' + password);
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
}

function httpError(status, posting, downloading) {
  const auth = status === 401 || status === 403;
  const reason = auth ? '请检查账号、密码和操作权限' : '服务返回 HTTP ' + status;
  if (posting) {
    if (status >= 400 && status < 500 && ![408, 409].includes(status))
      return new ForwardError('SUBMIT_REJECTED', '提交被拒绝，' + reason, status);
    return new ForwardError('SUBMIT_UNKNOWN', '提交结果不明，请先核对网页队列，避免重复提交。', status);
  }
  if (auth) return new ForwardError('AUTH', reason, status);
  const code = downloading ? 'DOWNLOAD_FAILED' : 'QUERY_FAILED';
  const action = downloading ? '下载产物' : '查询任务';
  return new ForwardError(code, action + '失败，' + (status ? reason : '请检查网络或跨域访问权限。'), status);
}

export function createForwardClient(auth) {
  // A resume needs only the id. New submissions require an explicit mode.
  if (auth !== undefined && !['anonymous', 'login'].includes(auth?.mode))
    throw new ForwardError('AUTH', '请选择匿名或登录提交。');
  const mode = auth?.mode;
  const token = mode === 'login' ? basicToken(auth) : '';
  const secrets = token
    ? [auth.username, auth.password, token].flatMap((value) => [value, encodeURIComponent(value)])
    : [];

  async function request(path, signal, form, downloading = false) {
    const posting = form !== undefined;
    const attempts = posting || downloading ? 1 : 6;
    for (let i = 1; ; i++) {
      checkStopped(signal);
      const timeout = AbortSignal.timeout(posting || downloading ? 120000 : 10000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      try {
        const response = await fetch(jobsUrl + path, {
          method: posting ? 'POST' : 'GET',
          body: form,
          signal: combined,
          headers: posting && token ? { Authorization: 'Basic ' + token } : {},
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
        });
        if (!response.ok || response.status === 206 || (posting && response.status !== 202))
          throw httpError(response.status, posting, downloading);
        return downloading ? await response.blob() : await response.json();
      } catch (cause) {
        // An interrupted POST may have created a remote job already.
        if (!posting) checkStopped(signal);
        const error = cause instanceof ForwardError ? cause : httpError(0, posting, downloading);
        const { status } = error;
        const transient = !status || [404, 408, 429].includes(status) || status >= 500;
        if (i >= attempts || !transient || cause instanceof SyntaxError) throw error;
      }
      await pause(signal);
    }
  }

  function sensitive(value, identifier = false) {
    return secrets.some((s) => (identifier && s.length < 4 ? s === value : value.includes(s)));
  }

  function message(text) {
    if (
      typeof text !== 'string' ||
      sensitive(text) ||
      /https?:|lgf_|password|api.key|token|basic /i.test(text)
    )
      return '';
    return text.replace(/[\x00-\x1f]/g, ' ').slice(0, 200);
  }

  function validId(value) {
    return safeSegment(value) && !sensitive(value, true);
  }

  function jobInfo(raw, id) {
    const job = { id, stage: message(raw.stage), stageMessage: message(raw.stageMessage) };
    // A submission may contain just the id. Keep it so the task can be resumed.
    if (states.has(raw.status)) job.status = raw.status;
    for (const field of ['queuePosition', 'queueAhead', 'queueTotal']) {
      if (Number.isSafeInteger(raw[field]) && raw[field] >= 0) job[field] = raw[field];
    }
    return job;
  }

  async function submit(form, signal) {
    if (!mode) throw new ForwardError('AUTH', '请选择匿名或登录提交。');
    if (
      !(form instanceof FormData) ||
      [...form.keys()].length !== 3 ||
      !['html', 'unity', 'cocos'].includes(form.get('engine')) ||
      !(form.get('file') instanceof File) ||
      !(form.get('preset') instanceof File)
    )
      throw new ForwardError('SUBMIT_REJECTED', '打包表单无效。');
    const raw = await request('', signal, form);
    if (!validId(raw?.id)) throw httpError(0, true);
    return jobInfo(raw, raw.id);
  }

  async function wait(id, onUpdate, signal) {
    if (!validId(id)) throw new ForwardError('QUERY_FAILED', '任务编号无效。');
    let start;
    for (;;) {
      const raw = await request('/' + encodeURIComponent(id), signal);
      checkStopped(signal);
      if (raw?.id !== id || !states.has(raw.status))
        throw new ForwardError('QUERY_FAILED', '返回的任务编号或状态异常，请在网页核对任务。');
      const job = jobInfo(raw, id);
      if (job.status === 'failed')
        throw new ForwardError('JOB_FAILED', message(raw.error) || '服务端打包失败，请在网页查看任务详情。');
      if (job.status === 'done') {
        const files = raw.outputs;
        if (!Array.isArray(files) || !files.length)
          throw new ForwardError('QUERY_FAILED', '没有可下载的产物，请在网页核对任务。');
        // Informational only. Only the archive directory supplies actual filenames.
        job.outputs = files.map((file, i) => {
          const name = typeof file === 'string' ? file : file?.name;
          const label = safeSegment(name) && !sensitive(name) ? name : '产物 ' + (i + 1);
          return { name: label, size: Number.isSafeInteger(file?.size) ? file.size : undefined };
        });
        onUpdate?.(job);
        return job;
      }
      onUpdate?.(job);
      if (job.status === 'queued') start = undefined;
      else {
        start ??= Date.now();
        if (Date.now() - start >= runLimit)
          throw new ForwardError('QUERY_FAILED', '打包执行等待超时，可按原任务编号继续查询。');
      }
      await pause(signal);
    }
  }

  async function download(id, output, signal) {
    if (!validId(id) || output != null)
      throw new ForwardError('DOWNLOAD_FAILED', '任务编号无效或未请求总包。');
    const blob = await request('/' + encodeURIComponent(id) + '/archive', signal, undefined, true);
    checkStopped(signal);
    try {
      const zip = await readArchive(blob);
      if ([...zip.members.keys()].some((name) => sensitive(name, true))) throw Error();
    } catch {
      throw new ForwardError('DOWNLOAD_FAILED', '渠道总包为空、损坏或含不安全的文件。');
    }
    checkStopped(signal);
    return blob;
  }

  return { submit, wait, download };
}
