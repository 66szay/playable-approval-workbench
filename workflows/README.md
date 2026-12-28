# 在试玩审批工作台新建 Cocos 3.8.8 工程

[下载完整版工作台](https://raw.githubusercontent.com/66szay/playable-approval-workbench/main/workflows/workbench/playable-workbench.html) · [下载精简版工作台](https://raw.githubusercontent.com/66szay/playable-approval-workbench/main/workflows/workbench/playable-workbench-lite.html)

## 开始开发

1. 在 Windows x64 上保存并用 Chrome 或 Edge 打开其中一份工作台。新建工程，开发入口选 Cocos Creator，指定工程名称和父目录。
2. 在当前工程用已连接的工作台开发 Agent 发送需求。也可以用本地编程 Agent 打开刚生成的工程目录并提交开发需求。工程会自动带上 AGENTS.md 和 CocosLocal.ps1。浏览器没有进程启动权限，下载和安装由有写入授权的开发会话触发。只读会话不会安装。
3. 首次需联网数分钟。Agent 会检测 Python、Playwright、Node.js、npm 和 WebGL 2 浏览器，按需在当前用户缓存目录安装缺失组件，再下载并校验引擎源码、外部依赖、TypeScript 和类型声明。无需配置路径、安装 Creator 或部署远程构建机。
4. 完成开发后，回到工作台打开同一工程。根目录 index.html 供预览与审批。正式 Web Mobile 构建在 build/web-mobile/ 和 build/web-mobile.zip。

若只使用独立 HTML 页面，需有一个已登录、可对该目录执行本地脚本的 Agent。工作流不安装或代为登录 Agent。首次下载需要访问 GitHub、npm、Python、PyPI 及 Chrome for Testing 对应的官方源。默认缓存为 %LOCALAPPDATA%/PlayableWorkbench/cocos-v1。Windows 的企业脚本限制、磁盘权限和网络策略仍然生效。

## 交接和离线工作

工程以 assets、settings、package.json、tsconfig.json、buildConfig_web-mobile.json 为准。可以选择用 Creator 3.8.8 打开保存。保留关联 .meta、场景和 Prefab。重新开发时只修改本轮需要的源文件。保留原目录里的版本库，不将业务源码写进 index.html。

首次准备与后续构建共用同一入口。下列命令供自动化测试和排障。正常使用时交给 Agent 执行。

~~~powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\CocosLocal.ps1 -Action prepare
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\CocosLocal.ps1 -Action status
# 按 status 的 current.versionId 替换父版本
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\CocosLocal.ps1 -Action build -Parent '当前版本ID' -Title '完成游戏交互'
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\CocosLocal.ps1 -Action verify -Offline
~~~

构建自动补齐缺少的资源元数据并检查两种屏幕方向。已有缓存可使用 -Offline，缺失时会报错。再次运行 prepare 不会重新创建已有场景。发现工作台当前入口和版本不符时先核查原因。工程目录中自定义的下载地址和命令不会作为协同准备程序运行。

支持标准 TS 组件、静态色块 GLB、节点、关联 Prefab、基础体、相机、单 Pass 材质和着色器、粒子子集及自定义 WebGL 2 HDR、Bloom 渲染。Web Mobile 使用本地适配的 Cocos Engine Web 构建，第三方组件、骨骼与贴图管线、复杂多 Pass 需单独验证。

## 维护

下发的可核验工作流包含 [公开源码](./cocos-local) 和 [压缩包](./cocos-local.zip)。启动程序使用 companion/cocos-contract.js 中固定提交与 SHA-256。发布新版本时先提交公开工作流与 ZIP，再更新版本锁、测试和下载版。请只分发本目录内的 workbench 文件。用仓库根的 `npm ci` 后执行 `node workflows/build-workbench.mjs --smoke` 可在临时副本中重建和检查两个独立 HTML 文件。
