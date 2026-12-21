import {
  versionOf,
  locate,
  ancestors,
  contents,
  orderedTree,
  engines,
  number,
  short,
  bytesText,
} from './model.js';
import { recordTypes } from './records.js';
import {
  action,
  primary,
  link,
  esc,
  icon,
  small,
  badge,
  hint,
  field,
  area,
  row,
  empty,
  when,
  engineField,
} from './ui.js';

const sections = { versions: '版本管理', deliveries: '交付清单', activity: '开发记录', settings: '工程设置' };
const search = (placeholder) =>
  '<label class="pj-search">' +
  icon('search') +
  '<input id="pj-query" type="search" autocomplete="off" placeholder="' +
  esc(placeholder) +
  '" aria-label="' +
  esc(placeholder) +
  '"></label>';
const tab = (key, label, chosen) => action('tab', label, key, '', '', chosen ? 'aria-current="page"' : '');
const subnav = (buttons) => '<nav aria-label="版本详情" class="pj-subnav">' + buttons + '</nav>';
const buttons = (items) => '<div class="pj-inline">' + items + '</div>';
const heading = (label, extra = '') =>
  '<div class="pj-between"><h3>' + esc(label) + '</h3>' + extra + '</div>';
const chip = (v) => badge(number(v) + ' · ' + v.branch);
const list = (body) => '<div class="pj-list">' + body + '</div>';
const box = (body) => '<div class="pj-box">' + body + '</div>';
const stack = (body) => '<div class="pj-fields">' + body + '</div>';
const inList = (key, body) => '<div data-match="' + esc(key) + '">' + body + '</div>';
const none = '<p class="pj-no-results" hidden>未找到匹配的记录</p>';
const packKey = (f) => [f.name, f.sha256, f.spec, ...f.paths].join(' ');
const activeAttr = (active) => (active ? ' aria-current="true"' : '');
const labelOf = (v) => number(v) + ' · ' + v.title;
const code = (text) => '<code>' + esc(text) + '</code>';
const mid = (label, value) =>
  '<div class="pj-pair"><span>' + esc(label) + '</span><div>' + value + '</div></div>';
