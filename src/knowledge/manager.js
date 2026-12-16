import { tag, button } from './preview.js';
import { newID, bytesLabel, subset, kinds, blocked, makeLibrary, verifyAll, references } from './manifest.js';
import { workflow, projectKit, analyze, routes } from './projects.js';
import { outputName, exportJSON } from '../storage/exports.js';
import { download } from '../ui/dom.js';
import { compositionEditor } from './compose.js';

const $ = (id) => document.getElementById('kb-' + id);
const paragraph = (value) => tag('p', '', value);
function field(name, element, id) {
  const label = tag('label', '', name);
  element.id = 'kb-' + id;
  label.append(element);
  return label;
}
function input(value = '', max = 90, multi = false) {
  const n = tag(multi ? 'textarea' : 'input');
  n.value = value;
  n.maxLength = max;
  return n;
}
function select(choices, current) {
  const n = tag('select');
  for (const [value, label] of choices) n.add(new Option(label, value));
  if (current) n.value = current;
  return n;
}
function routeOf(engine) {
  if (Object.hasOwn(routes, engine)) return engine;
  if (/cocos|creator|^[23]\.\d+(?:\.\d+)?$/i.test(engine)) return 'cocos';
  if (/html/i.test(engine)) return 'html';
  return '';
}
const engineField = (engine) =>
  select(
    Object.entries(routes).map(([k, v]) => [k, v.name]),
    routeOf(engine) || 'html',
  );

