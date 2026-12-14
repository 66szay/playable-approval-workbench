---
name: playable-parameter-shell
description: 为离线试玩工作台接入纯 HTML 或 Cocos Creator 3.x 的真实玩法参数，处理协议 2 上报、启动覆盖与实时应用。适用于参数壳注入、游戏参数为 0 项、套用参数方案或导出调节后的试玩。
---

# 参数壳注入与使用

可以直接说：“使用 $playable-parameter-shell，把每次领取的补给数量接入工作台。保留当前默认数量，另存一份每次领取 5 个的试玩。”

## 第一次调参

1. 用桌面浏览器打开工作台。完整版文件名为 `playable-workbench.html`，房车工程中的入口为 `dist/试玩审阅台.html`。只需手动调节和导出试玩也可用 `playable-workbench-lite.html`，默认进入「游戏参数」。批量方案及本技能的自动化脚本使用完整版。
2. 点 **导入 HTML / ZIP**，选择随本技能提供的 [补给站示例](assets/supply.html)，然后点 **领取补给**。画面上的数量从 0 变为 2。
3. 打开 **游戏参数 → 补给站**，将 **每次领取** 改为 `5`，按 Tab 提交。回到试玩再领取一次，总数应从 2 变为 7。
4. 点顶部 **导出当前试玩 HTML**。断网后单独打开新文件，从 0 领取一次应得到 5。重新导入新文件，用 **恢复默认** 把单次增量还原为 2。

自己的试玩已有参数时，直接选它并按同样流程调节。需要跨版本套用数值时，在 **游戏参数** 中用 **导出方案 / 导入方案** 交换 JSON。工作台按完整字段路径匹配，并核对方案提供的字段类型。未匹配、只读、隐藏以及标记为二进制的项会跳过。只含不匹配项时面板会提示原因。

## 给自己的游戏接入参数

先定位用户指定效果的实际消费点，例如发放奖励时相加的数值。记录原始默认值、单位、可用范围，以及它在启动时读取还是每次操作时读取。用原包做一次相同操作作为对照。若现有包已经上报所需字段，可直接使用面板；只有未声明的字段才需改造。

### 纯 HTML、DOM 或 Canvas

打开 [补给站示例源码](assets/supply.html) 查看一条可工作的完整接线，然后将对应逻辑合并到游戏自身脚本中。

1. 给业务字段分配稳定路径，如 `supply.perClaim`。描述符声明 `path`、`label`、`group`、`type`、`default`，可用 `options.min/max/step` 限制输入。普通可写参数使用 `target: { injector: 'head-script' }`。`percent` 底层值为 0～1，面板显示为 0～100%。
2. 在游戏构建初始状态前从本窗口的 `window.__PC_PARAMS__?.values` 按完整路径读取覆盖值。缺失时使用游戏原来的默认值，用键是否存在来判断覆盖，让 `0`、`false` 和空字符串能正常生效。让原业务逻辑读取覆盖后的值。
3. 在该字段可用后，调用本窗口的 `window.__PARAMS_BRIDGE__`，传入 `{ version: 2, descriptors: [字段描述符], values: { [完整路径]: 当前值 } }`。独立运行时桥可以缺席。描述符中的默认值始终保留原值；每次上报都提交该画面当前完整的描述符集合。
4. 能够实时修改游戏状态时，提供 `window.playableReviewParams.apply(delta)`，只处理本次传入的键，并复用游戏自身的刷新逻辑。仅在启动时读取的字段可省略此接口；若同一接口存在实时字段和启动字段，包含启动字段的调用可返回 `false`。工作台提交改动后会携带覆盖值重载试玩。

工作台在预览和导出时负责注入参数运行时。已有报告桥、启动配置、游戏循环与 SDK 接口应继续工作。只有构建 HTML 时，先查找真实消费点和现有协议入口。若构建代码无法可靠定位字段，说明缺少哪部分游戏源码。

### Cocos Creator 3.x

1. 查找已有 `pcParam`、`PcParamsManager`、业务组件和对应场景。沿用已挂载的脚本和 UUID；新接入时可将 [PcParamsManager.ts](assets/PcParamsManager.ts) 加入游戏脚本目录，让 Creator 生成该项目自己的 `.meta`。
2. 从该脚本导入 `pcParam`，为实际业务字段添加声明。示例中保留现有的 `@property`、字段名及序列化值。使用目标工程原有的组件和类型。

   ```ts
   // 在业务脚本顶部导入，路径按项目位置调整
   import { pcParam } from './PcParamsManager';

   // 在已有的组件类内，为发放奖励时实际读取的字段添加装饰器
   @pcParam({ label: '每次领取', group: '补给站', type: 'integer', options: { min: 0, max: 20 } })
   @property
   perClaim = 2;
   ```

3. 启动阶段就要消费覆盖值时，把 `PcParamsManager` 挂在目标场景的活动节点上。它以执行顺序 `-10000` 在普通业务组件前同步调用 `window.__PC_RUNTIME__.应用`。核对首次消费、缓存和更早的初始化。没有提前接入的场景也可能被工作台自动发现，发现时间可能晚于业务首次读取。
4. 按工程已有方式重新构建自包含 HTML，从新包的实际报告读取字段完整路径和场景默认值。路径含节点层级、同名序号、组件和字段名。场景首次扫描后才实例化的预制体，可从场景中已声明的配置组件读取参数，再在实例化时传入。

## 让 agent 用脚本读取和套用方案

对于打开后即可看到参数的自包含试玩，[workbench_params.py](scripts/workbench_params.py) 通过本地工作台执行导入和导出。需要 Python、Python 包 `playwright` 和桌面 Chrome。已安装 Playwright Chromium 的环境可传 `--channel chromium`。以下命令从本技能目录运行，把工作台路径替换为实际文件。

```powershell
python scripts/workbench_params.py "D:/路径/playable-workbench.html" assets/supply.html base.json
# 将 base.json 另存为 reward5.json，把 values 中的 supply.perClaim 改为 5
python scripts/workbench_params.py "D:/路径/playable-workbench.html" assets/supply.html reward5.html --apply reward5.json
```

脚本另存到新的文件名。若要先进入关卡才能上报参数，可用 Playwright 操作 `#game-frame` 中的真实玩法，进入目标画面后在宿主页面点 **重新读取**。在新导出的 HTML 中重复触发原消费动作，记录修改前后可见结果。面板能显示新值只验证了接线的其中一步。

## 常见卡点

| 现象 | 检查方法 |
| --- | --- |
| 游戏参数显示 0 项 | 先进入目标关卡，点 **重新读取**。HTML 检查脚本是否在试玩自己的窗口上报协议 2；Cocos 检查新构建、活动场景及业务字段上的 `@pcParam`。普通 Inspector 字段需要显式声明。 |
| 数值改了，玩法如旧 | 查消费点是否仍读硬编码常量或启动缓存，以及后续初始化是否又赋回旧值。只在开局读取的字段应从新一局验证。 |
| 已有字段只能查看 | 检查 `readonly` 和 `target.injector`。本工作台对 `json-file`、`asset-file` 目标以只读方式处理；换图片或音频使用 **换皮资产** 中的对应素材卡片。 |
| 新版本导入方案有跳过项 | 对照两版报告的完整路径与字段类型，特别检查 Cocos 场景、组件及其顺序是否变化。从新版本导出方案，确认对应关系后迁移旧值。 |