const packageCount = (d) => d.versions.reduce((n, v) => n + v.packages.length, 0);
function split(side, main) {
  return (
    '<div class="pj-columns"><section class="pj-index">' +
    side +
    '</section><section class="pj-details">' +
    main +
    '</section></div>'
  );
}
function more(label, items) {
  return (
    '<details class="pj-actions"><summary aria-label="' +
    esc(label) +
    '" title="' +
    esc(label) +
    '"><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path stroke-width="3.5" d="M5 12h.01 M12 12h.01 M19 12h.01"/></svg></summary><div>' +
    items +
    '</div></details>'
  );
}
export function projectPage(c) {
  const doc = c.ref.doc;
  const nav =
    Object.keys(sections)
      .map((key) =>
        action(
          key,
          sections[key] + (key === 'deliveries' && c.cart.size ? ' · ' + c.cart.size : ''),
          '',
          '',
          key,
          c.page === key ? 'aria-current="page"' : '',
        ),
      )
      .join('') +
    action('recent', '切换工程', '', 'pj-side-action', 'folder', 'aria-label="切换工程" title="切换工程"');
  const page = { versions, deliveries, activity, settings }[c.page];
  return {
    title: doc.name,
    mode: 'center',
    nav,
    status:
      engines[doc.engine] +
      '  /  ' +
      (c.ref.folder ? (c.ref.folder.name === doc.name ? '本地目录' : c.ref.folder.name) : '本机浏览器') +
      (doc.archived ? ' · 已归档' : ''),
    body: page(c, doc),
  };
}
function versions(c, doc) {
  if (!doc.versions.length) {
    return empty(
      '还没有试玩版本',
      '生成试玩 HTML 或 ZIP 后，工作台会自动纳入版本并打开。',
      link('add', '导入外部版本') + link('log', '记录开发进展'),
      'versions',
    );
  }
  const selected = versionOf(doc, c.selected) || locate(doc, doc.current).version;
  const current = locate(doc, doc.current).version;
  const tree = orderedTree(doc);
  const meta =
    heading('版本 · ' + tree.length, link('add', '导入外部版本', '', 'plus')) +
    search('名称、分支、文件、指纹、批注');
  const side =
    meta +
    '<div class="pj-scroll">' +
    tree
      .map(({ v, depth, fork }) => {
        const key = [
          labelOf(v),
          v.branch,
          v.source,
          v.note,
          v.author,
          v.packages.map(packKey).join(' '),
          doc.records
            .filter((r) => r.versionId === v.id)
            .map((r) => r.label)
            .join(' '),
        ].join(' ');
        const parent = versionOf(doc, v.parentId);
        const status =
          (v.id === current.id ? '工作版 · ' : '') + (v.origin === 'unknown' ? '来源未明' : v.branch);
        const detail =
          (fork && parent ? '源自 ' + number(parent) + ' · ' : '') +
          status +
          ' · ' +
          v.packages.length +
          ' 包';
        return inList(
          key,
          '<button type="button" class="pj-version" data-pj="select" data-value="' +
            v.id +
            '" data-parent="' +
            (v.parentId || '') +
            '"' +
            activeAttr(v.id === selected.id) +
            ' style="--indent:' +
            Math.min(depth, 5) +
            '"><i class="pj-dot' +
            (fork ? ' fork' : '') +
            (v.origin === 'unknown' ? ' detached' : '') +
            '"></i><span class="pj-grow"><span class="pj-version-name">' +
            code(number(v)) +
            ' ' +
            esc(v.title) +
            '</span><small class="pj-ellipsis">' +
            esc(detail) +
            '</small></span>' +
            (doc.drafts.some((d) => v.packages.some((f) => f.id === d.packageId))
              ? badge('草稿', 'warn')
              : '') +
            '</button>',
        );
      })
      .join('') +
    none +
    '</div>';
  const v = selected;
  const chain = ancestors(doc, v);
  const parents = chain.length
    ? chain
        .slice(0, 3)
        .map((a, i) => small(['父版', '祖父版', '更早'][i]) + link('select', number(a), a.id))
        .join('') + (chain.length > 3 ? link('tab', '共 ' + chain.length + ' 代', 'compare') : '')
    : small(v.origin === 'unknown' ? '来源未明' : '起始版本');
  const reviews = doc.records.filter((r) => r.versionId === v.id);
  const editable = c.host.current() && c.bound === doc.current;
  const ops = more(
    '更多版本操作',
    link('fork', '从此版分支', '', 'versions') +
      link('describe', '整理版本信息', '', 'settings') +
      link('relation', '修订父版本', '', 'folder') +
      (current !== v ? link('restore', '恢复为新版本', '', 'back') : '') +
      '<hr>' +
      link('all-cart', '整版加入交付', '', 'deliveries') +
      link('log', '添加开发记录', '', 'activity'),
  );
  const top =
    '<div class="pj-between"><div class="pj-inline">' +
    chip(v) +
    (v === current ? badge('工作版', 'ok') : '') +
    small(when(v.at)) +
    '</div>' +
    buttons((editable && v === current ? link('save', '保存新版本', '', 'plus') : '') + ops) +
    '</div>' +
    '<h2>' +
    esc(v.title) +
    '</h2>' +
    (v.note ? '<p class="pj-note">' + esc(v.note) + '</p>' : '') +
    '<div class="pj-trace">' +
    parents +
    (v.origin === 'unknown' ? link('relation', '补充来源') : '') +
    '</div>';
  const nav = subnav(
    tab('packages', '包体 ' + v.packages.length, c.tab === 'packages') +
      tab('compare', '变更与来源', c.tab === 'compare') +
      tab('reviews', '审阅 ' + reviews.length, c.tab === 'reviews'),
  );
  const detail =
    c.tab === 'reviews'
      ? reviewRows(c, reviews)
      : c.tab === 'compare'
        ? comparison(doc, v, chain)
        : packs(c, doc, v);
  return split(
    side,
    '<div class="pj-stage-header">' + top + '</div>' + nav + '<div class="pj-subpage">' + detail + '</div>',
  );
}
function packs(c, doc, v) {
  const items = v.packages.map((f) => {
    const draft = doc.drafts.find((d) => d.packageId === f.id);
    const sets = doc.deliveries.filter((d) => d.items.some((i) => i.packageId === f.id));
    const checked = c.cart.has(f.id);
    const active = c.bound === f.id;
    const actions = buttons(
      primary('preview', active ? '返回编辑' : draft ? '继续草稿' : '打开试玩', f.id, 'play') +
        action('cart', checked ? '已加入' : '加入交付', f.id, checked ? 'accent-quiet' : '') +
        more(
          '更多包体操作',
          link('original', '导出原件', f.id, 'download') +
            (draft ? link('draft-file', '导出草稿', f.id) + link('discard', '放弃草稿', f.id) : '') +
            link('copy-sha', '复制 SHA-256', f.id),
        ),
    );
    const sources = f.inputs
      .map((id) => {
        const r = locate(doc, id);
        return link('select', number(r.version) + ' · ' + r.item.name, r.version.id);
      })
      .join('');
    const nested =
      '<details class="pj-locations"><summary>文件位置与指纹' +
      (f.paths.length > 1 ? ' · ' + f.paths.length + ' 个来源' : '') +
      '</summary>' +
      (f.paths.length ? f.paths.map((path) => row('来源', path)).join('') : '') +
      row('归档', c.ref.folder ? '.workbench/objects/' + f.sha256 : '浏览器内独立保存') +
      row('SHA-256', f.sha256) +
      (sources ? mid('输入包体', sources) : '') +
      (draft ? row('草稿修改', when(draft.at)) : '') +
      '</details>';
    return (
      '<article class="pj-package"' +
      activeAttr(f.id === doc.current) +
      '><div class="pj-between"><div class="pj-item-title">' +
      icon('file') +
      '<div class="pj-grow"><b>' +
      esc(f.name) +
      '</b> ' +
      (draft ? badge('有草稿', 'warn') : '') +
      (f.id === doc.current ? badge('当前', 'ok') : '') +
      '<div class="pj-inline">' +
      small(bytesText(f.size)) +
      ' ' +
      (f.spec ? small(f.spec) : '') +
      '</div></div></div>' +
      actions +
      '</div>' +
      nested +
      (sets.length
        ? '<div class="pj-trace">' +
          small('交付引用') +
          sets
            .map((d) => link('delivery', 'D' + String(d.seq).padStart(3, '0') + ' · ' + d.title, d.id))
            .join('') +
          '</div>'
        : '') +
      '</article>'
    );
  });
  return (
    (c.cart.size
      ? '<div class="pj-between pj-selection">' +
        small('已选 ' + c.cart.size + ' 份 · 可跨版本继续勾选') +
        link('basket', '查看待交付') +
        '</div>'
      : '') +
    list(items.join('')) +
    hint('交付和原件导出都使用已保存版本。草稿修改需先保存为新版本。')
  );
}
function comparison(doc, v, chain) {
  const parent = chain[0];
  const rows = [];
  const used = new Set();
  for (const file of v.packages) {
    const source =
      parent?.packages.find(
        (f) => !used.has(f.id) && (file.inputs.includes(f.id) || f.sha256 === file.sha256),
      ) || parent?.packages.find((f) => !used.has(f.id) && f.name === file.name);
    if (source) used.add(source.id);
    const changed = source && source.sha256 !== file.sha256;
    const delta = source ? file.size - source.size : 0;
    const label = source ? (changed ? '内容改变' : '原件相同') : parent ? '本版新增' : '初始文件';
    rows.push(
      mid(
        label,
        esc(file.name) +
          (changed ? ' · ' + (delta >= 0 ? '+' : '−') + bytesText(Math.abs(delta)) : '') +
          '<div>' +
          code((changed ? short(source.sha256) + ' → ' : '') + short(file.sha256)) +
          (changed ? link('diff', '对比参数与布局', source.id + ':' + file.id) : '') +
          '</div>',
      ),
    );
  }
  if (parent)
    for (const old of parent.packages) if (!used.has(old.id)) rows.push(row('本版未包含', old.name));
  return (
    heading('版本信息', link('relation', '修订父版本')) +
    box(
      row(
        '登记方式',
        {
          import: '外部导入',
          detected: '自动检测',
          edit: '工作台保存',
          branch: '分支起点',
          restore: '历史恢复',
          script: '脚本构建',
          demo: '内置示例',
        }[v.kind] || v.kind,
      ) +
        row('源码关联', v.source || '仅有包体') +
        (v.author ? row('制作者', v.author) : '') +
        (v.restoredFrom
          ? mid('恢复自', link('select', labelOf(versionOf(doc, v.restoredFrom)), v.restoredFrom))
          : '') +
        (chain.length
          ? mid('完整来源', buttons(chain.map((a) => link('select', labelOf(a), a.id)).join('')))
          : '') +
        (doc.versions.some((child) => child.parentId === v.id)
          ? mid(
              '直接子版',
              buttons(
                doc.versions
                  .filter((child) => child.parentId === v.id)
                  .map((a) => link('select', labelOf(a), a.id))
                  .join(''),
              ),
            )
          : ''),
    ) +
    heading(parent ? '对比父版 ' + number(parent) : '包体指纹') +
    box(rows.join('')) +
    hint('通过输入关系、文件指纹和同名文件进行对照。只记录可核对的文件变化。')
  );
}
function reviewRows(c, records) {
  return (
    heading('该版本的审阅与附件', link('attach', '关联 JSON', '', 'plus')) +
    (records.length
      ? list(
          [...records]
            .reverse()
            .map(
              (r) =>
                '<div class="pj-row"><div class="pj-grow">' +
                badge(recordTypes[r.kind] || '资料') +
                ' ' +
                small(when(r.at)) +
                '<p class="pj-note">' +
                esc(r.label) +
                '</p>' +
                small(locate(c.ref.doc, r.packageId).item.name + ' · ' + short(r.subject)) +
                '</div>' +
                (r.preview ? badge('含预览调整', 'warn') : '') +
                link('inspect-record', '查看', r.id) +
                '</div>',
            )
            .join(''),
        )
      : empty('尚无审阅记录', '在试玩中记录批注，或关联现有审阅与验收文件。', '', 'activity')) +
    hint('审批只针对匹配的导入原件。关联的外部文件仅供追溯，工作台不会代替审阅人批准。')
  );
}
function deliveries(c, doc) {
  const selected = doc.deliveries.find((d) => d.id === c.delivery);
  const side =
    heading('交付单 · ' + doc.deliveries.length, link('basket', '选择包体', '', 'plus')) +
    '<div class="pj-scroll">' +
    '<button type="button" data-pj="basket" class="pj-option"' +
    activeAttr(!selected) +
    '><b>待交付</b>' +
    small('已选 ' + c.cart.size + ' 份') +
    '</button>' +
    [...doc.deliveries]
      .reverse()
      .map(
        (d) =>
          '<button type="button" data-pj="delivery" data-value="' +
          d.id +
          '" class="pj-option"' +
          activeAttr(d === selected) +
          '><b>D' +
          String(d.seq).padStart(3, '0') +
          ' · ' +
          esc(d.title) +
          '</b>' +
          small(d.items.length + ' 份 · ' + when(d.at)) +
          '</button>',
      )
      .join('') +
    '</div>';
  if (selected) {
    const d = selected;
    return split(
      side,
      stack(
        '<div class="pj-between"><h2>' +
          esc(d.title) +
          '</h2>' +
          buttons(
            (c.ref.folder ? action('folder-delivery', '写入交付目录', d.id, '', 'folder') : '') +
              primary('export-delivery', '导出交付 ZIP', d.id, 'download'),
          ) +
          '</div>' +
          buttons(badge('清单已冻结', 'ok') + small(when(d.at)) + small(d.items.length + ' 份原件')) +
          (d.note ? '<p class="pj-note">' + esc(d.note) + '</p>' : '') +
          list(
            d.items
              .map(
                (i) =>
                  '<div class="pj-row">' +
                  icon('file') +
                  '<div class="pj-grow"><b>' +
                  esc(i.name) +
                  '</b><div>' +
                  code(short(i.sha256)) +
                  ' ' +
                  small(bytesText(i.size)) +
                  '</div></div>' +
                  link('select', labelOf(versionOf(doc, i.versionId)), i.versionId) +
                  link('original', '原件', i.packageId, 'download') +
                  '</div>',
              )
              .join(''),
          ) +
          hint('清单锁定文件来源与指纹。导出不代表已发送、已审批或已通过渠道验证。'),
      ),
    );
  }
  if (!doc.versions.length)
    return split(
      side,
      empty('还没有可交付的包体', '先添加一个试玩版本。', primary('add', '导入外部版本'), 'deliveries'),
    );
  return split(
    side,
    stack(
      heading(
        '跨版本选择包体',
        buttons(
          link('clear-cart', '清空') +
            primary('new-delivery', '创建交付单 · ' + c.cart.size, '', '', c.cart.size ? '' : 'disabled'),
        ),
      ) +
        search('搜索版本、包名、规格或指纹') +
        list(
          [...doc.versions]
            .reverse()
            .flatMap((v) =>
              v.packages.map((f) =>
                inList(
                  [labelOf(v), v.branch, packKey(f)].join(' '),
                  '<label class="pj-row pj-pick"><input type="checkbox" data-cart="' +
                    f.id +
                    '" ' +
                    (c.cart.has(f.id) ? 'checked' : '') +
                    '>' +
                    '<div class="pj-grow"><b>' +
                    esc(f.name) +
                    '</b><div>' +
                    small(labelOf(v) + ' · ' + v.branch) +
                    '</div></div>' +
                    code(short(f.sha256)) +
                    '</label>',
                ),
              ),
            )
            .join('') + none,
        ) +
        hint('可以混合不同版本。重名文件将自动区分，交付 ZIP 中会附上清单。'),
    ),
  );
}
function activity(c, doc) {
  const history = doc.log
    .map((e) => ({ ...e }))
    .concat(
      doc.records.map((r) => ({
        text: (recordTypes[r.kind] || '资料') + ' · ' + r.label,
        at: r.at,
        record: r.id,
        versionId: r.versionId,
      })),
    );
  history.sort((a, b) => b.at.localeCompare(a.at));
  return stack(
    heading(
      '修改与审阅记录',
      buttons((doc.current ? link('attach', '关联 JSON') : '') + primary('log', '新增开发记录', '', 'plus')),
    ) +
      search('查找记录或版本') +
      (history.length
        ? list(
            history
              .map((e) => {
                const v = versionOf(doc, e.versionId);
                return inList(
                  e.text + (v ? ' ' + labelOf(v) : ''),
                  '<div class="pj-row">' +
                    small(when(e.at)) +
                    '<div class="pj-grow">' +
                    esc(e.text) +
                    '</div>' +
                    (v ? link('select', number(v), v.id) : '') +
                    (e.record ? link('inspect-record', '查看', e.record) : '') +
                    (e.file ? link('history-file', '取回文件', e.id, 'download') : '') +
                    '</div>',
                );
              })
              .join('') + none,
          )
        : empty('还没有记录', '可以先记录需求和开发进度。', '', 'activity')),
  );
}
function settings(c, doc) {
  const refs = contents(doc);
  return (
    '<div class="pj-settings">' +
    stack(
      heading('工程信息', action('update', '保存信息', '', 'accent-quiet')) +
        '<div class="pj-grid">' +
        field('name', '工程名称', doc.name) +
        engineField(doc.engine) +
        '</div>' +
        area('brief', '项目需求与说明', doc.brief) +
        field('source', '关联源码或原项目', doc.source, '源码路径、提交号或构建清单', 2000) +
        hint('只保存来源和交付证据。工程备份不会复制可编辑源码或引擎缓存。'),
    ) +
    stack(
      heading('存储与维护') +
        box(
          (c.ref.folder
            ? row('开发目录', c.ref.folder.name) +
              row('关联构建目录', c.ref.sourceFolder?.name || '仅开发目录') +
              action('link-builds', c.ref.sourceFolder ? '重新关联构建目录' : '关联构建目录') +
              (c.ref.sourceFolder ? link('unlink-builds', '取消关联') : '')
            : row('位置', '旧版浏览器工程 · 请另存到目录')) +
            row('版本', doc.versions.length + ' 版 · ' + packageCount(doc) + ' 份包体') +
            row(
              '内容占用',
              refs.size + ' 份独立内容 · ' + bytesText([...refs.values()].reduce((a, b) => a + b, 0)),
            ) +
            '<details class="pj-more"><summary>' +
            (c.ref.folder ? '目录结构与工程标识' : '工程标识') +
            '</summary>' +
            (c.ref.folder
              ? row('试玩入口', 'index.html') +
                row('构建配置', 'build.json') +
                row('审批收件', 'inbox/') +
                row('版本库', '.workbench/')
              : '') +
            row('工程标识', doc.id) +
            '</details>',
        ) +
        buttons(
          primary('backup', '导出工程备份', '', 'archive') +
            action('check', '检查完整性') +
            (!c.ref.folder && window.showDirectoryPicker ? action('move-to-disk', '另存到目录') : '') +
            action('reload-project', c.ref.folder ? '重新读取目录' : '重新读取工程'),
        ) +
        '<details class="pj-more"><summary>外部构建与脚本登记</summary>' +
        hint(
          '目录工程可在本地用 Python 3.10+ 运行。可先保护旧包，再登记构建信息。工作台会自动读取新增版本。',
        ) +
        link('tool-download', '下载 project_versions.py', '', 'download') +
        '<pre class="pj-json">python project_versions.py --project . protect dist/index.html\npython project_versions.py --project . register dist/index.html --title "本轮调整" --parent current</pre></details>' +
        '<hr>' +
        buttons(action('archive', doc.archived ? '恢复工程' : '归档工程') + action('leave', '关闭工程')) +
        hint('归档后从最近列表收起，仍能在工程管理中恢复。不会删除原文件。'),
    ) +
    '</div>'
  );
}
