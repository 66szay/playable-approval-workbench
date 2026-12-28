'use strict';
// No project code runs in the compiler process. The emitted script contains static
// factories and explicit dependency tables, including stable Cocos component IDs.
const path = require('node:path');
const fs = require('node:fs');
const stage = path.resolve(process.argv[2]);
const ts = require(path.join(stage, 'typescript.js'));
const q = JSON.stringify;

function compile({rows, config}) {
  if (ts.version !== '5.9.3') throw Error('Unexpected TypeScript version');
  const key = file => path.resolve(file).replaceAll('\\','/');
  const full = name => key(path.join(stage, 'assets', name));
  const root = key(stage);
  const declarations = root + '/cc.d.ts';
  const scripts = new Map(rows.map(r => [full(r.name), r]));
  const env = {EDITOR:false, PREVIEW:false, BUILD:true, WEB:true, DEV:false, DEBUG:false,
    TEST:false, JSB:false, NATIVE:false, MINIGAME:false, RUNTIME_BASED:false, SUPPORT_JIT:true};
  const envFile = full('___v2ccenv.d.ts');
  if (scripts.has(envFile)) throw Error('Reserved declaration file');
  scripts.set(envFile, {code:"declare module 'cc/env' {\n" +
    Object.keys(env).map(name => "export const " + name + ": boolean;").join('\n')+"\n}"});

  function resolve(name, file) {
    if (name === 'cc' || name === 'cc/env') return name;
    if (!/^\.\.?\//.test(name) || name.includes('\\')) throw Error('Unsupported import '+name+' in '+file);
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), name)).replace(/\.(?:ts|js)$/,'');
    if (base === '..' || base.startsWith('../')) throw Error('Import outside assets '+name+' in '+file);
    const match = [base + '.ts', base + '/index.ts'].find(n => scripts.has(full(n)));
    if (!match) throw Error('Unresolved local import '+name+' in '+file);
    return match;
  }

  // Read the project's own strictness. Creator's generated base config is deliberately
  // not consulted: all declarations come from verified packages, even on a clean PC.
  const parsed = ts.parseConfigFileTextToJson('tsconfig.json',config);
  if (parsed.error) throw Error(ts.flattenDiagnosticMessageText(parsed.error.messageText,'\n'));
  const strict = parsed.config?.compilerOptions?.strict ?? false;
  if (typeof strict !== 'boolean') throw Error('tsconfig.json compilerOptions.strict must be boolean');
  const options = {
    target:ts.ScriptTarget.ES2020, module:ts.ModuleKind.CommonJS,
    experimentalDecorators:true, useDefineForClassFields:false,
    allowJs:false, strict, noEmitOnError:true, skipLibCheck:true, types:[],
    removeComments:true, newLine:ts.NewLineKind.LineFeed,
    lib:['lib.es2020.d.ts','lib.dom.d.ts'], moduleResolution:ts.ModuleResolutionKind.Node10,
    forceConsistentCasingInFileNames:true, esModuleInterop:true
  };
  const host = ts.createCompilerHost(options);
  const exists = name => scripts.has(key(name)) || (key(name) === declarations ||
    (path.posix.dirname(key(name)) === root && /^lib[.a-z0-9-]*\.d\.ts$/.test(path.basename(name)))) && fs.existsSync(name);
  host.fileExists = exists;
  host.readFile = name => scripts.get(key(name))?.code ?? (exists(name) ? fs.readFileSync(name, 'utf8') : undefined);
  host.getSourceFile = (name, language) => {
    const source = host.readFile(name);
    return source === undefined ? undefined : ts.createSourceFile(name,source,language,true);
  };
  host.resolveModuleNames = (names,file) => names.map(n => {
    if (n === 'cc' || n === 'cc/env') return undefined; // Ambient modules from the official engine types.
    const parent = scripts.get(key(file))?.name;
    if (!parent) return undefined;
    return {resolvedFileName:full(resolve(n,parent)), extension:ts.Extension.Ts};
  });
  const program = ts.createProgram([...scripts.keys(),declarations],options,host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) throw Error(ts.formatDiagnostics(diagnostics.slice(0,20),host));
  const bodies = new Map();
  const emitted = program.emit(undefined,(file,data,bom,err,inputs) => {
    if (inputs?.length === 1) bodies.set(key(inputs[0].fileName),data);
  });
  if (emitted.emitSkipped) throw Error(ts.formatDiagnostics(emitted.diagnostics,host));
  const factories = [], ids = new Set();
  for (const row of rows) {
    if (!row.id) continue;
    const file = full(row.name);
    const source = program.getSourceFile(file);
    const body = bodies.get(file);
    if (!source || body === undefined || ids.has(row.id)) throw Error('Missing script or duplicate UUID: '+row.name);
    ids.add(row.id);
    const deps = Object.create(null);
    let component;
    function inspect(node) {
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require')))
        throw Error('Dynamic module loading is disabled in '+row.name);
      if (ts.isImportEqualsDeclaration(node)) throw Error('Use ES imports in '+row.name);
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        const n = node.moduleSpecifier.text;
        deps[n] = resolve(n,row.name);
      }
      if (ts.isClassDeclaration(node)) {
        const decorated = (ts.getDecorators(node) || []).some(d => {
          const ref = ts.isCallExpression(d.expression) ? d.expression.expression : d.expression;
          return (ts.isPropertyAccessExpression(ref) ? ref.name.text : ref.text) === 'ccclass';
        });
        if (decorated) {
          if (component || !node.name) throw Error('Expected a single named @ccclass in '+row.name);
          component = node.name.text;
        }
      }
      ts.forEachChild(node,inspect);
    }
    inspect(source);
    const exportClass = component ? '\nreturn '+component+';' : '';
    factories.push('['+q(row.name)+',['+q(row.id)+','+q(deps)+',function(module,exports,require){\n'+body+exportClass+'\n}]]');
  }
  return '(function(){\nconst factories=new Map([\n'+factories.join(',\n')+
    '\n]);\nwindow.installProjectScripts=function(cc){\n'+
    'const classes=new Map(),modules=new Map([["cc",cc],["cc/env",'+q(env)+']]);\n'+
    'function load(name){\n'+
    'if(modules.has(name))return modules.get(name);\n'+
    'if(!factories.has(name))throw Error("Unknown TS import "+name);\n'+
    'const [id,deps,factory]=factories.get(name),module={exports:{}};\n'+
    'modules.set(name,module.exports);\n'+
    'const component=factory(module,module.exports,key=>load(deps[key]));\n'+
    'if(component)classes.set(id,component);\n'+
    'modules.set(name,module.exports);return module.exports;\n}\n'+
    'for(const name of factories.keys())load(name);\nreturn classes;\n};\n})();\n';
}
try {
  process.stdout.write(compile(JSON.parse(fs.readFileSync(0,'utf8'))));
} catch (err) {
  process.stderr.write(String(err.stack || err.message)+'\n');
  process.exitCode = 1;
}