export function createManager({ repo, current, filtered, run, replace, message, playable, filterProject }) {
  const modal = $('modal'),
    body = $('modal-content'),
    error = $('error');
  const close = () => modal.close();
  $('modal-close').onclick = close;
  function fail(reason) {
    error.textContent = reason?.message || String(reason);
    error.hidden = false;
  }
  function show(title) {
    $('modal-title').textContent = title;
    error.hidden = true;
    body.replaceChildren();
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
  }
  function submit(title, fn) {
    const actions = tag('div', 'kb-subactions');
    const ok = button(
      title,
      () => {
        error.hidden = true;
        try {
          fn();
        } catch (e) {
          fail(e);
        }
      },
      'accent',
    );
    ok.id = 'kb-submit';
    actions.append(button('取消', close), ok);
    body.append(actions);
    return ok;
  }
  function removeLib(row) {
    if (
      !confirm(
        row.embedded
          ? '从本机列表移除随附知识库？可以在管理中恢复，原始文件不变。'
          : '删除本机知识库「' +
              row.name +
              '」及其编辑、选型记录？此操作不能撤销，不会删除导入的原 ZIP 或项目文件。',
      )
    )
      return;
    close();
    run('正在移除知识库', async () => {
      replace(await repo.remove(row.key));
      message('已从本机工作台移除知识库');
    });
  }
  function restore() {
    close();
    run('正在打开随附库', async () => replace(await repo.restoreSeed()));
  }
  function overview() {
    const lib = current();
    if (!lib) return;
    show('项目概览 · ' + lib.doc.name);
    const rows = [...lib.entries.values()].filter((e) => !lib.hidden.has(e.id));
    const counts = new Map(
      [...lib.projects.keys()].map((id) => [id, { entries: 0, restricted: 0, files: 0, byKind: {} }]),
    );
    let restricted = 0;
    for (const e of rows) {
      const stats = counts.get(e.project);
      stats.entries++;
      stats.byKind[e.kind] = (stats.byKind[e.kind] || 0) + 1;
      if (blocked(e, lib)) {
        stats.restricted++;
        restricted++;
      }
    }
    for (const f of lib.files.values()) counts.get(f.project).files++;
    const projects = [...lib.projects.values()]
      .map((p) => ({ ...p, ...counts.get(p.id) }))
      .sort((a, b) => b.entries - a.entries);
    const source = lib.doc.provenance || {};
    const analysis = lib.doc.analysis || {};
    const info = tag('div', 'kb-stats');
    const items = [
      ['来源项目', projects.length],
      ['可见条目', rows.length],
      ['仅供查阅', restricted],
      ['独立文件', lib.hashes.size],
    ];
    for (const [key, n] of items) {
      const box = tag('div');
      box.append(tag('b', '', n.toLocaleString('zh-CN')), tag('small', '', key));
      info.append(box);
    }
    body.append(
      info,
      paragraph(
        [source.source, source.basis, source.rights].filter(Boolean).join(' · ') ||
          '项目分析只读取本地文件。预览和引用匹配需在目标工程复核。',
      ),
    );
    if (analysis.unresolvedCount || source.skipped) {
      body.append(
        tag(
          'p',
          'kb-warning',
          '未解析引用 ' +
            (analysis.unresolvedCount || 0) +
            ' 个 · 跳过 ' +
            (source.skipped || 0) +
            ' 项。可导出分析 JSON 查看详情。',
        ),
      );
    }
    const actions = tag('div', 'kb-subactions');
    const save = button('导出分析 JSON', () => {
      close();
      run('正在导出分析结果', async () => {
        await exportJSON(outputName(lib.doc.name + '-分析.json'), {
          format: 'playable-knowledge-analysis',
          version: 1,
          id: lib.doc.id,
          name: lib.doc.name,
          engine: lib.doc.engine,
          projects,
          entries: rows.length,
          restricted,
          files: lib.files.size,
          blobs: lib.hashes.size,
          bytes: lib.total,
          provenance: source,
          analysis,
          workflow: lib.doc.workflow,
          unavailable: [...lib.files.values()]
            .filter((f) => f.missing || blocked(f))
            .map(({ project, path, state, missing }) => ({ project, path, state, missing })),
        });
        message('已导出项目分析 JSON');
      });
    });
    save.id = 'kb-analysis-export';
    actions.append(
      save,
      button('生成工作流', () => build(true), 'accent'),
    );
    body.append(actions);
    const route = Object.hasOwn(routes, lib.doc.engine) ? routes[lib.doc.engine] : null;
    if (route) {
      body.append(tag('h3', '', '开发流程 · ' + route.name));
      if (lib.doc.workflow?.brief) body.append(paragraph(lib.doc.workflow.brief));
      const list = tag('ol', 'kb-steps');
      for (const [, name, note] of route.steps) {
        const li = tag('li');
        li.append(tag('b', '', name), tag('small', '', note));
        list.append(li);
      }
      body.append(list);
    } else body.append(paragraph('该库包含多个来源。建项时可选择轻量 HTML、团队 HTML 或 Cocos Creator。'));
    body.append(tag('h3', '', '按来源拆分'));
    for (const p of projects) {
      const row = tag('div', 'kb-small-row kb-project-row'),
        left = tag('div');
      const type = routes[routeOf(p.engine)]?.name || p.engine;
      left.append(
        tag('b', '', p.name),
        tag(
          'small',
          '',
          [type, p.entries + ' 条', p.files + ' 份索引', p.restricted ? p.restricted + ' 项受限' : '']
            .filter(Boolean)
            .join(' · '),
        ),
      );
      const browse = button('筛选', () => {
        close();
        filterProject(p.id);
      });
      const copy = button('拆为项目库', () => build(false, p));
      copy.disabled = browse.disabled = !p.entries;
      row.append(left, browse, copy);
      body.append(row);
    }
  }
  function manage() {
    show('管理知识库');
    body.append(
      paragraph(
        '库和选型按当前浏览器保存。清理站点数据前，请先导出需要保留的副本。随附库的原始内容保存在工作台文件中。',
      ),
    );
    for (const row of repo.all()) {
      const el = tag('div', 'kb-small-row'),
        detail = tag('div');
      const active = row.key === repo.active;
      detail.append(
        tag('b', '', row.name + (row.embedded ? ' · 随附' : row.temporary ? ' · 临时' : '')),
        tag('small', '', row.entries + ' 条 · ' + row.files + ' 个文件 · ' + bytesLabel(row.bytes)),
      );
      const open = button(active ? '当前库' : '切换', () => {
        close();
        run('正在切换知识库', async () => replace(await repo.open(row.key)));
      });
      open.disabled = active;
      const del = button(row.embedded ? '移除' : '删除', () => removeLib(row), 'kb-delete');
      del.dataset.key = row.key;
      el.append(detail, open, del);
      body.append(el);
    }
    if (repo.seedHidden) body.append(button('恢复随附知识库', restore));
    const lib = current();
    if (!lib) return;
    body.append(tag('h3', '', '当前知识库 · ' + lib.doc.name));
    const counts = new Map();
    for (const f of lib.files.values())
      if (f.missing) counts.set(f.missing, (counts.get(f.missing) || 0) + 1);
    body.append(
      paragraph(
        '按内容去重后 ' +
          lib.hashes.size +
          ' 份 · ' +
          bytesLabel(lib.total) +
          '。' +
          ([...counts].map(([reason, n]) => reason + ' ' + n + ' 份').join('，') ||
            '所有已登记文件均有数据。'),
      ),
    );
    if (lib.doc.provenance?.rights) body.append(paragraph(lib.doc.provenance.rights));
    if (lib.hidden.size) {
      const removed = tag('details');
      removed.append(tag('summary', '', '已移除条目 · ' + lib.hidden.size));
      for (const id of lib.hidden) {
        const e = lib.entries.get(id);
        if (!e) continue;
        const row = tag('div', 'kb-small-row');
        row.append(
          tag('div', '', e.title),
          button('恢复', () => {
            const needed = new Set([id]);
            for (const key of needed)
              for (const child of references(lib.entries.get(key)).entries) needed.add(child);
            const linked = lib.changes.hidden.filter((key) => needed.has(key)).length - 1;
            if (linked > 0 && !confirm('需要同时恢复 ' + linked + ' 项关联组件，继续恢复？')) return;
            replace(repo.update(lib, (c) => (c.hidden = c.hidden.filter((v) => !needed.has(v)))));
            manage();
          }),
        );
        removed.append(row);
      }
      body.append(removed);
    }
    const actions = tag('div', 'kb-subactions');
    const verify = button('校验资源', () => {
      close();
      run('正在逐一核对 SHA-256', async (progress) => {
        const n = await verifyAll(lib, progress);
        message('校验通过 · ' + n + ' 份数据，已跳过仅索引记录');
      });
    });
    verify.id = 'kb-verify';
    const exportAll = button(
      '导出整库 ZIP',
      () => {
        if (!confirm('将导出当前库内的原始文件与来源记录，可能含内部资料。请仅与授权人员共享。继续导出？'))
          return;
        close();
        run('正在准备知识库', async (progress) => {
          const bytes = await repo.share(lib, progress);
          download(outputName(lib.doc.name + '.playkb.zip'), bytes, 'application/zip');
          message('已生成可重新导入的知识库 ZIP');
        });
      },
      'accent',
    );
    exportAll.id = 'kb-export-all';
    actions.append(verify, exportAll);
    body.append(actions);
  }

  function edit(e, group = false) {
    const lib = current();
    const ids = [...lib.selected];
    if (group && ids.length < 2) return message('请至少选中两项再建立组合');
    show(group ? '建立组件组合' : '编辑知识条目');
    const title = input(group ? '' : e.title);
    const comboKinds = ['hud', 'settlement', 'guide', 'ui', 'effect', 'motion'];
    const choices = group ? comboKinds : Object.keys(kinds);
    const kind = select(
      choices.map((k) => [k, kinds[k]]),
      group ? 'ui' : e.kind,
    );
    const tags = input(group ? '' : (e.tags || []).join('，'), 480);
    const notes = input(group ? '' : e.userNote || '', 3000, true);
    body.append(
      paragraph(
        group
          ? '将所选 ' + ids.length + ' 项组织成同一组件集合。保留原文件、依赖及使用状态。'
          : '标题、分类与补充说明存为本机编辑，原件、指纹和使用限定保持不变。',
      ),
      field('名称', title, 'entry-name'),
      field('分类', kind, 'entry-kind'),
      field('检索标签 · 用逗号分隔', tags, 'entry-tags'),
      field('复用说明', notes, 'entry-note'),
    );
    const customize =
      group || (e?.manualGroup && e.members?.length)
        ? compositionEditor(body, lib, group ? ids : e.members, e)
        : null;
    submit(group ? '创建组合' : '保存', () => {
      if (!title.value.trim()) throw Error('请填写名称');
      const attributes = {
        title: title.value.trim(),
        kind: kind.value,
        tags: tags.value
          .split(/[,，、]/)
          .map((t) => t.trim())
          .filter(Boolean),
        userNote: notes.value.trim(),
        ...customize?.(),
      };
      const id = group ? 'group-' + newID() : e.id;
      const result = repo.update(lib, (config) => {
        if (group)
          config.groups.push({
            summary: '本机建立的组件集合',
            ...attributes,
            id,
            project: lib.entries.get(ids[0]).project,
            members: ids,
            state: 'candidate',
          });
        else config.overrides[id] = attributes;
      });
      close();
      replace(result, id);
      message(group ? '已建立组合' : '已保存本机编辑');
    });
  }
  function remove(e) {
    const lib = current();
    const used = [...lib.entries.values()].filter(
      (r) => r !== e && !lib.hidden.has(r.id) && references(r).entries.has(e.id),
    );
    if (used.length) return message('该条目被「' + used[0].title + '」等组合或模块引用，请先移除上层引用。');
    if (!confirm('从当前库移除「' + e.title + '」？可在管理中恢复，不改动原件。')) return;
    const result = repo.update(lib, (c) => {
      c.hidden.push(e.id);
      c.selected = c.selected.filter((id) => id !== e.id);
    });
    replace(result);
    message('已移除条目，可从管理中恢复');
  }
  function build(downloadNow = false, project = null) {
    const lib = current();
    show(downloadNow ? '生成项目工作流' : '新建项目库');
    const name = input(project?.name || (lib ? lib.doc.name + (downloadNow ? '' : ' · 项目副本') : ''));
    const brief = input(lib?.doc.workflow?.brief || '', 4000, true);
    const engine = engineField(project?.engine || lib?.doc.engine);
    const choices = [];
    if (lib?.selected.size) choices.push(['selected', '当前选型 · ' + lib.selected.size + ' 项']);
    if (lib && filtered().length) choices.push(['filter', '当前筛选结果 · ' + filtered().length + ' 项']);
    if (lib) for (const [key, p] of lib.projects) choices.push(['project/' + key, '来源 · ' + p.name]);
    choices.push(['empty', '空白项目']);
    const scope = select(
      choices,
      project
        ? 'project/' + project.id
        : lib?.selected.size
          ? 'selected'
          : downloadNow && filtered().length
            ? 'filter'
            : 'empty',
    );
    const help = tag('div', 'kb-flow');
    function scopeRows() {
      const source = scope.value;
      return source === 'empty'
        ? []
        : source === 'selected'
          ? [...lib.selected].map((id) => lib.entries.get(id))
          : source === 'filter'
            ? filtered()
            : [...lib.entries.values()].filter((e) => e.project === source.slice(8) && !lib.hidden.has(e.id));
    }
    engine.onchange = () => (help.textContent = routes[engine.value].steps.map((v) => v[1]).join(' → '));
    scope.onchange = () => {
      const types = new Set(
        scopeRows()
          .map((r) => routeOf(lib.projects.get(r.project)?.engine))
          .filter(Boolean),
      );
      const fallback = routeOf(lib?.doc.engine);
      const recommended =
        scope.value.startsWith('project/') || !fallback
          ? types.size === 1
            ? [...types][0]
            : fallback
          : fallback;
      if (recommended) engine.value = recommended;
      engine.onchange();
    };
    scope.onchange();
    body.append(
      paragraph(
        downloadNow
          ? '生成可离线使用的项目 ZIP，内含项目知识库、阶段清单、需求文件和 Python 3.10+ 流程工具。'
          : '将需要的知识按项目独立保存。也可先建空白库，再通过分析项目补充文件。',
      ),
      field('项目名称', name, 'project-name'),
      field('内容范围', scope, 'scope'),
      field('开发入口', engine, 'engine'),
      help,
      field('需求与验收要点', brief, 'brief'),
    );
    const desc = paragraph(
      '自动带入组件依赖。拒用项和仅索引项不会作为原件选入。来源规范和授权不会因复制而改变。',
    );
    body.append(desc);
    submit(downloadNow ? '生成工作流 ZIP' : '创建项目库', () => {
      const label = name.value.trim();
      if (!label) throw Error('请填写项目名称');
      const rows = scopeRows();
      const ok = rows.filter((e) => !blocked(e, lib));
      if (rows.length && !ok.length) throw Error('该范围没有可用资源');
      if (
        rows.length > ok.length &&
        !confirm('选区中有 ' + (rows.length - ok.length) + ' 项拒用、仅索引或依赖受限的条目，仅带入可用项？')
      )
        return;
      const options = { name: label, engine: engine.value, id: newID() };
      const doc = ok.length
        ? subset(
            lib,
            ok.map((e) => e.id),
            options,
          )
        : { ...options, format: 'playable-knowledge', version: 1, projects: [], files: [], entries: [] };
      doc.workflow = workflow(label, engine.value, brief.value.trim());
      if (!doc.projects.length) doc.projects.push({ id: doc.id, name: label, engine: engine.value });
      const size = new Map(doc.files.map((f) => [f.sha256, f.size]));
      const count = bytesLabel([...size.values()].reduce((a, b) => a + b, 0));
      if (
        doc.files.length > 200 &&
        !confirm('含依赖共 ' + doc.files.length + ' 个文件，约 ' + count + '。确定继续？')
      )
        return;
      close();
      run('正在构建项目库', async (progress) => {
        if (downloadNow) {
          const result = await projectKit(
            makeLibrary(doc, lib?.read || (() => {})),
            engine.value,
            brief.value.trim(),
            progress,
          );
          download(outputName(label + '-工作流.zip'), result, 'application/zip');
          message('已生成项目工作流 · ' + doc.entries.length + ' 条知识');
        } else {
          replace(await repo.fromData(doc, lib?.read || (() => {}), progress));
          message('已建立项目库 · ' + doc.entries.length + ' 条知识');
        }
      });
    });
  }

  function analysis() {
    show('分析项目与入库');
    const lib = current(),
      game = playable();
    const name = input(game?.name?.replace(/\.html?$/i, '') || '');
    let files = [];
    const count = paragraph('支持单文件 HTML、资源、多选文件、完整目录和项目 ZIP。');
    const canAppend = lib && !repo.embedded;
    const dest = select(
      [
        ['create', '独立项目库'],
        ...(canAppend ? [['merge', '追加到当前库「' + lib.doc.name + '」']] : []),
        ...(lib ? [['append', '保留原库，合并为独立副本']] : []),
      ],
      canAppend && !lib.entries.size ? 'merge' : 'create',
    );
    const engine = select([['auto', '自动识别'], ...Object.entries(routes).map(([k, v]) => [k, v.name])]);
    const includeEvidence = tag('input');
    includeEvidence.type = 'checkbox';
    includeEvidence.id = 'kb-include-evidence';
    const evidenceLabel = tag('label', 'kb-check-line');
    evidenceLabel.append(
      includeEvidence,
      '收录项目根目录下的历史验收、测试与变体，排除这些目录对引擎判断的影响',
    );
    const actions = tag('div', 'kb-subactions');
    for (const directory of [false, true]) {
      const n = input('');
      n.type = 'file';
      n.multiple = true;
      n.hidden = true;
      n.id = directory ? 'kb-folder-files' : 'kb-project-files';
      if (directory) n.webkitdirectory = true;
      n.onchange = () => {
        if (!n.files?.length) return;
        files = Array.from(n.files);
        name.value = directory
          ? files[0].webkitRelativePath.split('/')[0]
          : files[0].name.replace(/\.[^.]+$/, '');
        count.textContent =
          '已选择 ' + files.length + ' 个文件 · ' + bytesLabel(files.reduce((sum, f) => sum + f.size, 0));
      };
      actions.append(
        n,
        button(directory ? '选择目录' : '选择文件或 ZIP', () => n.click()),
      );
    }
    if (game)
      actions.append(
        button('读取当前试玩', () => {
          files = [new File([game.originalHTML], game.name, { type: 'text/html' })];
          name.value = game.name.replace(/\.html?$/i, '');
          count.textContent = '从当前试玩原件提取内嵌图片、音频和可读取的 GLB。';
        }),
      );
    body.append(
      paragraph(
        '本机静态分析，不执行项目脚本。会收录源码和认可格式的资源。请选择可分享的目录，不要包含密钥和私密文档。',
      ),
      actions,
      count,
      field('项目名称', name, 'analysis-name'),
      field('开发入口', engine, 'analysis-engine'),
      field('保存方式', dest, 'analysis-dest'),
      evidenceLabel,
    );
    submit('开始分析', () => {
      const title = name.value.trim();
      if (!files.length || !title) throw Error('请选择项目并填写项目名称');
      close();
      run('索引资源与依赖', async (progress) => {
        const project = await analyze(files, title, progress, engine.value, includeEvidence.checked);
        const skipped = project.doc.provenance.skipped;
        const added = project.doc.entries.length;
        let data = project.doc;
        let read = project.read;
        if (dest.value === 'append') {
          data = subset(
            lib,
            [...lib.entries.keys()].filter((id) => !lib.hidden.has(id)),
            { name: lib.doc.name + ' + ' + title, whole: true, hidden: lib.hidden },
          );
          data.projects.push(...project.doc.projects);
          data.files.push(...project.doc.files);
          data.entries.push(...project.doc.entries);
          read = (sha) => (project.hashes.has(sha) ? project.read(sha) : lib.read(sha));
        }
        if (dest.value === 'merge') replace(await repo.append(lib, project, progress));
        else {
          data.engine = project.doc.engine;
          data.workflow = workflow(data.name, data.engine, '');
          replace(await repo.fromData(data, read, progress));
        }
        message(
          '已收录 ' +
            added +
            ' 项 · 跳过 ' +
            skipped +
            ' 项 · ' +
            routes[project.doc.engine].name +
            ' · 仅静态分析' +
            (repo.temporary ? ' · 请及时导出整库' : ''),
        );
      });
    });
  }
  return { manage, overview, edit, remove, restore, analysis, build };
}
