"""Run the local workbench against the packaged browser regressions."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from review_test_support import APPROVAL_DEMO, WORKBENCH

HERE = Path(__file__).resolve().parent
LITE = WORKBENCH.with_name('playable-workbench-lite.html')


def cases(args, out):
    yield 'packages', 'verify_packages.py', WORKBENCH, APPROVAL_DEMO, out / 'packages'
    yield 'packages-lite', 'verify_packages.py', LITE, APPROVAL_DEMO, out / 'packages-lite'
    yield 'layout-export', 'verify_layout_export.py'
    yield 'lite', 'verify_lite.py'
    yield 'projects', 'verify_projects.py', '--out', out / 'projects'
    yield 'stage-previews', 'verify_stage_previews.py'
    yield 'autoplay', 'verify_autoplay.py'
    yield 'preview-base', 'verify_preview_base.py'
    if args.smoke:
        return
    yield 'project-storage', 'verify_project_storage.py', '--out', out / 'project-storage'
    yield 'project-entry', 'verify_project_entry.py', '--out', out / 'project-entry'
    yield 'legacy-stage-links', 'verify_legacy_stage_links.py'
    yield 'version-cards', 'verify_version_cards.py', '--out', out / 'version-cards'
    yield 'latest-playable', 'verify_latest_playable.py', '--out', out / 'latest-playable'
    yield 'params', 'verify-params.py', WORKBENCH
    yield 'param-groups', 'verify_param_groups.py', WORKBENCH, LITE
    yield 'curves', 'verify_curves.py', WORKBENCH, LITE
    yield 'curve-drafts', 'verify_curve_drafts.py'
    yield 'skill-guide', 'verify-skill-guide.py', WORKBENCH
    yield 'update', 'verify-update.py', WORKBENCH, LITE
    yield 'asset-cards', 'verify_asset_cards.py'
    yield 'audio', 'verify_audio.py', '--out', out / 'audio'
    yield 'channel-packing', 'verify_channel_packing.py', '--out', out / 'channel-packing'
    yield 'channel-builds', 'verify_channel_builds.py'
    yield 'channel-desktop', 'verify_channel_desktop.py'
    yield 'channel-settings', 'verify_channel_settings.py'
    yield 'export-folders', 'verify_export_folders.py'
    yield 'knowledge', 'verify_library.py'
    if args.knowledge:
        case=['hope-library','verify_hope_library.py','--out',out/'hope-library','--library',args.knowledge.resolve()]
        if args.embedded:case.extend(['--embedded',args.embedded.resolve()])
        yield case
        yield 'library-storage','verify_library_storage.py','--library',args.knowledge.resolve(),'--out',out/'library-storage'
    if args.rv_html or args.brick or args.cake or args.cake_assets:
        check=['project-analysis','verify_project_analysis.py','--out',out/'project-analysis']
        for key in ['rv_html','brick','cake','cake_assets']:
            if path:=getattr(args,key):
                check.extend(['--'+key.replace('_','-'),path.resolve()])
        yield check
    for name in ('brush', 'annotation_capture', 'dynamic_dom', 'file_drop', 'layout', 'materials', 'selection', 'object_note', 'shortcuts',
                 'themes', 'viewport', 'preview_pixels', 'lifecycle', 'picking', 'html_camera', 'timeline', 'scene_menu', 'pause_key', 'rewind',
                 'html_replay', 'history_objects', 'replay_swap', 'replay_clock', 'instance_capture', 'history_approval', 'state_scrub'):
        yield name, f'verify_{name}.py'
    yield 'instance-camera', 'verify_instance_camera.py', '--out', out / 'instance-camera'
    yield 'history-hierarchy', 'verify_history_hierarchy.py', '--out', out / 'history-hierarchy'
    yield ('editable-replay', 'verify_editable_replay.py', '--out', out / 'editable-replay',
           *(['--game', args.rv.resolve()] if args.rv else []))
    yield ('replay-matrix', 'verify_replay_matrix.py', '--out', out / 'replay-matrix',
           *(['--game', args.rv.resolve()] if args.rv else []))
    yield 'no-replay-scrub', 'verify_no_replay_scrub.py', '--out', out / 'no-replay-scrub'
    yield 'trace-only', 'verify_trace_only.py', '--out', out / 'trace-only'
    yield 'cocos-overlays', 'verify_cocos_overlays.py', '--out', out / 'cocos-overlays'
    for test in ['state_2d','adaptive_2d','mixed_2d_replay','state_renderers']:
        yield test, 'verify_'+test+'.py', '--out', out / test
    if args.brick:
        yield 'brick-camera', 'verify_instance_camera.py', '--game', args.brick.resolve(), '--out', out / 'brick-camera'
    for label, html in [('full', WORKBENCH), ('lite', LITE)]:
        yield f'model-{label}', 'verify_model_preview.py', html, out / f'model-{label}', '--glb', HERE / 'fixtures/triangle.glb'
    if args.rv:
        for name in ('viewport_selection', 'world_camera', 'viewport'):
            yield f'rv-{name}', f'verify_{name}.py', '--game', args.rv.resolve()
        yield 'replay-cocos', 'verify_cocos_replay.py', '--game', args.rv.resolve(), '--out', out / 'replay-cocos'
        yield 'state-cocos', 'verify_state_cocos.py', '--game', args.rv.resolve(), '--out', out / 'state-cocos'
        yield 'rv-partial-edits', 'verify_rv_partial_edits.py', '--game', args.rv.resolve(), '--out', out / 'rv-partial-edits'
        yield 'scrub-cocos', 'verify_no_replay_scrub.py', '--game', args.rv.resolve(), '--out', out / 'scrub-cocos'
    if args.cake:
        yield 'replay-cake', 'verify_cocos_replay.py', '--cake', args.cake.resolve(), '--out', out / 'replay-cake'
    if args.sand:
        yield 'sand-preview', 'verify_sand_preview.py', '--game', args.sand.resolve()
    if args.rv_html:
        for name in ['html_camera', 'rv_rewind']:
            yield 'rv-' + name, f'verify_{name}.py', '--game', args.rv_html.resolve(), '--out', out / name


def run(args, out):
    out.mkdir(parents=True, exist_ok=True)
    hashes = {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in (WORKBENCH, LITE)}

    def check(case):
        name, script, *params = case
        result = subprocess.run([sys.executable, '-B', '-X', 'utf8', HERE / script, *params],
                                cwd=HERE, capture_output=True, encoding='utf8', errors='replace')
        (out / (name + '.log')).write_text(result.stdout + result.stderr, encoding='utf8')
        print(('FAIL ' if result.returncode else 'PASS ') + name, flush=True)
        if result.returncode:
            print(result.stdout + result.stderr, file=sys.stderr, flush=True)
        return name, result.returncode

    with ThreadPoolExecutor(args.jobs) as pool:
        results = dict(pool.map(check, cases(args, out)))
    report = {'sha256': hashes, 'exitCodes': results}
    (out / 'report.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf8')
    failures = sum(code != 0 for code in results.values())
    print(f'{len(results)-failures}/{len(results)} passed')
    return int(bool(failures))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--smoke', action='store_true', help='Run packages, approval, layout export, Lite and project exchange')
    parser.add_argument('--out', type=Path, help='Keep logs, reports and fixture exports in this directory')
    parser.add_argument('--jobs', type=int, default=1, help='Number of concurrent Chrome instances')
    parser.add_argument('--rv', type=Path, help='Optional Cocos repair level HTML for camera and picking regressions')
    parser.add_argument('--cake', type=Path, help='Optional Cocos bakery game for automatic replay')
    parser.add_argument('--brick', type=Path, help='Brick RV HTML for offscreen instancing, picking and rewind')
    parser.add_argument('--sand', type=Path, help='Optional R7 sand HTML for custom-scene regressions')
    parser.add_argument('--rv-html', type=Path, help='Standalone daytime RV HTML v1.1 for rewind and camera tests')
    parser.add_argument('--knowledge', type=Path, help='Optional private Hope library ZIP for offline verification')
    parser.add_argument('--embedded', type=Path, help='Optional HTML with preloaded Hope library')
    parser.add_argument('--cake-assets', type=Path, help='Optional Cocos bakery assets directory for source analysis')
    opts = parser.parse_args()
    if opts.embedded and not opts.knowledge:parser.error('--embedded requires --knowledge')
    if opts.smoke and (opts.rv or opts.sand or opts.rv_html or opts.cake or opts.brick or opts.knowledge or opts.cake_assets):
        parser.error('External game checks require the complete suite')
    if not WORKBENCH.is_file() or not LITE.is_file():
        parser.error('Run npm run build first')
    if opts.out:
        sys.exit(run(opts, opts.out.resolve()))
    with tempfile.TemporaryDirectory() as tmp:
        sys.exit(run(opts, Path(tmp)))
