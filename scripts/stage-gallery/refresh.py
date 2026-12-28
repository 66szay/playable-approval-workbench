"""Refresh and verify the D2 and RV gallery. The prior ZIP is retained by SHA-256."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from check_kit import check, files
from inputs import HERE, KIT, digest, source, verified
from make_kit import build


@contextmanager
def lock():
    path = HERE / '.refresh.lock'
    try:
        handle = path.open('x')
    except FileExistsError:
        raise SystemExit(f'正在生成阶段验收合集，请检查 {path}')
    with handle:
        try:
            handle.write(str(os.getpid()))
            handle.flush()
            yield
        finally:
            handle.close()
            path.unlink(missing_ok=True)


def backup():
    target = KIT.with_suffix('.zip')
    if not target.exists():
        return
    data = target.read_bytes()
    saved = HERE / 'archive' / (digest(data) + '.zip')
    saved.parent.mkdir(exist_ok=True)
    if not saved.exists():
        saved.write_bytes(data)
    if saved.read_bytes() != data:
        raise RuntimeError('上版合集校验失败，已中止')


def run(force, expected, if_changed=False):
    queue = []
    for project in ['door', 'rv']:
        info = source(project)[0]
        if project == 'door' and expected and not info['mainHash'].startswith(expected.lower()):
            raise RuntimeError('当前 D2 完整包不符合指定的 SHA-256')
        print(project, info['mainHash'], info['zipHash'], flush=True)
        for edition in ['full', 'lite']:
            if not force:
                try:
                    verified(project, edition, info)
                    continue
                except (OSError, ValueError, KeyError):
                    pass
            queue.append(f'{project}-{edition}')
    if if_changed and not queue and KIT.exists() and KIT.with_suffix('.zip').is_file():
        try:
            current = files(KIT)
            if current['sha256'] == json.loads((HERE/'kit.json').read_bytes())['sha256']:
                print('合集、阶段包和实测截图一致，复用现有验收包。', flush=True)
                return
        except (AssertionError, ValueError, KeyError, OSError):
            pass
    backup()
    if queue:
        subprocess.run([sys.executable, '-B', '-X', 'utf8', Path(__file__).with_name('verify.py'), *queue], check=True)
    with TemporaryDirectory(prefix='.stage-kit-', dir=KIT.parent) as tmp:
        candidate = KIT.parent / tmp / KIT.name
        build(candidate)
        report = check(candidate)
        if expected and not report['games']['door']['sha256'].startswith(expected.lower()):
            raise RuntimeError('验收时 D2 发生变更，请重试')
        # All preview URLs are stable. Replace the gallery only after validating its contents.
        paths = sorted(p for p in candidate.rglob('*') if p.is_file())
        paths.sort(key=lambda path: path.name == '开始验收.html')
        for path in paths:
            dest = KIT / path.relative_to(candidate)
            dest.parent.mkdir(parents=True, exist_ok=True)
            if not dest.exists() or path.read_bytes() != dest.read_bytes():
                os.replace(path, dest)
        os.replace(candidate.with_suffix('.zip'), KIT.with_suffix('.zip'))
        assert files(KIT)['sha256'] == report['sha256']
        (HERE / 'kit.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), 'utf-8')
        print(KIT / '开始验收.html', report['size'], report['sha256'], flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--force', action='store_true', help='重新实测两版工作台全部项目')
    parser.add_argument('--expect-d2', help='要求当前 D2 HTML 匹配此 SHA-256 或其前缀')
    parser.add_argument('--if-changed', action='store_true', help='校验现有合集，一致则复用')
    options = parser.parse_args()
    with lock():
        run(options.force, options.expect_d2, options.if_changed)


if __name__ == '__main__':
    main()
