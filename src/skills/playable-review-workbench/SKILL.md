---
name: playable-review-workbench
description: 使用离线「试玩工作台」（试玩审阅台）导入 HTML 或 ZIP，定位对象、记录批注、调节材质或内嵌素材，并导出审阅记录或修改后的试玩。适用于教人操作或由 Agent 代为审阅。
---

# 试玩工作台使用

可以直接说：「用 `$playable-review-workbench` 打开这份试玩，检查竖屏首屏是否遮住开始按钮，把结果导出为审阅 JSON。」

## 选择版本

如需预览、标注、调参或替换图片音频，打开 `distribution/playable-workbench-lite.html`。精简版右侧「游戏参数」与「换皮资产」可直接切换，左侧显示实时预览。第一次可点「打开示例试玩」。修改后点「导出试玩 HTML」保存。对象审阅、历史记录面板、性能采样、材质和批量方案使用完整版。

精简版在画布下方点「画笔批注」自动暂停。可用自由画笔、圆形、方形或只写文字。点「记录画笔和批注」可连续记录，点「完成」返回编辑区。导入其他文件或关闭页面前点顶部「导出审阅 JSON」，未记录的文字和笔迹也会收录。脚本使用 `#brush-button`、`#note-text`、`#brush-save`（有笔迹）或 `#add-note`（仅文字），通过 `#export-button` 导出。可读主画布会附带截图，精简版不持久化历史记录。

## 第一次审阅

1. 用桌面浏览器打开工作台。独立发行包的入口是 `distribution/playable-workbench.html`，房车项目的入口是 `dist/试玩审阅台.html`。首次取用可从[工作台发行页](https://github.com/66szay/playable-review-workbench/releases/latest)下载 `playable-workbench.html`。
2. 在工作台顶部点 **导入 HTML / ZIP**，选择要审阅的试玩。手头没有试玩时，可在 **使用指南** 下载补给练习。ZIP 含多个 HTML 时选择对应入口。工作台只读取选中的 HTML 条目，引用同包其他文件的试玩需先打成自包含 HTML。
3. 在视口右上角选屏幕比例，运行到要反馈的画面，点 **暂停**。可从 **对象层级** 按名称或路径选择；支持编辑器相机的 Cocos 3D 场景可直接在暂停视口点选。要从游戏原视角选择 UI，可在运行时点 **点选对象**。对普通 Canvas 自绘内容可用 **画笔 → 记录画笔** 圈出位置。接入 `window.playableReviewScene` 的游戏还可点选其暴露的对象。
4. 在 **添加批注** 写清触发步骤、实际表现和期望效果，按需勾选 **关联所选对象**，点 **记录批注**。在 **审阅记录** 选回本次会话，点顶部 **导出审阅 JSON**，打开文件核对试玩名和刚记下的批注。只需贴文字时可点 **复制 AI 摘要**。

## 视口、外观与标注

- 从「自定义尺寸」输入游戏视口宽高并按 Enter，或拖动画布四边和四角。记录实际宽高，缩小预览时按画面显示范围定位鼠标。右上角的「配色」仅切换工作台外观。
- 画笔的「圆形」和「方形」以按下处为起点，向右下拖到对角。按住 Shift 或勾选「等比」可画正圆和正方形。Ctrl+Z 或 ⌘Z 在画笔内撤销一笔，退出后可撤销对象变换、显隐或镜头调整。
- HTML 层级会自动收录加载过程中创建的元素。对「沙画接接乐 R7」，可按行列定位 18 个候选沙桶，也可点选沙画区域和输送机。预览中的变换保存在审阅记录里。其他自绘游戏若只选到画布，检查游戏是否提供 `window.playableReviewScene`，不要把移动透明按钮当作移动绘制对象。

## 按目的选择工具和交付物

| 目的 | 操作 | 保存与复验 |
| --- | --- | --- |
| 向开发者说明位置、大小或镜头调整 | 暂停后用 W/E/R 移动、旋转、缩放，或在 **局部变换** 输入数值并 **应用变换**。支持的 Cocos 3D 场景可用 **编辑器相机** 从侧面看，主视角小窗用于对照。 | 导出审阅 JSON，按对象路径和变更值回到源工程落实。变换、显隐、镜头是审阅预览操作。 |
| 调整速度、数量、文案等已暴露字段 | 进入 **游戏参数**。进到相关关卡后点 **重新读取**，按名称或完整路径查找。启动时读参的试玩会在提交修改后重开预览。 | **导出方案** 保存可复用的参数 JSON。要让用户直接试玩，点顶部 **导出当前试玩 HTML**。需要给新字段接线或排查 0 项，使用 `$playable-parameter-shell`。 |
| 修改材质 | 在 **材质调节台** 检查 **编辑范围** 和材质的使用对象。需要仅改一个 Cocos 对象时，选该对象的材质槽。 | 材质面板 **导出 JSON** 保存可重新导入的设置。要交付试玩则 **导出当前试玩 HTML**。 |
| 替换图片或音频 | 在 **换皮资产** 找到卡片，使用 **替换**，保持原编码，图片保持原像素尺寸。确认后点 **应用**。批量替换用同面板的 **导出 / 导入** 交换资源 ZIP，保留清单和文件路径。 | **导出当前试玩 HTML**。将下载文件在新标签页中独立打开，复走触发素材或参数的步骤，核对实际效果。 |

让试玩先运行到相应画面，再刷新层级或材质。可见节点和材质取决于运行时提供的接口。性能数值来自本次浏览器会话，缺少的指标显示为 `—`。房车游戏内的背包合成工作台属于玩法。用户明确要求使用正式 HTML Shell 网页时，走对应的 HTML Shell 技能。

## Agent 用脚本操作

用 Playwright 打开工作台文件的 `file:` URI，在主页面通过 `#file-input` 的 `set_input_files` 导入输入文件。多入口 ZIP 从 `#zip-entry` 选中路径后确认。等待目标画面出现，试玩交互用 `page.frame_locator('#game-frame')`，暂停、批注和导出使用主页面控件。

例如，在 Python Playwright 中记录已观察到的结果并保存到新的输出路径。下例的 `observation` 是本次实测的批注，`output_path` 是输出 JSON 路径。

```python
import json
from pathlib import Path

page.locator('#note-text').fill(observation)
page.locator('#add-note').click()
with page.expect_download() as download:
    page.locator('#export-button').click()
download.value.save_as(output_path)
report = json.loads(Path(output_path).read_text(encoding='utf-8-sig'))
session = next(s for s in report['sessions'] if s['id'] == report['activeSessionId'])
assert any(r.get('text') == observation for r in session['records'])
```

交付修改后的试玩时，监听顶部 `#export-game` 的下载，在新的浏览器页面重开下载文件，检查用户要改的对象、素材或数值。交付反馈时注明导入的试玩、所用视口、复现动作和导出文件路径，方便用户接着检查。
