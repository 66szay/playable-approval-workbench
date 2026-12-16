import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { startService, locateService } from './service.js';
import { createProject } from './project.js';
import { codexBinary, codexConnection, CodexProcess, accountModels } from './codex-process.js';
import { check } from './common.js';

const help = `
试玩审批工作台 2.1 · Codex 协同开发
  node companion/start.js [--project <目录>] [--entry <相对 HTML>] [--open]
  node companion/start.js --cli [--project <目录>]
  node companion/start.js --pair [--project <目录>] [--lite]

缺省使用单独的积分练习目录。真实工程需显式指定 --project。
  --port <端口>        仅监听 127.0.0.1，默认按项目分配，0 表示自动选择
  --profile <文件>     指定本机可信构建和验收配置
  --inbox <目录>       读取已有工作台导出的审批或审阅 JSON
  --codex <路径>       选择 Codex CLI 可执行程序的绝对路径
  --data-dir <目录>    覆盖本地协同数据目录
  --open               在默认浏览器打开一次性配对地址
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
      entry: text,
      profile: text,
      inbox: text,
      codex: text,
      'data-dir': text,
      open: flag,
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
  const options = { ...v, dataDir: v['data-dir'] };
  const project = createProject(options);
  // Keep browser storage tied to a stable, project-specific origin.
  options.port = Number(
    v.port ?? (project.demo ? 43127 : 44000 + (parseInt(project.id.slice(0, 8), 16) % 12000)),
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
      if (!v.open || !(e.code === 'EADDRINUSE' || e.message.includes('已有协同服务'))) throw e;
    }
  }
  if (service) {
    link = service.link(edition);
    console.log(
      '试玩审批工作台 v' + service.release.version + ' · ' + (service.chat.cli.version || '未找到 Codex CLI'),
    );
    console.log(
      '绑定工程  ' + project.root + '\n审批收件  ' + project.inbox + '\n候选输出  ' + project.output,
    );
    console.log('仅在本机使用。链接 15 分钟内有效且只能配对一次。请勿转发。');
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
    const response = await fetch(origin + '/launcher/pair', {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + uiAdmin,
      },
      body: JSON.stringify({ edition }),
      signal: AbortSignal.timeout(4000),
    });
    check(response.ok, '当前工程未启动或已失效，请重新启动。');
    link = (await response.json()).link;
  }
  console.log((v.lite ? '精简版' : '完整版') + '  ' + link);
  if (v.open) openPage(link);
  if (service) console.log('关闭服务请按 Ctrl+C。需要再打开时可使用 --pair 或再次运行启动器。');
}
main().catch((error) => {
  console.error(
    '启动失败 · ' + (error.code === 'EADDRINUSE' ? '端口已占用，可用 --port 0 或 --pair。' : error.message),
  );
  process.exitCode = 1;
});
