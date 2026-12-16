# 试玩审批工作台

日常审阅只需要一个 HTML 文件。工作台的源码、模板、第三方库、练习试玩、构建脚本和测试统一在 `playable-approval-workbench` 工程维护。构建时无需打开 Cocos Creator 或下载房车资源。

## v2.0.0 Codex 协同开发

双击 [启动Codex协同工作台.cmd](启动Codex协同工作台.cmd) 可进入积分练习。将自己的工程文件夹拖到启动器上即可绑定项目。服务使用 Node.js 24 或更新版本，验证候选需要 Chrome 或 Edge。智能对话还需要已登录的本机 Codex CLI。带运行依赖的工程 ZIP 可解压后直接启动，源码检出请先执行 `npm ci`。

- [协同使用、工程构建与 MCP 接入](docs/Codex协同开发.md) · [构建配置示例](examples/collaboration-profile.json)
- 完整版、精简版均有「Codex」面板，包含多轮对话、审批与批注、候选导出。默认只读，首次使用工程写入要核对绑定入口。审批、Codex 授权、导出确认相互独立。
- 在对应工作台启动后，双击 [连接终端Codex.cmd](连接终端Codex.cmd) 或把同一工程目录拖给它，即可在终端连接相同的工作台工具。连接配置仅对当前进程生效。
- 单独打开 HTML 仍可离线工作。工作台不会自行连接本地端口，模型不会自动收到整份试玩或知识库。

以下 GitHub 链接指向公开发行页。未发布的开发分支请使用本目录的构建产物。

