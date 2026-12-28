# 游戏阶段验收合集

在工作台仓库根目录运行 `python -B -X utf8 scripts/stage-gallery/refresh.py --if-changed`。脚本只使用项目已构建的预览。使用带 Playwright 的 Python 和本机 Chrome，网页校验离线执行。

默认读取相邻目录里的 `YC-破门换枪` 与 `休闲试玩开发管线/projects/hope-rv-trip-cocos`。工作台优先使用 `artifacts/试玩工作台-HTML协同版-阶段预览版` 中的固定发行文件，缺失时读取 `distribution`。可以用环境变量 `D2_PROJECT`、`RV_PROJECT`、`STAGE_WORKBENCH_HOME` 分别指定工程根目录和两版工作台所在目录。

## 构建联动

《破门换枪》工程内 `local/escort-previews.json` 的 `workbench` 字段指向本仓库的绝对路径。工程成功导出街区预览后，会携带当前游戏 SHA-256 调用此命令。没有该本机配置时，游戏自身仍能产出阶段包、登记工程版本。

1. 核对游戏的完整 HTML、每个快捷入口和 ZIP 内各文件字节，避免混入上一版入口。
2. 按游戏与工作台指纹检查已保存的实测结果与截图。对发生变化的组合，在两版工作台中核验阶段状态、重玩、导出独立 HTML 和返回完整作品。
3. 合集未变化则复用。其他情况先在临时目录生成合集，离线检查七个阶段、两个完整作品和两个工作台链接，验证通过后替换 `artifacts/游戏阶段验收-20261221` 与同名 ZIP。上一版压缩包按 SHA-256 存入 `evidence/stage-previews/archive`。

使用 `--expect-d2` 指定期望的游戏 SHA-256 或前缀，`--force` 可以忽略实测缓存。用 `python -B -X utf8 scripts/stage-gallery/check_kit.py` 复验已生成的合集。结果保存在 `evidence/stage-previews/kit.json`。

如果增加游戏阶段，需同时更新 `inputs.py` 中的预期入口、`verify.py` 的玩法状态断言和 `check_kit.py` 的入口数量校验。
