"""Initialize only a workbench-created Cocos starter, without replacing any source file."""
import argparse
import json
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playable import build, creator_project, fingerprint, iteration, workspace  # noqa: E402
from playable.workspace import require  # noqa: E402

PROFILE = 'settings/v2/packages/v2-local.json'
INPUTS = ('assets', 'design', 'settings', 'package.json', 'tsconfig.json', 'buildConfig_web-mobile.json')

def check_binding(root, expected):
    doc, manifest, target, parent = iteration.baseline(root, 'index.html', None)
    require(doc.get('engine') == 'cocos' and doc.get('cocosLocal') == '3.8.8-v1'
            and doc.get('id') == expected and target == root/'index.html', '绑定工程、引擎或入口不符')
    require(not doc.get('drafts'), '请先处理已有草稿')
    return doc, manifest, parent

def prepare(root, expected, offline):
    require(not workspace.linked(root), '工程路径不能使用目录链接')
    root = root.resolve(strict=True)
    with iteration.iteration_lock(root):
        doc, stamp, parent = check_binding(root, expected)
        cfg = build.local_path(root, PROFILE)
        if cfg.is_file():
            require(workspace.read_json(cfg).get('compiler') == 'local-web' and all(
                build.local_path(root, key).exists() for key in INPUTS if key != 'design'), '已有工程不完整，请保留现场')
            creator_project.dependencies(offline)
            require(check_binding(root, expected)[1] == stamp, '依赖检测期间工程基线变化')
            return {'status': 'ready', 'parent': parent, 'reused': True, 'id': expected}
        require(len(doc['versions']) == 1 and doc['versions'][0].get('kind') == 'starter'
                and len(doc['versions'][0]['packages']) == 1, '仅为新建的空白 Cocos 工程初始化')
        def guard():
            require(not any(build.local_path(root, k).exists() for k in (*INPUTS, 'build', 'cocos-web.json',
                    'src', 'library', 'playable.build.json')), '工作目录已有工程输入，已保留原件')
            require(not workspace.extra_previews(root, root/'index.html', doc), '检测到另一个试玩入口')
        guard()
        with tempfile.TemporaryDirectory(prefix='.cocos-', dir=root.parent) as tmp:
            staged = Path(tmp)/'source'
            creator_project.initialize(staged, root.name, offline=offline)
            require(check_binding(root, expected)[1] == stamp, '准备期间版本发生变化，请重试')
            guard()
            hashes = fingerprint.source_hashes(staged)
            original = {p.relative_to(staged).as_posix(): build.digest(p.read_bytes()) for p in staged.rglob('*') if p.is_file()}
            moved = []
            try:
                for key in (*INPUTS, '.gitignore'):
                    dest = build.local_path(root, key)
                    if key == '.gitignore' and dest.exists():
                        continue
                    require(not dest.exists(), f'保留新增文件 {key}')
                    (staged/key).rename(dest)
                    moved.append(key)
                require(fingerprint.source_hashes(root) == hashes, '有并发编辑，请检查工程目录')
                require(check_binding(root, expected)[1] == stamp, '准备期间版本发生变化')
            except (OSError, ValueError, KeyError, TypeError):
                for key in reversed(moved):
                    path = root/key
                    # Never discard concurrent user edits, even while undoing partial initialization.
                    if workspace.linked(path):
                        continue
                    items = list(path.rglob('*')) if path.is_dir() else [path]
                    if all(not workspace.linked(p) and (p.is_dir() or build.digest(p.read_bytes())
                           == original.get(p.relative_to(root).as_posix())) for p in items):
                        path.rename(staged/key)
                raise
        return {'status':'ready','parent':parent,'reused':False,'id':expected}

if __name__ == '__main__':
    args = argparse.ArgumentParser()
    args.add_argument('project',type=Path)
    args.add_argument('id')
    args.add_argument('--offline',action='store_true')
    opts = args.parse_args()
    try:
        print(json.dumps(prepare(opts.project, opts.id, opts.offline), ensure_ascii=False))
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))
