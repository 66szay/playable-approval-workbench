// Rebuild public workbench files from an isolated source snapshot. Only the public editions are updated.
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const lab = realpathSync(dirname(fileURLToPath(import.meta.url)));
const source = realpathSync(resolve(lab, '..'));
const deps = source;
const destination = join(lab, 'workbench');
if (existsSync(destination) && realpathSync(destination) !== destination)
  throw Error('Unsafe source or output path');
const load = createRequire(join(deps,'package.json'));
const esbuild = load.resolve('esbuild');
const lock = JSON.parse(readFileSync(join(source,'package-lock.json'),'utf8'));
if (load('esbuild').version !== lock.packages['node_modules/esbuild'].version)
  throw Error('Use the original esbuild version from the repository lockfile');
const temp = mkdtempSync(join(lab, '.workbench-public-'));
const text = path => readFileSync(join(temp,path),'utf8').replace(/\r\n/g,'\n');
function transform(file, ...pairs){
  let contents = text(file);
  for (const [pattern, replacement=''] of pairs){
    const next = contents.replace(pattern, () => replacement);
    if (contents === next) throw Error('Source changed in '+file+' around '+pattern);
    contents = next;
  }
  writeFileSync(join(temp,file),contents,'utf8');
}
function audit(file, data) {
  if (/房车工程中的入口为|[a-z]:[\\/]+(?:Work|Users)[\\/]+/i.test(data)) throw Error(file+' contains a private project path');
  const prohibited = /playcools|打包结果|账号密码|内置预设|合成希望|YC_打包预设|打包预设|零上|iepose|lsupload|osupload|web-game-pack|渠道|明文保存账号|内置 YC|匿名提交|仅提交|提交打包|channelPresets|channelBusy|saveChannelFile|mountChannels|ds-channel|folder-presets|folder-channel|src\/channels\/|\bch-(?:open|dialog|entry|auth|submit|preset|summary|mode|name|preview|dest)\b/i;
  const match = prohibited.exec(data);
  if(match)throw Error(file+' contains restricted source: '+match[0]+' at '+data.slice(Math.max(0,match.index-35),match.index+15));
}
// Optional real Chromium UI check. It never creates projects or grants filesystem access.
async function smoke(names) {
  const { chromium } = load('playwright-core');
  const custom = process.env.WORKBENCH_FILE_TEST_BROWSER;
  const browser = await chromium.launch({headless:true, ...(custom ? {executablePath:custom}:{channel:'chrome'}),args:['--disable-background-networking','--enable-unsafe-swiftshader']});
  try {
    for (const edition of names) {
      const errors=[];
      const ctx = await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:1440,height:960}});
      const page = await ctx.newPage();
      page.on('pageerror', error => errors.push(String(error).slice(0,180)));
      await page.goto(pathToFileURL(join(temp,'distribution',edition)).href,{waitUntil:'domcontentloaded'});
      await page.locator('#project-new').click({timeout:12000});
      await page.locator('#pj-name').fill('首个三维项目');
      await page.locator('#pj-engine').selectOption('cocos');
      const result = await page.evaluate(() => ({
        engine:document.getElementById('pj-engine')?.value,
        create:!!document.querySelector('[data-pj="create"]'),
        collaboration:!!document.querySelector('#codex-pane'),
        channelControls:document.querySelectorAll('#ds-channel,#ch-dialog,#ch-open,#ch-submit,#folder-channel,#folder-presets,.ch-entry').length,
        destinations:[...document.querySelectorAll('section[data-destination]')].map(e=>e.dataset.destination),
        review:!!window.reviewPackages,
        auth:/渠道|lsupload|账号密码|明文保存账号|匿名提交|仅提交|打包预设/.test(document.body.innerText)
      }));
      await ctx.close();
      console.log(JSON.stringify({edition, ...result, errors}));
      if (result.engine!=='cocos'||!result.create||!result.review||!result.collaboration||result.auth||result.channelControls||errors.length||result.destinations.join(',')!=='json,package')
        throw Error('Unexpected public UI for '+edition);
    }
  } finally { await browser.close(); }
}
const digest = data => createHash('sha256').update(data).digest('hex');
try {
  // Copy only the inputs used by the static HTML and its three embedded skills.
  for (const item of ['src','vendor','examples/approval-demo.html','LICENSE','package.json','scripts/build.js','scripts/skills.js','scripts/templates.js','scripts/kbtools/project_runner.py','scripts/project_versions.py','companion/cocos-contract.js','scripts/kbtools/routes.json']) {
    cpSync(join(source,item), join(temp,item), {recursive:true,filter:(path)=>{
      if (relative(source,path).split(sep).join('/') === 'src/channels') return false;
      if (lstatSync(path).isSymbolicLink()) throw Error('Refuse linked input '+path);
      return true;
    }});
  }
  if (existsSync(join(temp,'src','channels'))) throw Error('Channel sources must be absent');
  transform('scripts/build.js',
    ["import { buildSync } from 'esbuild';", "import { createRequire } from 'node:module';\nconst { buildSync } = createRequire(import.meta.url)("+JSON.stringify(esbuild)+");"],
    [/\/\/ Preserve the original preset bytes[^\n]*\nconst channelPresets = [\s\S]+?(?=const vendor = \[)/],
    ["    'channels/dialog',\n"],
    [', blank, channelPresets }',', blank }']);
  for (const edition of ['full','lite'])
    transform('src/ui/'+edition+'.html',[/^ *\{\{include:channels\/dialog\}\}\n/m]);
  transform('src/packages/index.js',
    ["import { mountChannels } from '../channels/dialog.js';\n"],
    ["  packageRoot,\n"],
    ['    busy = false,\n    revision = 0;', '    busy = false;'],
    [/^  const channels = mountChannels\(\{[\s\S]*?^  \}\);\n\n/m],
    [/^    get channelBusy\(\) \{[\s\S]*?^    \},\n/m],
    [/^ +(?:if \(added\.length\) )?revision\+\+;\n/gm]);
  transform('src/packages/panel.html',[/^  <div class="pkg-section ch-entry">[\s\S]*?^  <\/div>\n/m]);
  transform('src/approval/guide.html',[/^<section>\s*<h3>一键出渠道包<\/h3>[\s\S]*?<\/section>\s*/]);
  transform('src/collaboration/desktop.html',[/^  <button type="button" id="ds-channel"[\s\S]*?^  <\/button>\n/m]);
  transform('src/collaboration/desktop.js',[/^ +\$\('ds-channel'\).*;\n/m]);
  transform('src/workspace/index.js',
    ['    packageRoot: () => projects?.packageRoot,\n'],
    [/^  \/\/ The native shell asks through confirmLeave[\s\S]*?^    \}\);\n/m],
    [/^      if \(\s*packages\.channelBusy &&[\s\S]*?return false;\n/m]);
  transform('src/projects/manager.js',[/^    get packageRoot\(\) \{[\s\S]*?^    \},\n/m]);
  transform('src/storage/exports.html',[/^  <section data-destination="(?:channel|presets)">[\s\S]*?^  <\/section>\n/gm]);
  transform('src/storage/exports.js',
    [/^  (?:channel|presets): [^\n]*\n/gm],
    [/^\/\/ The caller captures the destination[\s\S]*?(?=^export function exportFile\()/m],
    [/      : kind === 'channel' \|\| kind === 'presets'\s*\? '[^']*'\s*:/, '      :'],
    ["const mode = kind === 'presets' ? 'read' : 'readwrite';","const mode = 'readwrite';"],
    [/mode === 'read' \? '[^']+' : '未取得写入权限，原设置保持不变'/, "'未取得写入权限，原设置保持不变'"]);
  // Generalise private local configuration exclusions rather than removing them.
  transform('src/projects/import.js',
    ['(?:web-game-pack|osupload)', '[^/]+'],
    ['|打包结果|', '|打包[^/]*|']);
  transform('scripts/project_versions.py',
    ['|打包结果|', '|打包[^/]*|'],
    ['\\.osupload-mode|', '\\.[^/]+-mode|'],
    ['"/打包结果/"', '"/打包*/"']);
  transform('src/collaboration/panel.js',['与渠道包不变','不变']);
  transform('src/timeline/guide.html',['和渠道打包会移除','会移除']);
  transform('src/knowledge/manifest.js',['/sdk|mraid|playcools/i','/sdk|mraid/i']);
  transform('src/projects/forms.js',
    ['关卡、渠道、语言等','关卡、平台、语言等'],
    ['例如，房车旅行','例如，海岛漫游'],
    ['无需出包也可记录。','无需导出也可记录。']);
  transform('src/projects/views.js',['通过渠道验证','通过发布验证']);
  transform('scripts/kbtools/routes.json',[/渠道/g,'平台']);
  transform('scripts/kbtools/project_runner.py',['用户批准或渠道验收','用户批准或发布验收']);
  transform('src/skills/playable-review-workbench/SKILL.md',
    [/^## 一键出渠道包[\s\S]*?(?=^## 第一次审阅)/m],
    ['真实渠道验收','发布验收'],
    ['Cocos 渠道源','Cocos 发布包'],
    [/，房车项目的入口是 [^。]+/],
    ['房车游戏内的背包合成工作台属于玩法。']);
  transform('src/skills/playable-workbench-dev/SKILL.md',
    ['Cocos 渠道必须提交','Cocos 项目须交付'],
    [/渠道/g,'发布']);
  execFileSync(process.execPath, ['scripts/build.js'], {cwd:temp,stdio:'inherit',env:{...process.env, NODE_PATH:'',NODE_OPTIONS:''}});
  const manifest = JSON.parse(text('distribution/release.json'));
  const readOutput = name => readFileSync(join(temp,'distribution',name));
  const {unzipSync} = createRequire(join(temp,'package.json'))('./vendor/fflate/fflate-0.8.2.min.js');
  for(const name of ['playable-review-workbench','playable-parameter-shell','playable-workbench-dev']) {
    const zip = readOutput('skills/'+name+'.zip');
    if (!text('distribution/playable-workbench.html').includes(zip.toString('base64'))) throw Error('Missing skill '+name);
    for(const [file, data] of Object.entries(unzipSync(zip))) audit(file,Buffer.from(data).toString('utf8'));
  }
  const files = ['playable-workbench.html','playable-workbench-lite.html','release.json'];
  for (const [idx,name] of files.slice(0,2).entries()) {
    const html = readOutput(name).toString('utf8');
    audit(name,html);
    if(digest(html)!==manifest[idx?'liteSha256':'sha256']) throw Error('Checksum mismatch for '+name);
    const pkg = JSON.parse(html.match(/window\.reviewPackage = (.+?);\n/)[1]);
    if(Object.keys(pkg).sort().join(',')!=='blank,edition,referenceCover,release,runtimeBase64') throw Error('Unexpected public workbench package metadata');
    audit(name+' reference cover',pkg.referenceCover);
    audit(name+' runtime',Buffer.from(pkg.runtimeBase64,'base64').toString('utf8'));
    if(!html.includes('id="stage-well"') || !html.includes('playable-workbench-project') || !html.includes('Codex'))
      throw Error('Missing required review, collaboration or project UI in '+name);
  }
  if (process.argv.includes('--smoke')) await smoke(files.slice(0,2));
  mkdirSync(destination, {recursive:true});
  for (const name of files) {
    const path = join(destination,name);
    if(existsSync(path)&&(!lstatSync(path).isFile()||realpathSync(path)!==path))throw Error('Unexpected output target '+path);
    renameSync(join(temp,'distribution',name),path);
  }
  console.log(JSON.stringify({directory:destination, ...manifest,verified:true}));
}finally {
  if (dirname(realpathSync(temp))!==lab || !basename(temp).startsWith('.workbench-public-')) throw Error('Unsafe cleanup');
  rmSync(temp,{recursive:true,force:false,maxRetries:2});
}
