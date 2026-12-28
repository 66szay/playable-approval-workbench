import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { localBinding, localInstructions } from '../../companion/cocos-local.js';
import { launcher, archiveSha256, revision, localVersion } from '../../companion/cocos-contract.js';
import { Chat } from '../../companion/chat.js';
import { project as createManifest } from '../../src/projects/model.js';

const id = '24a6e9db-7973-4c20-9814-644af4936933';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wb-local-cocos-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  mkdirSync(join(root,'.workbench'));
  const path = join(root, '.workbench', 'project.json');
  const doc = { ...createManifest({ name: 'Cocos', engine: 'cocos' }), id, cocosLocal: localVersion };
  const save = (patch) => writeFileSync(path, JSON.stringify({...doc, ...patch}));
  const file = join(root, 'CocosLocal.ps1');
  save({});
  writeFileSync(file, launcher(id));
  writeFileSync(join(root,'index.html'),'<html>starter</html>');
  const project = {root, managed:true, canEdit:true, entry:'index.html', workbenchId:id};
  return { project, save, file };
}

test('new Cocos projects pin an immutable archive and reject command injection', () => {
  assert.match(revision,/^[0-9a-f]{40}$/);
  const path = new URL('../../workflows/cocos-local.zip',import.meta.url);
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'),archiveSha256);
  assert.ok(launcher(id).includes('/'+revision+'/workflows/cocos-local.zip'));
  assert.ok(launcher(id).includes(archiveSha256));
  assert.throws(()=>launcher("source';Start-Process invalid;#"));
  assert.match(localInstructions,/web-mobile\.zip/);
});

test('only a matching, writable and explicitly created Cocos project opts in', (t) => {
  const {project,save,file}=fixture(t);
  assert.equal(localBinding(project).id,id);
  for (const other of [{demo:true},{managed:false},{canEdit:false},{entry:'legacy.html'}])
    assert.equal(localBinding({...project,...other}),null);
  for (const other of [{engine:'html'},{engine:'auto'},{cocosLocal:undefined}]) {
    save(other);
    assert.equal(localBinding(project),null);
  }
  save({archived:true});
  assert.throws(()=>localBinding(project));
  save({id:'other-id'});
  assert.throws(()=>localBinding(project));
  save({});
  writeFileSync(file,'throw "unexpected"');
  assert.throws(()=>localBinding(project),/启动文件/);
});

test('read-only never consults the project launcher and write mode gets TS instructions', async (t) => {
  const {project,file}=fixture(t);
  const store={project, get(){}, putThread(){}, threads(){return [];}, messages(){return [];}};
  const prepared=[];
  const chat=new Chat({ store,notify(){},cli:{},connection:{token:'example'},
    setupCocos:async(p,b)=>{assert.equal(p,project);prepared.push(b.id);} });
  const instructions=[];
  chat.connect=async()=>{};
  chat.rpc={ request:async (name,opts)=>{
    assert.equal(name,'thread/start');
    instructions.push(opts.developerInstructions);
    return {thread:{id:'abc'},cwd:project.root,approvalPolicy:'on-request',approvalsReviewer:'user',
      sandbox:{type:chat.mode==='read-only'?'readOnly':'workspaceWrite'}};
  }};
  writeFileSync(file,'untrusted');
  await chat.readyThread('只读检查');
  assert.ok(!instructions[0].includes('CocosLocal.ps1'));
  chat.mode='workspace-write';
  chat.loaded=chat.threadId=null;
  await assert.rejects(()=>chat.readyThread('开发'),/启动文件/);
  writeFileSync(file,launcher(id));
  assert.deepEqual(prepared,[]);
  await chat.readyThread('开发');
  await chat.readyThread('继续开发');
  assert.deepEqual(prepared,[id]);
  assert.ok(instructions[1].includes(localInstructions));
  assert.ok(!instructions[1].includes('可直接创建或编辑该入口'));
});