从 GitHub 下载 [最新版完整版](https://github.com/66szay/playable-approval-workbench/releases/latest/download/playable-workbench.html) 或 [最新版精简版](https://github.com/66szay/playable-approval-workbench/releases/latest/download/playable-workbench-lite.html)。旧版如无法自动检查更新，请先导出审阅记录和试玩修改，再打开新版 HTML。两项技能的下载包和更新说明见[发行页](https://github.com/66szay/playable-approval-workbench/releases/latest)。

| 入口 | 用途 |
| --- | --- |
| [试玩审批工作台.code-workspace](试玩审批工作台.code-workspace) | 在支持 VS Code 工作区的编辑器中打开工程，使用内置构建、测试和归档任务 |
| [完整版](distribution/playable-workbench.html) | 时间线回放、对象多选、3D 编辑器相机、变换、画笔、历史、性能、材质、游戏参数、换皮、批量处理和审批 |
| [精简版](distribution/playable-workbench-lite.html) | 时间线回放、画笔和文字批注、游戏参数、换皮、批量处理和审批 |
| [审批练习](examples/approval-demo.html) | 含 6 个场景节点和 3 个参数，可离线实测通过和退回 |
| [操作指南](docs/使用指南.md) · [模块与扩展](docs/模块与扩展.md) · [浏览器回归](tests/browser/README.md) | 使用说明、常改文件、运行边界和验证命令 |

## v1.8.0 知识库与导出目录

两版都有「知识库」和顶部文件夹按钮。可以分别设置 JSON 和试玩包体目录，未设置时各自沿用原下载方式。知识库可导入、校验、预览、分类、多选、建立界面组合或帧序列、导出带依赖的选型库、拆分项目和创建工作流。

从「分析项目」读取目录、项目 ZIP 或单 HTML。开发管线可通过 `scripts/deploy_knowledge.py` 安装工具和项目导航。常规发行 HTML 与工程归档不附带私有项目数据。详见[知识库与项目工作流](docs/知识库与项目工作流.md)。

## v1.7.0 离屏 3D 模型审阅

完整版可以在没有项目接口的 WebGL 2 实例化场景里自动识别独立画布、OffscreenCanvas 和部分位图合成。按 **P** 暂停或回溯成功后，直接在独立视图点击模型。按住 **Ctrl / ⌘** 增减选区，或点 **多选** 后逐个选择。白色实线表示主选，金色虚线表示其他选中对象。

左拖环绕，右拖或 Shift 拖动平移，滚轮缩放。点击视口后，方向键平移，**F** 聚焦主选模型，**0** 重置。点击主视角小窗可返回完整的游戏画面。模型按本帧的绘制批次和实例编号显示，支持关联批注。独立观察不会推进玩法或写入源包。

## 时间线与状态回溯

两个版本默认记录游戏状态与操作，不连续采集 JPEG。拖动、悬停和播放只用本地状态，跳过开局加载占位。2D 缩略图按需重绘，3D 缩略图显示对象示意。缓存有空档时就近定位，选择和批注绑定实际显示的时间点。选「标记点」可定位到上一次暂停，按 P 暂停或继续回放。支持 0.25 至 8 倍速，左右键逐点检查，Shift 加左右键跳到关键点。

完整版暂停和回放都默认开启「选择 Q」。在画面或左侧层级选择对象，按 Ctrl / ⌘ 增减选区，按 Shift 在层级中连选。回看时左侧显示当时的对象。拖动 W / E / R 手柄、提交数值或点显隐会写入该时间点的历史批注，现场保持不变。需要提交建议时，点「参数与变换审批」，再到「包体与审批 → 节点与参数审批」导出 `workbench.proposals.json`。建议保留待确认状态。

「返回现场」保留原进度。「回溯到此帧」用于从历史点重新试玩，成功后截断后续时间点，仍可选择之前保留的暂停点。状态重绘速度和可恢复程度取决于引擎、玩法接口和资源。见[历史状态、性能与审批](docs/历史对象与录制开销.md)。

## 试一次审批

1. 用桌面 Chrome 打开完整版，拖入 `examples/approval-demo.html`。只拿到工作台 HTML 时，可以在「使用指南」里下载同一份审批练习。
2. 在画面中点击「领取积分」。确认初次增加 2 分。打开「游戏参数」，把每次领取积分改为 7，再点击一次，核对增加了 7 分。完整版还可暂停并从对象层级点选积分领取按钮。
3. 打开「包体与审批 → 节点与参数审批」，核对原件摘要、节点绑定和参数。认真填写布局与点选实测、玩法参数实测、审阅人。通过会下载 `workbench.approval.json`，退回会下载 `workbench.changes.json`。
4. 顶部「导出审阅 JSON」保存问题与批注。审批记录只对应导入原件。要审批已调节的版本，请先导出修改后的 HTML，再将它作为新文件导入。

普通 HTML 和 Cocos 试玩仍可预览与审阅。节点与参数审批需要纯 HTML 试玩内置 `playable-workbench` 场景清单和对应运行时上报。缺少清单时无法开始审批，节点或参数对不上时只能退回。离线模式的记录留在本机。协同模式会同步到本机项目数据库，用户主动发送的消息、工具返回及所选上下文会交给模型。

## 在本地开发

建议使用 Node.js 24 和 npm。首次在解压后的工程根目录安装开发依赖，然后构建并运行单元测试。

```powershell
npm ci
npm run check
```

| 命令 | 作用 |
| --- | --- |
| `npm run build` | 在 distribution 生成两版 HTML、两份技能 ZIP 和 release.json |
| `npm run watch` | 在 Windows 监听源码、练习和构建脚本。修改后刷新打开的 HTML |
| `npm test` | 执行 Node 测试，包含对现有发行文件的检查 |
| `npm run check` | 先重新构建，再运行 Node 测试 |
| `npm run test:browser -- --smoke` | 4 组离线 Chrome 快速回归 |
| `npm run test:browser -- --out evidence/browser` | 完整浏览器回归，保存报告、日志和截图 |
| `npm run archive` | 重新构建并运行 Node 测试，输出 artifacts/试玩审批工作台-独立工程.zip |
| `npm run collab` | 打开配对的协同模式，`npm start` 只在控制台打印入口 |
| `npm run codex` | 启动连接本工程 MCP 的 Codex CLI |
| `npm run test:collab` | 对话、双包导出、批注补传和临时工程构建的端到端测试 |
| `npm run archive:runtime` | 打包包含锁定运行依赖的 v2.0 工程 ZIP |

浏览器测试另需 Chrome、Python 3.10+ 和 `python -m pip install -r tests/browser/requirements.txt`。浏览器回归可独立运行，归档命令不会自动安装浏览器或运行这些用例。ZIP 包含已构建的离线 HTML，源码构建需要安装锁定的 esbuild。归档排除 node_modules、本地验证记录与个人运行目录。

## 版本与维护

- 请修改 `src/` 下的源码，重新构建会覆盖本工程 `distribution/` 内的同名产物。多个窗口并行维护时以本目录为准。
- [GitHub 仓库](https://github.com/66szay/playable-approval-workbench) 保留了改名前的提交、标签和发行版。首次克隆可用 `git clone https://github.com/66szay/playable-approval-workbench.git`。已有克隆可在仓库内运行 `git remote set-url origin https://github.com/66szay/playable-approval-workbench.git`。
- [发行配置](src/release-config.json) 默认关闭启动时查新。手动检查时，工作台从 `main` 读取版本清单，按对应标签下载 HTML 并核对摘要。请将新版清单与正式发布一起推送，以免旧版读到尚无下载标签的版本。
- 发布前同步更新发行配置和 npm 包版本，运行 `npm run check`，核对两份 HTML、两份技能 ZIP 和 `distribution/release.json`。推送到 `main` 的最后一条提交标题须与清单版本匹配，例如 `publish: v1.7.0`，正文写更新说明。推送包含清单或发布工作流变更时，GitHub Actions 会按此标题触发，重建、测试并比对产物后创建标签和发行版。
- 主程序沿用 [MIT 许可](LICENSE)。fflate、Acorn、Three.js 的许可证和预构建代码位于 [vendor](vendor/)。这三项在工作台内直接使用，不依赖 CDN。
