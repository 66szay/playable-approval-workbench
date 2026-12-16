import { openZip } from '../knowledge/zip.js';

// Neither imported games nor presets choose the host that receives the key.
const service = 'https://lsupload.iepose.cn';
const jobsUrl = service + '/api/jobs';

export async function checkConnection() {
  const response = await fetch(service + '/health', {
    headers: { 'X-Forward-Web': '1' },
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw Error();
  const info = await response.json();
  if (!info || typeof info !== 'object' || Array.isArray(info)) throw Error();
  return info.forward?.enabled !== false;
}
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

async function verifyFile(blob, output) {
  if (!blob.size || (output?.size != null && output.size !== blob.size))
    throw new ForwardError('DOWNLOAD_FAILED', '渠道产物为空或大小不符，请重新下载。');
  if (!output || /\.zip$/i.test(output.name)) {
    try {
      if ((await blob.slice(0, 4).text()) !== 'PK\x03\x04') throw Error();
      const { members } = await openZip(blob);
      if (![...members.values()].some((entry) => entry.bytes > 0)) throw Error();
    } catch {
      throw new ForwardError('DOWNLOAD_FAILED', '渠道 ZIP 为空、损坏或包含不安全的文件路径。');
    }
  } else {
    const prefix = (await blob.slice(0, 64 * 1024).text()).replace(/<!--[\s\S]*?-->/g, '');
    if (!/^\s*<(?:!doctype\s+html|html|head|meta|body|script|canvas|title|style|div)\b/i.test(prefix))
      throw new ForwardError('DOWNLOAD_FAILED', '返回内容不是可识别的渠道 HTML，请核对下载权限。');
  }
  return blob;
}

function httpError(status, posting, downloading) {
  const auth = status === 401 || status === 403;
  const reason = auth ? '请检查转发密钥和操作权限' : '服务返回 HTTP ' + status;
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

export function createForwardClient(password) {
  const key = typeof password === 'string' ? password.trim() : '';
  if (!/^[\x21-\x7e]+$/.test(key)) throw new ForwardError('AUTH', '请填写有效的转发密钥。');

  // The website builds links containing the key. Here even downloads go through
  // authenticated fetch. No signed URL, service response body or key goes into history.
  async function request(path, signal, form, downloading = false) {
    const posting = form !== undefined;
    const attempts = posting ? 1 : downloading ? 3 : 6;
    for (let i = 1; ; i++) {
      checkStopped(signal);
      const timeout = AbortSignal.timeout(posting || downloading ? 120000 : 10000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      try {
        const response = await fetch(jobsUrl + path, {
          method: posting ? 'POST' : 'GET',
          body: form,
          signal: combined,
          headers: { 'X-Forward-Web': '1', 'X-API-Key': key },
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
        });
        if (!response.ok || response.status === 206) throw httpError(response.status, posting, downloading);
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

  function sensitive(value) {
    return value.includes(key) || value.includes(encodeURIComponent(key));
  }

  function message(text) {
    if (typeof text !== 'string' || sensitive(text) || /https?:|lgf_|password|api.key|token/i.test(text))
      return '';
    return text.replace(/[\x00-\x1f]/g, ' ').slice(0, 200);
  }

  function validOutput(file) {
    return (
      safeSegment(file?.name) &&
      !sensitive(file.name) &&
      /\.(?:html?|zip)$/i.test(file.name) &&
      (file.size == null || (Number.isSafeInteger(file.size) && file.size > 0))
    );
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
    if (!(form instanceof FormData)) throw new ForwardError('SUBMIT_REJECTED', '打包表单无效。');
    const raw = await request('', signal, form);
    if (!safeSegment(raw?.id) || sensitive(raw.id)) throw httpError(0, true);
    return jobInfo(raw, raw.id);
  }

  async function wait(id, onUpdate, signal) {
    if (!safeSegment(id) || sensitive(id)) throw new ForwardError('QUERY_FAILED', '任务编号无效。');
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
        if (
          !Array.isArray(files) ||
          !files.length ||
          !files.every(validOutput) ||
          new Set(files.map((item) => item.name)).size !== files.length
        )
          throw new ForwardError('QUERY_FAILED', '渠道产物缺失、重名或格式不受支持，请在网页核对任务。');
        job.outputs = files.map(({ name, size }) => ({ name, size }));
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
    if (!safeSegment(id) || sensitive(id) || (output !== null && !validOutput(output)))
      throw new ForwardError('DOWNLOAD_FAILED', '任务编号或渠道文件信息无效。');
    const suffix = output ? '/files/' + encodeURIComponent(output.name) : '/archive';
    const blob = await request('/' + encodeURIComponent(id) + suffix, signal, undefined, true);
    checkStopped(signal);
    await verifyFile(blob, output);
    checkStopped(signal);
    return blob;
  }

  return { submit, wait, download };
}
