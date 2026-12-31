# 浏览器回归

从工程根目录运行以下命令。使用 Python 3.10+ 和本机 Google Chrome。首次安装 Python 依赖后，这些测试都能离线运行。脚本用 Playwright 启动无头 Chrome，直接读取两个发行 HTML。

```powershell
python -m pip install -r tests/browser/requirements.txt
npm run build
npm run test:browser -- --smoke
npm run test:browser -- --out evidence/browser
```

- 快速检查运行 5 组，覆盖两版包体审批、完整版布局导出、精简版交互与跨版本工程恢复。
- 音频回归可单独运行 `python -B -X utf8 tests/browser/verify_audio.py --out evidence/audio`。脚本在内存生成短测试信号，核对 Web Audio 与媒体并发、取消预约、静音、暂停、回看、试听隔离、缩放、重载、切阶段、替换后离线播放和还原后的原件字节。
- 可选的 `verify-audio-escort.py --game <完整包路径> --out evidence/audio/escort` 使用摘要前缀为 `98f3a622e013` 的本机护送医生样本。脚本核对完整 SHA-256，双版分别比较实际起播、记录、失焦续播和导出后的离线信号。完整版另测无人机阶段。仓库和发行 HTML 不含游戏样本。
- 默认套件包含渠道打包、独立构建、桌面桥和项目设置四组离线测试。包含实例捕获的六条画面输出路径，以及正交和透视两种离屏模型的深度点选、相机控制、回溯和继续运行。新增无需接口的 Canvas、Three.js 和原生 WebGL 重演，双版本切换与失败保护，以及时钟和输入回归。包含真实状态恢复、分支续玩、定时器还原、重玩和换包、暂停快捷键、2D 连续点选和多选、纯 HTML 相机、关键帧预览、回溯批注与审批附图，并检查参数、技能指南、画笔、动态 DOM、文件拖入、布局、材质、多选、主题、视口和双版本 3D 预览。更新检查全程使用本地模拟响应，只写入隔离的临时工作台副本。Windows 上请将工程解压到普通可写目录，Chrome 限制在系统临时目录内测试原生文件替换。
- 通过与退回都使用 [积分示例](../../examples/approval-demo.html) 测试，覆盖缺少必填项、未绑定节点、实际加分、批量导出重开、切换基准后保留原件哈希。测试的通过记录仅在浏览器临时目录内读取，不会写到项目根目录。
- [动画三角形](fixtures/triangle.glb) 是测试专用的单网格 GLB，含一条位移动画。验证材质、实体、线框、旋转、动画和窄屏画布。
- 默认串行执行。机器资源充足时可加 `--jobs 2`。不指定 `--out` 时自动清理测试输出。指定时会写入每组日志、截图、测试导出文件和包含 HTML 哈希与各组退出码的 `report.json`。任意一组失败则命令返回非零退出码。

## 界面与布局

直接打开 [交互样式预览](交互样式预览.html)，可以切换六套主题，试调字号、控件与间距、圆角和动效时长。页面读取 `src/ui/` 下的共享 CSS，只在当前页面预览并输出变量差异，不会写回工程或覆盖用户偏好。修改 `src/ui/tokens.css` 后刷新即可核对。

运行 `python -B -X utf8 tests/browser/verify_interface.py --out evidence/interface`，用本机 Chrome 在离线环境检查两版首页、工具栏、专注预览、键盘提示、画笔、主题和各工作区。脚本对 320 至 1920 像素间的关键断点检查横向溢出与按钮重叠，保留截图及尺寸数据。真机触控需要另行验证。

运行 `python -B -X utf8 tests/browser/verify_motion.py` 可核对两版的悬停、工作区切换、弹窗开合、说明展开，以及系统开启减少动态效果后的静态反馈。

## 预览与回放清晰度

运行 `python -B -X utf8 tests/browser/verify_preview_pixels.py`。脚本用 Chrome 启动参数模拟 100%、125%、150%、200% 的系统缩放，对照独立页面、完整版和精简版的实时预览与两种回放。测试图包含单像素 WebGL 纹理和叠加的 Canvas 文字。跳转前先改掉现场的画面，再检查历史图，避免透明覆盖层造成误判。另用 `verify_viewport.py` 检查 1∶1 模式下的滚动点选。

## 原生文件写入的测试环境

涉及文件写入的用例通过临时浏览器配置和真实文件句柄验证工程目录、更新替换、渠道保存、项目设置与导出目录。默认使用本机 Chrome。若无头 Chrome 在隔离配置中一直等待写入授权，可为这些用例单独指定兼容的 Chromium 可执行文件。其余用例仍使用本机 Chrome。脚本在日志中记录实际版本，保留原有文件写入和摘要断言。

