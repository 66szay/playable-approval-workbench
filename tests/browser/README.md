# 浏览器回归

从工程根目录运行以下命令。使用 Python 3.10+ 和本机 Google Chrome。首次安装 Python 依赖后，这些测试都能离线运行。脚本用 Playwright 启动无头 Chrome，直接读取两个发行 HTML。

```powershell
python -m pip install -r tests/browser/requirements.txt
npm run build
npm run test:browser -- --smoke
npm run test:browser -- --out evidence/browser
```

- 快速检查运行 4 组，覆盖两版包体审批、完整版布局导出和精简版交互。
- 默认运行 30 组。包含实例捕获的六条画面输出路径，以及正交和透视两种离屏模型的深度点选、相机控制、回溯和继续运行。新增无需接口的 Canvas、Three.js 和原生 WebGL 重演，双版本切换与失败保护，以及时钟和输入回归。包含真实状态恢复、分支续玩、定时器还原、重玩和换包、暂停快捷键、2D 连续点选和多选、纯 HTML 相机、关键帧预览、回溯批注与审批附图，并检查参数、技能指南、画笔、动态 DOM、文件拖入、布局、材质、多选、主题、视口和双版本 3D 预览。更新检查全程使用本地模拟响应，只写入隔离的临时工作台副本。Windows 上请将工程解压到普通可写目录，Chrome 限制在系统临时目录内测试原生文件替换。
- 通过与退回都使用 [积分示例](../../examples/approval-demo.html) 测试，覆盖缺少必填项、未绑定节点、实际加分、批量导出重开、切换基准后保留原件哈希。测试的通过记录仅在浏览器临时目录内读取，不会写到项目根目录。
- [动画三角形](fixtures/triangle.glb) 是测试专用的单网格 GLB，含一条位移动画。验证材质、实体、线框、旋转、动画和窄屏画布。
- 默认串行执行。机器资源充足时可加 `--jobs 2`。不指定 `--out` 时自动清理测试输出。指定时会写入每组日志、截图、测试导出文件和包含 HTML 哈希与各组退出码的 `report.json`。任意一组失败则命令返回非零退出码。

## 选测真实场景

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

`--rv` 增加 Cocos 视口选择、编辑器相机和真实场景尺寸和自动重演四组，`--cake` 增加蛋糕订单的 Cocos 盘面与进度恢复，`--sand` 增加沙桶、输送机及沙画区域的预览与导出检查。`--rv-html` 增加纯 HTML 3D 相机及实际状态回溯两组。后者通过鼠标走位、开包、取件和合成，恢复几个历史帧后核对游戏数据、点选、多选、镜头和新分支结果。`--brick` 使用小炮拼积木房车关原件，在暂停和回溯后从模型像素直接选取实例，比较游戏时钟、镜头变化、前后选区和新分支。五个参数可以分别使用。
