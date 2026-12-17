"""Verify the source and Windows runtime archives without touching real projects."""
from hashlib import sha256
from pathlib import Path, PurePosixPath
import json
import os
import subprocess
import tempfile
import zipfile

root = Path(__file__).resolve().parents[2]
base = root / 'artifacts'
head = 'playable-approval-workbench/'
source = base / '试玩审批工作台-独立工程.zip'
output = root / 'evidence/collaboration'
output.mkdir(parents=True, exist_ok=True)
release = json.loads((root/'distribution/release.json').read_bytes())
runtime = base / ("试玩审批工作台-v"+release['version']+"-开发环境.zip")
report = {'version': release['version'], 'artifacts': []}

def run(args, cwd):
    env = dict(os.environ)
    env.pop('NODE_PATH', None)
    proc = subprocess.run(args, cwd=cwd, capture_output=True, timeout=210, env=env,
                          creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if proc.returncode:
        print(proc.stdout.decode('utf-8', errors='replace')[-1200:])
        print(proc.stderr.decode('utf-8', errors='replace')[-1200:])
        raise RuntimeError('failed clean-room verification')
    return proc.stdout.decode('utf-8', errors='replace')

for filename in (source, runtime):
    with tempfile.TemporaryDirectory(prefix='wb-dist-') as scratch, zipfile.ZipFile(filename) as z:
        names = z.namelist()
        assert len(names) == len(set(names))
        assert all(n.startswith(head) and '..' not in PurePosixPath(n).parts for n in names)
        for n in names:
            rel = n[len(head):]
            assert not rel.startswith(('evidence/', 'artifacts/', '.git/', '.codex/'))
            assert not n.endswith(('.sqlite', 'auth.json', 'runtime.json', '.log', '.toml', '.env'))
        assert z.testzip() is None
        for n in ['package.json', 'package-lock.json', 'desktop/Workbench.csproj', 'desktop/Program.cs', 'scripts/desktop.py',
                  'docs/Codex协同开发.md', 'companion/start.js', 'companion/build-example.js',
                  'examples/approval-demo.html', 'examples/collaboration-profile.json']:
            assert z.read(head+n)==(root/n).read_bytes(), n
        assert any(n.startswith(head+'node_modules/') for n in names)==(filename==runtime)
        for path,key in [('playable-workbench.html','sha256'),('playable-workbench-lite.html','liteSha256')]:
            assert sha256(z.read(head+'distribution/'+path)).hexdigest()==release[key]
        z.extractall(Path(scratch)/'协同开发 测试')
        checkout = Path(scratch)/'协同开发 测试'/head
        info={'name':filename.name, 'files':len(names),'bytes':filename.stat().st_size,'sha256':sha256(filename.read_bytes()).hexdigest()}
        if filename==source:
            npm='npm.cmd' if os.name=='nt' else 'npm'
            run([npm,'ci','--no-fund','--no-audit'],checkout)
            results=run([npm,'run','check'],checkout)
            assert json.loads((checkout/'distribution/release.json').read_bytes())==release
            info.update(cleanInstall=True,reproducibleBuild=True,unitTests=True)
        else:
            assert 'Codex' in run(['node','companion/start.js','--help'],checkout)
            run(['node','tests/collaboration/browser.mjs'],checkout)
            browser=json.loads((checkout/'evidence/collaboration/browser.json').read_bytes())
            assert len(browser)==2 and all(row['status']=='passed' for row in browser)
            info.update(offlineInstall=True,isolatedBrowserChecks=['full','lite'])
        print(info,flush=True)
        report['artifacts'].append(info)
(output/'archives.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
