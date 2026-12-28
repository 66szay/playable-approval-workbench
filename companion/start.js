import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { startService, locateService } from './service.js';
import { createProject } from './project.js';
import { codexBinary, codexConnection, CodexProcess, accountModels } from './codex-process.js';
import { check, digest, sha } from './common.js';

const help = `
试玩审批工作台 2.1 · Codex 协同开发
  node companion/start.js [--project <目录>] [--entry <相对 HTML>] [--open]
  node companion/start.js --cli [--project <目录>]
  node companion/start.js --pair [--project <目录>] [--lite]

未指定目录时可在工作台新建或打开工程，也可用 --project 指定开发目录。
  --port <端口>        仅监听 127.0.0.1，默认按项目分配，0 表示自动选择
  --profile <文件>     指定本机可信构建和验收配置
  --inbox <目录>       读取已有工作台导出的审批或审阅 JSON
  --codex <路径>       选择 Codex CLI 可执行程序的绝对路径
  --data-dir <目录>    覆盖本地协同数据目录
  --open               在默认浏览器打开一次性配对地址
  --resume <目录>      本次配对尝试恢复浏览器中已授权的工作台工程
  --browser            在当前 HTML 内连接，手动启动时显示一次性连接码
  --challenge <摘要>   仅用于 HTML 一键连接，需同时使用 --browser
  --lite               打开精简版
  --pair               为正在运行的服务生成新配对地址
  --cli                启动已连接本工程 MCP 工具的终端 Codex
  Ctrl+C               停止本次服务（不影响其他 Codex 进程）
`;

