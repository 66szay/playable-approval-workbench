# 试玩审批工作台

日常审阅只需要一个 HTML 文件。工作台的源码、模板、第三方库、练习试玩、构建脚本和测试统一在 `playable-approval-workbench` 工程维护。构建时无需打开 Cocos Creator 或下载房车资源。

**统一开发入口**　从 `main` 打开 [试玩审批工作台.code-workspace](试玩审批工作台.code-workspace)。完整版、精简版和 Windows 桌面版共用本工程的 `src/` 与 `distribution/`。渠道和桌面功能分支保留作历史对照。后续修改从这里开始，桌面包内的 `app/` 由构建生成。见[主线整合核对记录](docs/主线整合核对.md)。

**与游戏开发工作流对接**　见[工作台与开发工作流](docs/工作台与开发工作流.md)，按任务查找轻量 HTML、团队 HTML、Cocos 和简化 V2 的开发入口、交接文件、版本核对与同步方式。

## v2.2.0 从 HTML 开始

直接双击[完整版 HTML](distribution/playable-workbench.html) 或[精简版 HTML](distribution/playable-workbench-lite.html)。两版打开时都会检测本机 `127.0.0.1:43127` 的协同服务。只做审阅、调参、换皮和导出时，单个 HTML 就够了，未启动服务也能用。