本机在 Chrome 159.0.8154.59 无头模式复现授权等待，在 Chromium 151.0.7922.34 验证临时目录读写。以下示例仅在当前进程设置测试浏览器路径，`$chromiumExe` 为本机用于测试的可执行文件。

```powershell
$env:WORKBENCH_FILE_TEST_BROWSER = $chromiumExe
python -B -X utf8 tests/browser/run.py --jobs 2 --out evidence/browser
```

## 跨版本工程恢复

可选参数 `--previous` 指向保留的旧版 `distribution` 目录。旧版需支持工程模式并包含两份 HTML。脚本用旧版建立含四个版本、退回记录和跨版本交付的练习工程，用当前另一版本打开备份，核对原件摘要、实际加分、版本关系、记录与交付。默认回归继续检查当前两版互开。

```powershell
python -B -X utf8 tests/browser/verify_projects.py --previous "$previous/distribution" --out evidence/upgrade
```

## 状态回放和历史对象

房车白天关使用以下命令验证首次维修后回拨的对象兼容性。将 `$rv` 指向本地 Cocos 版本的「房车旅行-白天.html」。完整浏览器套件指定 `--rv` 时也会执行。

```powershell
python -B -X utf8 tests/browser/verify_rv_partial_edits.py --game $rv --out evidence/rv-partial/verified
```

脚本通过实际鼠标操作拾取轮胎、交付、首次合成三次并使用工具。完成维修后查找含已销毁拖尾的历史点，按出现的特效路径选帧，节点数约 704，随采样时刻变化。检查拖尾和背包图标的历史批注、从画面选中车身、拖动中的像素变化、显隐、撤销和导出。最后核对录制原画、返回后的暂停时钟、关键场景节点和玩法字段，并继续行走。

运行 `python -B -X utf8 tests/browser/verify_replay_matrix.py --game $rv --out evidence/replay-matrix` 逐步验证五个操作及反向撤销，检查批注的原值和撤销关联，核对换帧、重访与返回现场的原尺寸像素、暂停时钟和玩法状态。Cocos 另比对场景层级及局部变换摘要。省略 `--game` 可只跑五组 HTML 环境。

单帧编辑回归直接读取当前完整版，使用以下脚本。

```powershell
python -B -X utf8 tests/browser/verify_editable_replay.py --out evidence/editable-replay/verified
python -B -X utf8 tests/browser/verify_instance_camera.py --out evidence/editable-replay/instances
```

第一条覆盖 DOM、Canvas 绘制项、Three.js 和带单模型矩阵的 WebGL 1 / 2。加 `--game $rv` 会测试房车旅行白天 Cocos 关卡。脚本用真实鼠标拖动手柄，分别在拖动中、提交后、取消、隐藏、切换原画、撤销和返回现场时截取视口。像素对比排除工作台选框和手柄，另检查原实例、游戏时间、玩法字段和继续运行。第二条使用正交和透视两组 WebGL 2 实例，检查遮挡后的拾取和带修改回溯。

用对应原包单独复测 v1.9.1 的画面、对象与待审批建议。每项都接受 --html 指向另一份工作台。建议在同一台机器上串行执行并记录 HTML 摘要，计时只代表桌面浏览器的定位和绘制确认。

```powershell
python -B -X utf8 tests/browser/verify_timeline_rv_merge.py --game $rv --out evidence/timeline-1216/rv/final
python -B -X utf8 tests/browser/verify_timeline_sand.py --game $sand --out evidence/timeline-1216/sand/final
python -B -X utf8 tests/browser/verify_timeline_sand.py --game $sand --landscape --out evidence/timeline-1216/sand/landscape
python -B -X utf8 tests/browser/verify_timeline_cake.py --game $cake --out evidence/timeline-1216/cake/final
```

以上变量分别指向房车旅行白天 Cocos 版、沙画接接乐 R7 和合成蛋糕简单 8 标准版 AppLovin 的本地 HTML。

`verify_no_replay_scrub.py` 验证静态 SVG、两端往返拖动、密集输入、悬停预览、8 倍播放与历史批注，监听任何独立重演 iframe 或重演协议。提供 `--game 房车旅行-白天.html` 还会验证 Cocos 开局占位处理和历史角色位置。`verify_trace_only.py` 验证两版在整段仅有轨迹或局部存在空档时的画面、选区和批注一致性。

`verify_history_hierarchy.py` 使用同位置替换的按钮验证历史对象身份、播放中点击暂停、重绘完成前点击、画面与左侧层级互选、Ctrl 与 Shift 多选和 Q 工具。还会验证历史对象属性只读、拖动手柄、记录显隐、撤销、多选变换，导出并检查历史批注，核对返回现场后的选区、搜索、时钟和未提交表单值。Cocos 用例另外检查三维投影手柄、建议预填和历史坐标。

