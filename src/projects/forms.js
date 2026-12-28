import { number, suggestBranch, versionOf, ancestors, bytesText, short, locate } from './model.js';
import { buildOrder, stem } from './import.js';
import {
  action,
  primary,
  link,
  esc,
  select,
  option,
  area,
  field,
  engineField,
  checkbox,
  row,
  small,
  badge,
  hint,
  empty,
  icon,
  recentRow,
} from './ui.js';

const cancel = () => link('back', '取消');
const grid = (a, b) => '<div class="pj-grid">' + a + b + '</div>';
function storage(sourceFolder) {
  return (
    '<div class="pj-field"><span>保存位置</span><div class="pj-storage">' +
    '<span id="pj-folder-name"></span>' +
    (window.showDirectoryPicker || document.body.hasAttribute('data-native')
      ? action('pick', sourceFolder ? '更改目录' : '选择父目录', '', '', 'folder') +
        link('unpick', sourceFolder ? '恢复原目录' : '取消目录')
      : '') +
    '</div><p id="pj-store-help" class="pj-help"></p></div>'
  );
}
const optional = (body, title = '更多信息') =>
  '<details class="pj-more"><summary>' +
  esc(title) +
  '</summary><div class="pj-fields">' +
  body +
  '</div></details>';
export const fileChooser = () =>
  '<div class="pj-inline">' +
  primary('folder', '选择项目目录', '', 'folder') +
  action('files', '选择 HTML / ZIP') +
  '</div>';