**自动托管试玩**　打开示例工程，手动领取一次积分后点「托管」，工作台会在原画面继续领取。直接操作即可打断，再点「托管」按当前阶段和进度继续。旁边的箭头可查看步骤、录制操作或生成独立托管预览。托管数据只注入预览副本。详见[自动托管试玩](docs/使用指南.md#自动托管试玩)。

### 在浏览器里使用本机 Codex（推荐）

1. Windows x64 用户将 `试玩工作台-HTML协同版.zip` 完整解压到固定目录。保留两版 HTML、启动脚本和内置 Node.js 的 `app/` 文件夹，无需安装工作台 EXE。
2. 首次双击 `启用一键启动.cmd`，为当前 Windows 用户注册启动入口。脚本只做注册。若旧版服务仍在运行，等任务结束后在原服务窗口按 Ctrl+C 停止它。
3. 在原 HTML 首页或「协同」面板点「一键启动」。服务已运行时点「连接协同」。仅在自己发起连接后允许浏览器打开本机启动器。**页面不会刷新或新开标签页**，当前试玩进度、未保存的调整和批注都留在原处。工作台会自动关联已打开的工程，无需重新选择目录。切换工程时，对话、批注和审批记录随之切换。
4. 可写工程的初始对话和「＋ 新建」默认使用**完全访问**。Codex 可以读写工程外文件、联网和执行命令，无需逐次确认。可在「Agent 设置」新建只读或工程写入会话。对话可并行执行，切换标签会保留各自的权限、输出、草稿和附件。多个对话共用同一工程目录，请避免同时修改同一文件。
5. 「协同 → 对话」会自动引用本页新提交的反馈。发送时带上可用截图，图中框号与下方对象逐一对应。可用「＋ 附件」、拖放或粘贴添加图片、HTML 和视频参考。视频支持时间码抽帧预览，HTML 附件只显示源码。详见[反馈与附件](docs/Codex协同开发.md#从反馈到下一轮)。

**离线参考作品**　点右上角「参考作品」即可读取工程参考目录，批量导入、筛选和预览素材，无需启动协同服务。可见的 HTML 作品会在静音沙箱里自动生成首屏缩略图。目录工程优先使用已有的 `docs/参考/`，无参考目录时将新增文件保存到 `.workbench/references/`。首页和无目录工程默认保存在当前浏览器。旧协同资料可按工程迁入。详见[管理参考作品](docs/Codex协同开发.md#管理参考作品)。

**关闭与刷新服务**　在首页的 Codex 协同卡片或「协同」顶部的服务设置里，可以关闭或刷新服务。按 `Ctrl+Alt+X` 关闭旧服务，按 `Ctrl+Alt+R` 重启并在原页重连。先保存其他对话的草稿和附件，等各工程任务结束后再确认 Windows 提示。找不到原服务窗口或未注册时，可双击新版协同包的 `关闭旧服务.cmd` 或 `刷新服务.cmd`。

**不中断审批**　工程有新包时会自动登记，已有试玩保持原画面，点顶部「打开新版」再切换。空白工程可以自动打开首包。「协同 → 审批与批注」分为未提交、已提交未读和已读历史。草稿只保存在本机，已提交的记录在 Agent 读取前可改。可写对话中直接发送退回意见或批注时，默认要求修改并复验。只需分析时可在输入框说明。

**本地 Git**　仅在本机协同服务已连接并核对当前工程目录后启用。可在「工程设置 → 本地 Git」查看工作区改动、初始化仓库、暂停或启用本工程的联动。协同中新建工程会自动建仓，保存版本时提交工程源码，不推送。未连接或暂停时照常保存工作台版本，不访问 Git。详见[工程级 Git 管理](docs/工程与版本管理.md#git-与预览版本)。

**手动连接**　不想注册或浏览器拦截启动请求时，双击 `启动协同服务.cmd`，复制窗口中的一次性连接码。在原 HTML 的首页或「协同」面板点「首次设置」，粘贴后点「用连接码连接」。连接码两分钟内有效，请勿转发。重复运行脚本可以获取新码。取消注册可双击 `移除一键启动.cmd`。

### 可选的 Windows 桌面版

需要在同一窗口控制服务、选择开发目录和切换版本时，用 `npm run desktop` 构建并完整解压 `试玩工作台-v2.2.0-Windows.zip`，保留同级 `app/` 目录，双击 `试玩工作台.exe`。桌面版需要 Windows x64、.NET Framework 4.8 和 Microsoft Edge WebView2 运行时。它独立管理随窗口启动的服务。

[协同操作、构建与 MCP 接入](docs/Codex协同开发.md) · [配置示例](examples/collaboration-profile.json) · [工程与版本](docs/工程与版本管理.md)

在协同对话中修改游戏时，按[工程开发规范](src/skills/playable-workbench-dev/SKILL.md)核对绑定入口、父版和参数，保留本次源码快照与验收记录。完整版「使用指南」可下载[开发技能](distribution/skills/playable-workbench-dev.zip)和[参数技能](distribution/skills/playable-parameter-shell.zip)。[对话试玩按钮的生成条件](docs/Codex协同开发.md#工作台工程开发规范)也适用于恢复的会话。

### 直接打开工程文件夹

点击右上角工程工具组中的文件夹图标，Windows 资源管理器会打开当前工程根目录。桌面版可直接使用。浏览器里先在原 HTML 连接本机协同服务，之后按钮会跟随当前工程切换。

以下 GitHub 链接指向公开发行页。未发布的开发分支请使用本目录的构建产物。

从 GitHub 下载 [最新版完整版](https://github.com/66szay/playable-approval-workbench/releases/latest/download/playable-workbench.html) 或 [最新版精简版](https://github.com/66szay/playable-approval-workbench/releases/latest/download/playable-workbench-lite.html)。旧版如无法自动检查更新，请先导出审阅记录和试玩修改，再打开新版 HTML。已发布的技能下载包和更新说明见[发行页](https://github.com/66szay/playable-approval-workbench/releases/latest)。

| 入口 | 用途 |
| --- | --- |
| [试玩审批工作台.code-workspace](试玩审批工作台.code-workspace) | 在支持 VS Code 工作区的编辑器中打开工程，使用内置构建、测试和归档任务 |
| [完整版](distribution/playable-workbench.html) | 时间线回放、对象多选、3D 编辑器相机、变换、画笔、历史、性能、材质、游戏参数、换皮、批量处理和审批 |
| [精简版](distribution/playable-workbench-lite.html) | 时间线回放、画笔和文字批注、游戏参数、换皮、批量处理和审批 |
| [审批练习](examples/approval-demo.html) | 含 6 个场景节点和 3 个参数，可离线实测通过和退回 |
| [操作指南](docs/使用指南.md) · [模块与扩展](docs/模块与扩展.md) · [浏览器回归](tests/browser/README.md) | 使用说明、常改文件、运行边界和验证命令 |

## v1.9.1 历史画面与对象审批

悬停时间线看预览，拖到目标帧后可直接点选或搜索历史对象。Cocos 对象换父级、换图、隐藏或销毁后，工作台仍可用缓存画面和当时的相机投影定位。复杂 Canvas 2D 可使用当时的画布与界面合成图。普通历史批注可自动附图，审批窗口可勾选附上当前录制帧。只有从旧时刻继续试玩才需要执行「回溯到此帧」。

## v1.9.0 单项目工作台

首页点 **打开示例工程** 可以直接试用主线、分支、祖先追溯与跨版本交付。已有 HTML 或 Creator 工程从「导入已有项目」静态扫描。暂时只审阅一个包时，直接拖入 HTML 或 ZIP，稍后可点「工程 → 当前试玩转为工程」。

两版支持同一份本机工程目录和 `.playproj.zip` 备份。原件按完整 SHA-256 留存，工作草稿、版本、批注和交付分开管理。导入项目目录默认直接保存在原目录，也可以更改保存目录。新建工程时，桌面版默认保存到「文档 / 试玩工作台工程 / 工程名」，网页版在授权的父目录下新建同名文件夹。各工程独立维护 `index.html`、`build.json`、`inbox/` 和 `.workbench/`。可单独查看[空工程 Logo 预览](distribution/blank-project.html)。外部源码仍由原工程或已有版本库维护。见[工程与版本管理指南](docs/工程与版本管理.md)和[构建登记脚本](scripts/project_versions.py)。

## 一键出渠道包

两版从 **包体与审批 → 一键出渠道包** 打开。可选内置 YC 或合成希望，也可以用单文件预设。支持当前调节后的 HTML、批量 HTML、独立纯 HTML、Cocos Web Mobile ZIP 和 Unity Luna HTML。预览、审批与普通导出仍可离线使用。

渠道打包需要联网。按构建来源选引擎，选匿名或登录提交。点出包将引擎类型、源文件和预设原件发给 `lsupload.iepose.cn`。目录模式在「打包结果」中按版本保存，浏览器模式下载总 ZIP。详见[项目设置、凭据和任务恢复](docs/使用指南.md#一键出渠道包)。

## v1.8.0 知识库与导出目录

两版都有「知识库」和顶部文件夹按钮。可以分别设置 JSON 和试玩包体目录，未设置时各自沿用原下载方式。知识库可导入、校验、预览、分类、多选、建立界面组合或帧序列、导出带依赖的选型库、拆分项目和创建工作流。

从「分析项目」读取目录、项目 ZIP 或单 HTML。开发管线可通过 `scripts/deploy_knowledge.py` 安装工具和项目导航。常规发行 HTML 与工程归档不附带私有项目数据。详见[知识库与项目工作流](docs/知识库与项目工作流.md)。

## v1.7.0 离屏 3D 模型审阅

完整版可以在没有项目接口的 WebGL 2 实例化场景里自动识别独立画布、OffscreenCanvas 和部分位图合成。按 **P** 暂停或回溯成功后，直接在独立视图点击模型。按住 **Ctrl / ⌘** 增减选区，或点 **多选** 后逐个选择。白色实线表示主选，金色虚线表示其他选中对象。

左拖环绕，右拖或 Shift 拖动平移，滚轮缩放。点击视口后，方向键平移，**F** 聚焦主选模型，**0** 重置。点击主视角小窗可返回完整的游戏画面。模型按本帧的绘制批次和实例编号显示，支持关联批注。独立观察不会推进玩法或写入源包。

## 时间线与状态回溯

**声音与资产**　两版时间线都能查看循环音乐、短音效和静音区间。点击游标下方的声音名称查看并发播放，或点「音频」进入可搜索、试听和替换的资产列表。点击次数可依次定位使用位置。记录只保留在本轮，历史回放不额外发声。见[使用指南](docs/使用指南.md)。

两个版本在本地记录游戏状态与操作，按渲染方式缓存可读画面。悬停、拖动和播放只读取缓存。优先展示录制画面，缺图时按可用数据重绘或显示对象示意。缓存有空档时就近定位，选择和批注绑定实际显示的时间点。选「标记点」可定位到上一次暂停，按 P 暂停或继续回放。支持 0.25 至 8 倍速，左右键逐点检查，Shift 加左右键跳到关键点。

完整版暂停和回放都默认开启「选择 Q」。在画面或左侧层级选择对象，按 Ctrl / ⌘ 增减选区，按 Shift 在层级中连选。对象被遮挡时，打开画面下方的 **穿透**，单击重叠处可选中最底层对象。按住 **Alt** 连续单击同一处可逐层轮选。

回放中选中可编辑对象后，拖动 W / E / R 手柄或点层级眼睛可实时预览当前帧的移动、旋转、缩放与显隐。「查看原画」可切换对比。换帧或返回现场会清除预览并保留历史批注。需要提交建议时，换帧前点「参数与变换审批」，再到「包体与审批 → 节点与参数审批」导出 `workbench.proposals.json`。详见[单帧编辑支持范围](docs/历史对象与录制开销.md#单帧编辑支持范围)。

「返回现场」保留原进度。「回溯到此帧」用于从历史点重新试玩，成功后截断后续时间点，仍可选择之前保留的暂停点。状态重绘速度和可恢复程度取决于引擎、玩法接口和资源。见[历史状态、性能与审批](docs/历史对象与录制开销.md)。

## 试一次审批

1. 用桌面 Chrome 打开完整版，拖入 `examples/approval-demo.html`。只拿到工作台 HTML 时，可以在「使用指南」里下载同一份审批练习。
2. 在画面中点击「领取积分」。确认初次增加 2 分。打开「游戏参数」，把每次领取积分改为 7，再点击一次，核对增加了 7 分。完整版还可暂停并从对象层级点选积分领取按钮。
3. 打开「包体与审批 → 节点与参数审批」，核对原件摘要、节点绑定和参数。认真填写布局与点选实测、玩法参数实测、审阅人。通过会下载 `workbench.approval.json`，退回会下载 `workbench.changes.json`。
4. 顶部「导出审阅 JSON」保存问题与批注。审批记录只对应导入原件。要审批已调节的版本，请先导出修改后的 HTML，再将它作为新文件导入。

普通 HTML 和 Cocos 试玩仍可预览与审阅。节点与参数审批需要纯 HTML 试玩内置 `playable-workbench` 场景清单和对应运行时上报。缺少清单时无法开始审批，节点或参数对不上时只能退回。离线模式的记录留在本机。协同模式会同步到本机项目数据库，用户主动发送的消息、工具返回及所选上下文会交给模型。联网渠道任务不附带这些记录。

## 在本地开发

开发需要 Node.js 24 或更高版本和 npm。Windows 便携版构建固定使用 Node.js 24.15.0 x64。首次在工程根目录安装开发依赖，然后构建并运行单元测试。

```powershell
npm ci
npm run check
```

| 命令 | 作用 |
| --- | --- |
| `npm run build` | 在 distribution 生成两版 HTML、三份技能 ZIP 和 release.json |
| `npm run watch` | 在 Windows 监听源码、练习和构建脚本。修改后刷新打开的 HTML |
| `npm test` | 执行 Node 测试，包含对现有发行文件的检查。限制为两个并发进程，减少 Windows 目录通知测试受到的磁盘写入干扰 |
| `npm run test:workbench-dev` | 重建后验证会话指令、试玩卡、技能下载、版本与参数回执、离线调参及导出重开。需 Python、Playwright 和 Chrome |
| `npm run check` | 先重新构建，再运行 Node 测试 |
| `npm run test:browser -- --smoke` | 5 组离线 Chrome 快速回归，含两版工程互开 |
| `npm run test:browser -- --out evidence/browser` | 完整浏览器回归，保存报告、日志和截图 |
| `npm run archive` | 重新构建并运行 Node 测试，输出 artifacts/试玩审批工作台-独立工程.zip |
| `npm start -- --browser` | 手动启动本机服务并打印一次性连接码，供原 HTML 在「首次设置」中使用 |
| `npm run collab` | 兼容原有 HTTP 入口，显式打开本机配对页。`npm start` 只在控制台打印入口地址 |
| `npm run codex` | 启动连接本工程 MCP 的 Codex CLI |
| `npm run test:collab` | 对话、双包导出、批注补传和临时工程构建的端到端测试 |
| `npm run test:references` | 两版 HTML 离线参考库、协同引用、预览及卡片封面回归 |
| `npm run test:launcher` | 两版 HTML 的离线、服务识别、协议唤起、配对与停服回归。追加 `-- --local-codex` 可验证本机账号连接与模型列表，不发送消息 |
| `npm run archive:runtime` | 打包包含锁定服务依赖的开发环境 ZIP |
| `npm run browser:package` | 在 Windows x64 上生成 `artifacts/试玩工作台-HTML协同版.zip`，含两版 HTML、启动脚本、Node.js 与协同服务 |
| `npm run browser:enable` / `npm run browser:remove` | 在 Windows 上为当前用户注册或移除源码目录的一键启动入口，服务由 HTML 按需启动 |
| `npm run desktop` | 创建 Windows x64 桌面便携版，构建机需有 Node 24.15.0 x64、Python 3.12、.NET SDK 与 .NET Framework 4.8 引用程序集 |
| `npm run test:desktop` | 用临时数据目录和已登录的桌面 Codex 验证 WebView2 页面、模型切换、服务恢复与工程草稿保存，不发模型消息 |
| `npm run test:desktop-archive` | 在临时目录解压正式 Windows 包，验证文件摘要、GUI 子系统、EXE 配对与正常关闭 |

`npm run test:collab` 使用本地夹具和独立测试目录，涵盖工程记录绑定、历史画面、断线重传、工具调用及构建。需要专门验证已登录账号的真实模型时，开发者可显式运行 `python -B -X utf8 scripts/desktop.py --qa --live`。此项只发送内置练习的测试请求，会消耗模型额度。随后运行 `python -B -X utf8 tests/collaboration/desktop_example.py` 单独重开两份候选，核对摘要和两次领取后的积分。

浏览器测试另需 Chrome、Python 3.10+ 和 `python -m pip install -r tests/browser/requirements.txt`。浏览器回归可独立运行，归档命令不会自动安装浏览器或运行这些用例。ZIP 包含已构建的离线 HTML，源码构建需要安装锁定的 esbuild。归档排除 node_modules、本地验证记录与个人运行目录。

## 版本与维护

- 请修改 `src/` 下的源码，重新构建会覆盖本工程 `distribution/` 内的同名产物。多个窗口并行维护时以本目录为准。
- [GitHub 仓库](https://github.com/66szay/playable-approval-workbench) 保留了改名前的提交、标签和发行版。首次克隆可用 `git clone https://github.com/66szay/playable-approval-workbench.git`。已有克隆可在仓库内运行 `git remote set-url origin https://github.com/66szay/playable-approval-workbench.git`。
- [发行配置](src/release-config.json) 默认关闭启动时查新。手动检查时，工作台从 `main` 读取版本清单，按对应标签下载 HTML 并核对摘要。请将新版清单与正式发布一起推送，以免旧版读到尚无下载标签的版本。
- 发布前同步更新发行配置和 npm 包版本，运行 `npm run check`，核对两份 HTML、三份技能 ZIP 和 `distribution/release.json`。推送到 `main` 的最后一条提交标题须与清单版本匹配，例如 `publish: v1.7.0`，正文写更新说明。推送包含清单或发布工作流变更时，GitHub Actions 会按此标题触发，重建、测试并比对产物后创建标签和发行版。
- 主程序沿用 [MIT 许可](LICENSE)。fflate、Acorn、Three.js 的许可证和预构建代码位于 [vendor](vendor/)。这三项在工作台内直接使用，不依赖 CDN。