function openPage(url) {
  check(/^http:\/\/127\.0\.0\.1:\d+\/(?:lite)?#pair=[\w-]+$/.test(url), '无效的本地地址');
  const [app, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  const child = spawn(app, args, { stdio: 'ignore', windowsHide: true, detached: true, shell: false });
  child.on('error', () => console.warn('浏览器没有启动，请复制上方配对地址打开。'));
  child.unref();
}

async function main() {
  const text = { type: 'string' },
    flag = { type: 'boolean' };
  const { values: v } = parseArgs({
    options: {
      port: text,
      project: text,
      resume: text,
      challenge: text,
      entry: text,
      profile: text,
      inbox: text,
      codex: text,
      'data-dir': text,
      open: flag,
      browser: flag,
      cli: flag,
      lite: flag,
      pair: flag,
      help: flag,
    },
  });
  if (v.help) {
    console.log(help);
    return;
  }
  const options = { ...v, browser: v.browser || !v.project, dataDir: v['data-dir'] };
  if (v.resume) check(v.open && !v.project && !v.cli && !v.pair, '恢复工程需要单独使用 --open --resume <目录>');
  const inline = v.browser && !v.open && !v.pair && !v.cli;
  if (v.challenge !== undefined) check(inline && digest(v.challenge), '原页连接参数无效。');
  // Manual launches have no initiating page. Give the user a one-time code
  // to paste into that page, using the same exchange as a protocol launch.
  const code = inline && !v.challenge ? randomBytes(32).toString('hex') : null;
  if (code) options.challenge = sha(code);
  const project = createProject(options);
  // Keep browser storage tied to a stable, project-specific origin.
  options.port = Number(
    v.port ?? (project.demo || v.browser ? 43127 : 44000 + (parseInt(project.id.slice(0, 8), 16) % 12000)),
  );
  check(Number.isInteger(options.port) && options.port >= 0 && options.port <= 65535, '无效端口');
  if (v.cli) {
    const { origin, cliToken } = locateService(project);
    const cli = codexBinary(v.codex);
    check(cli.binary, cli.error);
    const connection = { endpoint: origin + '/mcp', token: cliToken };
    const { args, env } = codexConnection(connection, false);
    const rpc = new CodexProcess({
      binary: cli.binary,
      cwd: project.root,
      connection,
      onEvent() {},
      onRequest() {},
      onExit() {},
    });
    try {
      await rpc.initialize();
      const { models, configured } = await accountModels(rpc);
      const suggested =
        models.find((m) => m.id === configured) || models.find((m) => m.recommended) || models[0];
      if (suggested) args.push('-m', suggested.id);
    } finally {
      await rpc.close();
    }
    const child = spawn(cli.binary, [...args, '-C', project.root, '-s', 'read-only', '-a', 'on-request'], {
      cwd: project.root,
      env,
      stdio: 'inherit',
      shell: false,
    });
    const [status] = await once(child, 'exit');
    process.exitCode = status || 0;
    return;
  }
  const edition = v.lite ? 'lite' : 'full';
  let service, link;
  if (!v.pair) {
    try {
      service = await startService(options);
    } catch (e) {
      if ((!v.open && !inline) || !(e.code === 'EADDRINUSE' || e.message.includes('已有协同服务'))) throw e;
      if (v.browser) {
        let existing;
        try {
          existing = locateService(project);
          process.kill(existing.pid, 0);
        } catch {
          throw Error('本机端口已占用，请先关闭原协同服务或占用端口的程序，再启动当前工程。');
        }
        check(existing.origin === 'http://127.0.0.1:' + options.port,
          '当前工程已在其他端口运行。请使用原配对入口，或停止原服务后重新启动。');
      }
    }
  }
  if (service) {
    if (!inline) link = service.link(edition);
    console.log(
      '试玩审批工作台 v' + service.release.version + ' · ' + (service.chat.cli.version || '未找到 Codex CLI'),
    );
    if (project.demo) console.log('协同服务已启动，工程会随工作台切换。');
    else console.log('绑定工程  ' + project.root + '\n审批收件  ' + project.inbox + '\n候选输出  ' + project.output);
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      console.log('\n正在关闭本地协同服务…');
      await service.close();
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    if (process.platform === 'win32') process.on('SIGBREAK', shutdown);
  } else {
    const { origin, uiAdmin } = locateService(project);
    if (inline) {
      // Old servers treat every launcher request as a URL request.
      const response = await fetch(origin + '/launcher/status', {
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
      const info = response.ok && await response.json();
      check(info?.service === 'playable-workbench' && info.inline === true,
        '当前服务不支持原页连接，请先停止旧服务，再从当前 HTML 启动。');
    }
    const response = await fetch(origin + '/launcher/pair', {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + uiAdmin,
      },
      body: JSON.stringify(inline ? { challenge: options.challenge } : { edition }),
      signal: AbortSignal.timeout(4000),
    });
    check(response.ok, '当前工程未启动或已失效，请重新启动。');
    const result = await response.json();
    if (inline) check(result?.ok === true, '本机服务未能确认原页连接，请重试。');
    else link = result.link;
  }
  if (inline) {
    if (code) {
      console.log('请在原 HTML 页的「协同」中粘贴以下一次性连接码。请勿转发，过期后可重新运行启动脚本。');
      console.log(code);
      if (!service && process.stdin.isTTY) {
        console.log('已有服务正在运行。复制连接码后按 Enter 关闭此窗口。');
        process.stdin.once('data', () => process.stdin.pause());
      }
    }
    if (service) console.log('保留此窗口以继续协同，按 Ctrl+C 停止服务。');
    return;
  }
  console.log('仅在本机使用。链接 15 分钟内有效且只能配对一次。请勿转发。');
  console.log((v.lite ? '精简版' : '完整版') + '  ' + link);
  if (v.open) openPage(link);
  if (service) console.log('关闭服务请按 Ctrl+C。需要再打开时可使用 --pair 或再次运行启动器。');
}
main().catch((error) => {
  console.error(
    '启动失败 · ' + (error.code === 'EADDRINUSE' ? '端口已占用，可用 --port 0 或 --pair。' : error.message),
  );
  process.exitCode = 1;
  if (process.argv.includes('--browser') && process.stdin.isTTY) {
    console.error('按 Enter 关闭此窗口。');
    process.stdin.once('data', () => process.stdin.pause());
  }
});