function projectFields(name, engine, source, brief, sourceFolder) {
  return (
    grid(field('name', '工程名称', name, '例如，房车旅行'), engineField(engine)) +
    storage(sourceFolder) +
    optional(
      area('brief', '需求和说明', brief, '目标、范围、待处理事项') +
        field('source', '关联源码或原项目', source, '工程目录、Git 提交或构建清单', 2000),
      '需求与源码关联',
    )
  );
}
const form = (title, body, foot, mode = 'narrow') => ({
  title,
  body: '<div class="pj-fields">' + body + '</div>',
  foot,
  mode,
});
export function picker(c) {
  const doc = c.ref?.doc;
  const rows = c.recent;
  switch (c.page) {
    case 'conflict':
      return form(
        '暂存遇到冲突',
        hint(
          '原目录或浏览器中已保存的工程不会被覆盖。可以先下载包含本窗口修改的工程副本，再重新读取已保存版本。',
        ) +
          '<div class="pj-box">' +
          row('工程', doc.name) +
          row('当前包', c.unsaved.name) +
          '</div>' +
          action('rescue-html', '单独导出当前试玩', '', '', 'download'),
        link('dismiss', '返回编辑') + action('reload-latest', '重新读取') + primary('rescue', '备份当前副本'),
      );
    case 'center':
    case 'recent': {
      const showTemp = !doc && !!c.host.current();
      const choices = [
        ...(showTemp ? [primary('convert', '当前试玩转为工程')] : []),
        action('new', '新建空白工程', '', '', 'plus'),
        action('open', '打开工程', '', '', 'folder'),
        action('import', '导入已有项目'),
      ];
      return form(
        '工程管理',
        '<div class="pj-inline">' +
          choices.join('') +
          '</div><h3>最近工程</h3>' +
          (rows.length
            ? '<div class="pj-list">' +
              rows
                .map(
                  (r) =>
                    '<div class="pj-recent-row">' +
                    recentRow(r) +
                    (r.folder ? link('forget', '移除快捷方式', r.key) : '') +
                    '</div>',
                )
                .join('') +
              '</div>'
            : empty(
                '还没有最近工程',
                '创建工程后，可从这里恢复版本、草稿和交付记录。',
                link('example', '试用示例工程'),
              )),
        (doc ? link('leave', '关闭当前工程') : link('home', '返回工程首页')) + action('dismiss', '完成'),
        'wide-form',
      );
    }
    case 'new':
    case 'convert': {
      const convert = c.page === 'convert';
      return form(
        convert ? '当前试玩转为工程' : '新建空白工程',
        (convert
          ? '<div class="pj-box">' +
            row('原件', c.temp.name) +
            row('当前修改', c.temp.changed ? '另外保存为草稿' : '与原件一致') +
            hint('原件作为初始版本。已有批注将随工程保留。') +
            '</div>'
          : hint('创建后会打开内置演示页，可直接记录开发需求。')) +
          projectFields(
            convert ? stem(c.temp.name) : '',
            convert ? c.temp.engine : 'auto',
            convert ? c.temp.path : '',
            '',
          ) +
          (convert ? '' : '<div id="pj-cocos-help" hidden>' +
            hint('Cocos 3.8.8 · 在 Windows x64 上，首次向开发 Agent 发送需求时自动下载并校验工作流、引擎和缺少的工具。无需安装 Creator，首次需联网数分钟。') + '</div>') +
          (convert && c.temp.total > 1
            ? checkbox('include', '同时纳入当前批量列表的 ' + c.temp.total + ' 份包体', true)
            : ''),
        cancel() + primary('create', convert ? '转为工程' : '创建工程'),
      );
    }
    case 'open':
      return form(
        '打开工作台工程',
        '<div class="pj-open-buttons">' +
          (window.showDirectoryPicker || document.body.hasAttribute('data-native')
            ? action('disk', '打开工程目录', '', '', 'folder')
            : '') +
          action('portable', '选择 .playproj.zip', '', '', 'archive') +
          '</div>' +
          hint('选择含 .workbench 的工程根目录，或将工程备份还原到本机。') +
          '<div class="pj-muted">只有旧工程文件或单个试玩？ ' +
          link('import', '导入已有项目') +
          '</div>',
        cancel(),
      );
    case 'import':
    case 'add':
      return form(
        c.page === 'import' ? '导入已有项目' : '导入外部版本',
        '<div class="pj-drop" data-drop="files">' +
          icon('folder') +
          '<h3>选择一个项目，或拖入试玩包</h3>' +
          hint('只读检查 HTML、Cocos 工程、历史清单和 ZIP。可在下一步选择要保存的内容。') +
          fileChooser() +
          '</div>' +
          hint(
            c.page === 'import'
              ? '选择项目目录后，默认将版本库保存在该目录。扫描时不会写入文件或运行项目脚本。'
              : '保留原目录与原件。外部源码仅作关联，项目脚本不会在扫描时执行。',
          ),
        cancel(),
      );
    case 'scan':
      return scanPage(c);
    case 'copy':
      return form(
        '恢复工程备份',
        '<div class="pj-box">' +
          row('工程名称', c.restored.doc.name) +
          row('版本 / 交付单', c.restored.doc.versions.length + ' / ' + c.restored.doc.deliveries.length) +
          row('已校验', c.restored.blobs.size + ' 份文件') +
          '</div>' +
          (c.restored.copy ? hint('本机已有相同工程，恢复时将创建独立副本并保留原工程。') : '') +
          storage(),
        cancel() + primary('unpack', '恢复工程'),
      );
    case 'diff':
      return form('参数与布局对比', c.diff, action('back', '返回对比'), 'wide-form');
    case 'describe': {
      const v = versionOf(doc, c.selected);
      return form(
        '整理版本信息',
        field('version-title', '版本名称', v.title) +
          area('note', '修改说明', v.note) +
          grid(
            field('author', '制作者', v.author, '姓名或团队', 100),
            field('source', '来源依据', v.source, '提交或构建记录', 2000),
          ) +
          hint('更新名称和说明会记入开发记录，版本编号与原件保持不变。'),
        cancel() + primary('update-description', '保存信息'),
      );
    }
    case 'save':
    case 'fork':
    case 'relation':
    case 'restore': {
      const actual = locate(doc, c.page === 'save' ? c.bound : doc.current).version;
      const selected = versionOf(doc, c.selected);
      const base = c.page === 'save' ? actual : selected;
      const bar =
        '<div class="pj-box">' +
        row('基于版本', number(base) + ' · ' + base.title) +
        row('当前分支', base.branch) +
        '</div>';
      if (c.page === 'relation') {
        const options =
          option('unknown', '来源未明', base.origin === 'unknown') +
          option('root', '起始版本', base.origin === 'root') +
          doc.versions
            .filter((v) => v.id !== base.id && !ancestors(doc, v).some((a) => a.id === base.id))
            .map((v) => option(v.id, number(v) + ' · ' + v.title, base.parentId === v.id))
            .join('');
        return form(
          '修订父版本',
          bar +
            select('parent', '直接父版本', options) +
            area('reason', '修订依据', '', '例如，核对开发日志和上一版构建清单', 500) +
            hint('只更正追溯关系，不改动任何包体。修改前后会记入开发记录。'),
          cancel() + primary('reparent', '保存修订'),
        );
      }
      if (c.page === 'restore')
        return form(
          '恢复为新版本',
          bar +
            row('接续版本', number(actual) + ' · ' + actual.title) +
            area('reason', '恢复说明', '', '选填') +
            hint('将选中版本的全部原件作为当前分支的新版本，保留中间历史和原有草稿。'),
          cancel() + primary('recover', '创建恢复版本'),
        );
      const fork = c.page === 'fork';
      let branch = suggestBranch(doc, base);
      if (fork && branch === base.branch) {
        let i = 1;
        while (doc.versions.some((v) => v.branch === '试验 ' + i)) i++;
        branch = '试验 ' + i;
      }
      const current = fork ? '' : c.temp.name;
      return form(
        fork ? '从这里新建分支' : '保存为新版本',
        bar +
          (c.ref.git?.repository ? '<div id="pj-git-save-hint">' + hint('将把工程源码改动提交到本地 Git 分支「' +
            c.ref.git.branch + '」。工作台分支不会切换 Git 分支。') + '</div>' : '') +
          grid(
            field(
              'version-title',
              '版本名称',
              fork ? ('分支起点 · ' + base.title).slice(0, 120) : '',
              '例如，v36 引导调整',
            ),
            field('branch', '分支', branch, '主线', 64),
          ) +
          area('note', '修改说明', '', fork ? '这个方案要验证什么？' : '这轮做了哪些调整？') +
          (fork
            ? hint('分支从此版本的全部原件开始，原分支的版本和草稿会保留。')
            : '<div class="pj-box">' +
              row('保存包体', current) +
              row('工作副本', c.temp.changed ? '包含已应用的修改' : '内容未变 · 复用原件并记录此次迭代') +
              (c.temp.total > 1
                ? checkbox('include', '纳入当前批量列表的 ' + c.temp.total + ' 份包体', true)
                : '') +
              '</div>') +
          optional(
            grid(
              field('author', '制作者', c.author || '', '姓名或团队', 100),
              field('source', '源码关联', base.source, '提交或构建依据', 2000),
            ) +
              (fork
                ? ''
                : field('spec', '当前包规格', locate(doc, c.bound).item.spec, '关卡、渠道、语言等', 200)),
          ),
        cancel() + primary('commit-version', fork ? '创建分支' : '保存并打开'),
      );
    }
    case 'log':
      return form(
        '新增开发记录',
        area('note', '本次进展或复验结果', '', '无需出包也可记录。') +
          (doc.versions.length
            ? select(
                'log-ref',
                '关联版本',
                option('', '工程整体') +
                  doc.versions
                    .map((v) => option(v.id, number(v) + ' · ' + v.title, v.id === c.selected))
                    .join(''),
              )
            : ''),
        cancel() + primary('record-log', '保存记录'),
      );
    case 'new-delivery':
      return form(
        '创建交付清单',
        field('version-title', '交付名称', '', '例如，标准版与新体验版') +
          area('note', '交付对象与说明', '', '选填，仅保存在工程中') +
          '<div class="pj-box">' +
          [...c.cart]
            .map((id) => {
              const { version, item } = locate(doc, id);
              return row(number(version), item.name + ' · ' + short(item.sha256));
            })
            .join('') +
          '</div>' +
          hint('保存后固定到这些原件。导出 ZIP 将包含试玩和清单，重名文件会自动区分。'),
        cancel() + primary('freeze', '保存交付单'),
      );
    case 'verify':
      return form(
        '工程完整性检查',
        c.report.length
          ? '<div class="pj-list">' +
              c.report
                .map(
                  (r) =>
                    '<div class="pj-row"><div class="pj-grow"><b>' +
                    esc(r.label) +
                    '</b>' +
                    hint(r.message) +
                    '</div>' +
                    link('repair', '重连原件', r.sha) +
                    '</div>',
                )
                .join('') +
              '</div>'
          : empty('原件校验通过', c.verified + ' 份文件均与工程清单中的大小和 SHA-256 匹配。', '', 'archive'),
        action('back', '返回设置'),
      );
    case 'record-detail':
      return form(
        c.reading.record.name,
        c.reading.body,
        link('back', '返回') +
          (c.reading.record.preview ? action('review-preview', '取回预览副本', c.reading.record.id) : '') +
          primary('download-record', '导出 JSON', c.reading.record.id, 'download'),
        'wide-form',
      );
    case 'attach': {
      const options = doc.versions.flatMap((v) =>
        v.packages.map((f) =>
          option(f.id, number(v) + ' · ' + f.name + ' · ' + short(f.sha256), c.attachment.id === f.id),
        ),
      );
      return form(
        '关联审阅与验收',
        row('附件', c.attachment.name) +
          select('package', '对应包体', options.join('')) +
          hint(
            c.attachment.subject
              ? '将核对附件指纹与包体原件。不匹配的记录无法关联。'
              : '此附件没有原件指纹，请人工核对。仅作为参考资料保存。',
          ),
        cancel() + primary('confirm-attach', '关联附件'),
      );
    }
    default:
      return null;
  }
}
function scanPage(c) {
  const a = c.scan;
  const existing = c.adding;
  const count = a.files.length;
  const hasGroups = a.files.some((f) => f.group);
  const mode = existing || count === 1 ? 'one' : hasGroups ? 'group' : 'separate';
  const focus = a.files
    .filter((f) => c.chosen.has(f.sha256))
    .sort((a, b) => buildOrder(b, a))[0];
  const groups =
    option('one', '同一版本的多个包体', mode === 'one') +
    (hasGroups ? option('group', '按路径中的版本号归组', mode === 'group') : '') +
    option('separate', '每份内容独立成版', mode === 'separate');
  const doc = c.ref?.doc;
  const active = existing && doc.current ? locate(doc, doc.current).version : null;
  return form(
    existing ? '添加到「' + doc.name + '」' : '导入已有项目',
    '<div class="pj-steps"><span aria-current="step">1　选择包体</span><i></i><span>2　确认版本归属</span></div>' +
      '<section class="pj-fields" id="pj-choices">' +
      '<div class="pj-between"><h3>' +
      count +
      ' 份候选 · ' +
      a.aliases +
      ' 个重复位置</h3><div class="pj-inline">' +
      link('choose-normal', '只选试玩') +
      link('choose-all', '全选') +
      link('choose-none', '清空') +
      '</div></div>' +
      (count
        ? '<label class="pj-search">' +
          icon('search') +
          '<input id="pj-query" type="search" placeholder="按版本名、路径、指纹筛选" aria-label="筛选包体"></label>'
        : '') +
      (count
        ? '<div class="pj-scan"><div class="pj-scan-head"><span>纳入</span><span>文件与来源</span><span>工作包</span></div>' +
          a.files
            .map(
              (f, i) =>
                '<div class="pj-scan-row" data-match="' +
                esc([f.name, ...f.paths, f.sha256, f.group, f.kind].join(' ')) +
                '"><input aria-label="纳入 ' +
                esc(f.name) +
                '" type="checkbox" data-pick="' +
                i +
                '" ' +
                (c.chosen.has(f.sha256) ? 'checked' : '') +
                '>' +
                '<div class="pj-grow"><b>' +
                esc(f.name) +
                '</b> ' +
                (f.kind !== '可试玩' ? badge(f.kind, 'warn') : '') +
                  (f.stageCount ? ' ' + badge(f.stageCount + ' 个阶段') : '') +
                (f.group ? ' ' + badge(f.group) : '') +
                (f.paths.length > 1
                  ? '<details><summary>' +
                    esc(f.paths.length) +
                    ' 个位置</summary>' +
                    f.paths.map(hint).join('') +
                    '</details>'
                  : hint(f.paths[0])) +
                small(short(f.sha256) + ' · ' + bytesText(f.size)) +
                '</div>' +
                '<input type="radio" name="pj-focus" aria-label="工作包 ' +
                esc(f.name) +
                '" value="' +
                i +
                '" ' +
                (focus === f ? 'checked' : '') +
                '></div>',
            )
            .join('') +
          '<p class="pj-no-results" hidden>未找到匹配的包体</p></div>'
        : hint(
            existing
              ? '未发现可纳入的自包含试玩，请重新选择目录。'
              : '未发现自包含试玩，可先建立空白工程并保留源码关联。',
          )) +
      (count
        ? hint('勾选要保留的包体。右侧单选工作包，作为进入工程的起点。筛选时批量选择只影响当前结果。')
        : '') +
      (a.notes.length
        ? optional(a.notes.map(hint).join(''), '查看排除项与扫描提示 · ' + a.notes.length)
        : '') +
      '</section><section class="pj-fields" id="pj-ownership" hidden><div id="pj-summary" class="pj-box"></div>' +
      (!existing ? projectFields(a.name, a.engine, a.source, a.brief || '', a.sourceFolder) : '') +
      (count
        ? grid(
            select('mode', '版本归属', groups),
            field(
              'version-title',
              '版本名称',
              count === 1 ? stem(a.files[0].name).slice(0, 120) : existing ? '' : '初始版本',
              '例如，v36 交付候选',
            ),
          ) +
          (existing
            ? grid(
                select(
                  'parent',
                  '基于版本',
                  option('', '来源未明') +
                    doc.versions.map((v) => option(v.id, number(v) + ' · ' + v.title, v === active)).join(''),
                ),
                field('branch', '分支', suggestBranch(doc, active), '主线', 64),
              ) + area('note', '修改说明', '', '记录本次修改或构建来源')
            : '') +
          hint('按版本号归组只整理包体，不推断父子关系。需要时可在版本管理中补充来源。')
        : '') +
      '</section>',
    '<span class="pj-muted" id="pj-pick-count">已选 ' +
      c.chosen.size +
      ' 份</span>' +
      cancel() +
      action('scan-prev', '上一步', '', '', '', 'hidden') +
      primary('scan-next', '下一步') +
      primary('confirm-scan', existing ? '登记版本' : '导入工程', '', '', 'hidden'),
    'wide-form',
  );
}