默认状态路径用 `verify_state_2d.py`、`verify_state_renderers.py`、`verify_state_scrub.py` 和 `verify_history_approval.py` 验证。包含多次暂停和分支、2D 与 Three.js 和 WebGL 重绘、时间与像素对照、连续拖动、8 倍速和历史审批。可选 `verify_state_cocos.py --game 本地房车白天.html --out evidence/state-timeline/cocos` 验证实际 Cocos 3.x 场景。对照 PNG 由外部脚本截取。原有 `verify_timeline.py`、`verify_history_objects.py` 和 `verify_cocos_replay.py` 保留图片模式回归。

长测单独运行 `python -B -X utf8 tests/browser/measure_recording_storage.py --seconds 130`。输出在 `evidence/state-timeline/storage.json`。可选 `--images --output evidence/history-objects/storage.json` 对照旧模式。使用临时 Chrome 配置，目录逻辑大小不等于实际磁盘写入量。

## 工程功能

`verify_projects.py` 用内置练习验证原件、换版、草稿、审阅、退回、分支、恢复、交付和完整版与精简版互开。`verify_project_entry.py` 验证空白工程、目录拖入、同名文件、冲突救援与篡改备份。`verify_project_storage.py` 用独立 Chrome 配置和一次性测试目录验证原生文件句柄、并发写入、脚本登记、交付目录与缺件恢复。操作系统选取目录这一步由测试句柄代替。新首页要先操作编辑控件时可点 `[data-pj=empty]`，直接上传到 `#file-input` 仍可用。

## 选测真实场景

两版知识库和目录导出回归已加入完整测试。单独运行 `python -B -X utf8 tests/browser/verify_library.py` 和 `python -B -X utf8 tests/browser/verify_export_folders.py` 可验证选型组合、重载恢复、工作流、隔离目录写入和失效回退。目录测试只在独立临时浏览器配置中接收临时目录句柄。

可在完整回归中额外传入 `--knowledge 库路径` 和可选的 `--embedded 随附版路径`，验证合成希望资源、不同视口与跨版本导入。真实项目分析可用 `--cake-assets 蛋糕关assets目录`、`--rv-html`、`--brick` 和 `--cake`。只在本机保留真实素材截图与输出，工程归档不包含它们。

默认用例只需要本工程文件。可额外提供自己的本地单文件试玩。房车维修关需要包含 RepairTripFlow，沙画场景需要 R7 版。把下面命令中的路径替换为对应文件即可。

```powershell
python tests/browser/run.py --rv "本地维修关.html" --sand "本地沙画R7.html" --out evidence/scenes
python tests/browser/run.py --cake "本地蛋糕订单.html" --out evidence/cake
python tests/browser/run.py --brick "小炮拼积木/房车关.html" --out evidence/instances
python tests/browser/verify_cocos_replay.py --game "本地维修关.html" --edits --out evidence/rv-edits
python tests/browser/run.py --rv-html "房车旅行-白天-纯HTML-v1.1.html" --out evidence/rv-rewind
python tests/browser/verify_html_camera.py --game "房车旅行-白天-纯HTML-v1.1.html" --out evidence/rv-html
python tests/browser/verify_model_preview.py distribution/playable-workbench.html evidence/models --creator "本地维修关.html" "模型名关键字"
```

`--rv` 增加 Cocos 视口选择、编辑器相机、真实场景尺寸、自动重演、状态回放与无重演拖动六组，`--cake` 增加蛋糕订单的 Cocos 盘面与进度恢复，`--sand` 增加沙桶、输送机及沙画区域的预览与导出检查。`--rv-html` 增加纯 HTML 3D 相机及实际状态回溯两组。后者通过鼠标走位、开包、取件和合成，恢复几个历史帧后核对游戏数据、点选、多选、镜头和新分支结果。`--brick` 使用小炮拼积木房车关原件，在暂停和回溯后从模型像素直接选取实例，比较游戏时钟、镜头变化、前后选区和新分支。五个参数可以分别使用。

## 渠道出包回归

完整浏览器回归包含以下四组测试。脚本在离线浏览器中拦截请求，使用测试账号、预设和响应文件。系统目录选择器、原生 WebView2、线上鉴权、打包转换及广告容器验收另测。

- `python -B tests/browser/verify_channel_packing.py --out evidence/channel-qa` 使用临时目录验证预设、批量调参、停止和继续查询、总包解压、跨引擎版本、额外下载 ZIP 后的进度恢复以及限流后停止提交。
- `python -B tests/browser/verify_channel_builds.py` 检查独立 Cocos、Luna 和纯 HTML 输入、预设原件、登录与匿名、仅提交和任务编号下载。
- `python -B tests/browser/verify_channel_settings.py` 检查项目账号隔离、临时设置、旧配置迁移与 Git 忽略规则。
- `python -B tests/browser/verify_channel_desktop.py` 模拟桌面桥，检查协同服务停用时的顶部入口和渠道任务进行中切换版本、关闭窗口的确认。
