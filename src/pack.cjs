// Bundle only the workbench's own sources and the two vendored libraries.
const fs = require('node:fs');
const path = require('node:path');
const {zipSync} = require('../vendor/fflate/fflate-0.8.2.min.js');

const args = process.argv.slice(2);
const lite = args[0] === '--lite';
if (lite) args.shift();
if (args.length > 1) throw Error('用法：node pack.cjs [--lite] [输出 HTML 路径]');
const output = path.resolve(args[0] || (lite?'distribution/playable-workbench-lite.html':'distribution/playable-workbench.html'));
if (!/\.html?$/i.test(output)) throw Error('输出文件需要使用 HTML 扩展名');
if (fs.existsSync(output)) {
  const existing = fs.readFileSync(output, 'utf8');
  if (!existing.includes('window.reviewPackage = ') || !existing.includes('id="stage-well"')) {
    throw Error('此路径已有其他文件，请选择新的工作台输出路径');
  }
}

const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/\r\n/g, '\n');
// Ship the same text files an agent installs. A fixed ZIP timestamp makes builds reproducible.
function skillArchive(name, files) {
  const entries = {};
  for (const file of files) {
    entries[name + '/' + file] = Buffer.from(read('skills/' + name + '/' + file));
  }
  return Buffer.from(zipSync(entries, {mtime:new Date(2000, 0, 1)})).toString('base64');
}
const {version, repository} = JSON.parse(read('release-config.json'));
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw Error('无效的工作台版本');
const edition=lite?'lite':'full';
const material = lite ? [] : ['shader-uniforms.js', 'material-driver.js'];
const runtime = [...material, 'params-runtime.js','game-clock.js', ...(lite ? ['capture.js','lite-runtime.js'] :
  ['dom-script-info.js', 'world-camera.js', 'cocos-adapter.js', 'capture.js', 'runtime.js'])];
const modules = [...material, 'params-runtime.js', ...(!lite?['sand-preview.js']:[]), 'source.js', 'shell-media.js', 'asset-workspace.js', 'shell-ui.js',
  'param-fields.js', 'params-panel.js', 'workbench.js', 'import-playable.js',
  'brush.js', ...(lite?['lite-review.js']:['hierarchy-icons.js', 'gizmo.js', 'world-controls.js']),
  'file-drop.js', 'layout.js', 'viewport.js', lite?'lite.js':'editor.js', 'update.js', 'theme.js'];
const styles = ['theme.css', 'editor.css', ...(!lite?['gizmo.css']:[]), 'shell.css', 'file-drop.css', 'viewport.css', 'update.css', 'studio.css', ...(lite?['lite.css']:[])];
const data = {
  edition,
  release: {version, repository},
  runtimeBase64: Buffer.from(runtime.map(read).join('\n;\n'), 'utf8').toString('base64'),
};
const zip = '/* fflate 0.8.2\n' + read('../vendor/fflate/LICENSE') + '*/\n' + read('../vendor/fflate/fflate-0.8.2.min.js');
const parser = '/* Acorn 8.14.1\n' + read('../vendor/acorn/LICENSE') + '*/\n' + read('../vendor/acorn/acorn-8.14.1.js');
const config = 'window.reviewPackage = ' + JSON.stringify(data).replace(/</g, '\\u003c') + ';';
const practice = Buffer.from(read('skills/playable-parameter-shell/assets/supply.html')).toString('base64');
const script = [lite?read('editor.js').split('*/')[0]+'*/':'',zip, parser, config, ...modules.map(read)].join('\n;\n').replace('{{PRACTICE_HTML}}',practice);

const editor=read('editor.html');
let html=lite ? read('lite.html').replace(/\{\{SHARED:([\w-]+)\}\}/g,(_,name)=>{
  const part=editor.split('<!-- shared:'+name+' -->')[1]?.split('<!-- /shared:'+name+' -->');
  if(part?.length!==2)throw Error('缺少共用区块 '+name);
  return part[0].trim();
}) : editor;
for (const [token, contents] of [
  ...(!lite?[
  ['{{WORKBENCH_SKILL_ZIP}}', skillArchive('playable-review-workbench', ['SKILL.md', 'agents/openai.yaml'])],
  ['{{PARAMETER_SKILL_ZIP}}', skillArchive('playable-parameter-shell', [
    'SKILL.md', 'agents/openai.yaml', 'assets/PcParamsManager.ts', 'assets/supply.html', 'scripts/workbench_params.py',
  ])],
  ['{{PRACTICE_HTML}}', practice]]:[]),
  ['<!-- REVIEW_VERSION -->', '<meta name="playable-review-version" content="' + version + '">\n    <meta name="playable-review-edition" content="'+edition+'">'],
  ['<!-- REVIEW_STYLES -->', '<style>\n' + styles.map(read).join('\n') + '\n</style>'],
  ['<!-- REVIEW_SCRIPTS -->', '<script>\n' + script.replace(/<\/script/gi, '<\\/script') + '\n</script>'],
]) {
  if (html.split(token).length !== 2) throw Error('工作台模板需要唯一插槽 ' + token);
  html = html.replace(token, () => contents);
}
fs.mkdirSync(path.dirname(output), {recursive: true});
fs.writeFileSync(output, html);
console.log('已生成 ' + output + '（' + Buffer.byteLength(html) + ' 字节）');
