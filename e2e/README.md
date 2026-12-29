# MindStudio Insight GUI Test

本目录使用 Playwright 运行 GUI 自动化测试。首次运行时，先准备构建产物和测试数据，再按平台选择命令。以下命令均在 `e2e/` 目录执行。

## 环境准备

先构建后端和前端插件，将插件部署到 `modules/framework/public/plugins/`。测试启动时，Playwright 会启动 `profiler_server` 和前端开发服务。

安装锁定版本的依赖和 Chromium：

```sh
npm ci
npx playwright install chromium
```

只运行无头测试时，第二条命令可改为 `npx playwright install chromium --only-shell`。使用 UI 模式或录制用例时需要完整的 Chromium。

## 准备测试数据

1. 从[测试数据仓](https://gitcode.com/zhangruoyu2/msinsight-quick-start-demo/tree/main/GUI-test-data)获取 `GUI-test-data`。使用 Git 克隆时，在数据仓中执行 `git lfs pull` 下载实际文件。
2. 在各压缩包所在目录解压 `level2.rar`、`level2_text.rar`、`MultiProfLevel2MemoryUB_db.rar` 和 `verl.rar`，保留目录结构。
3. 后端会在数据目录写入解析缓存。多个工作区同时运行时，请为每个工作区准备独立的数据副本。

在运行测试的终端中设置环境变量即可覆盖[默认配置](src/utils/constants.ts)。

| 环境变量 | 用途 | 默认值 |
| --- | --- | --- |
| `MSINSIGHT_GUI_DATA_DIR` | 指向 `GUI-test-data` 目录本身 | `C:\msinsight-quick-start-demo\GUI-test-data` |
| `MSINSIGHT_GUI_EXTRA_DIR` | 需要额外数据时，指向 `系统调优` 和 `mindspore` 的父目录 | `D:\GUI_TEST_DATA 路徑测试` |
| `MSINSIGHT_GUI_PORT` | 全量测试的后端端口，可选范围为 9000–9100 | `9000` |

## 运行测试

关闭已连接到测试后端的 Insight 页面，确认前端端口 `5174` 和选定的后端端口空闲。默认使用一个 worker、无头 Chromium 和 1920 × 1080 视口，失败后不自动重试。

### Windows（PowerShell）

使用默认数据路径时可以省略第一行。`npm run test` 只运行 `full-test`，预冒烟用例有独立入口。

```powershell
$env:MSINSIGHT_GUI_DATA_DIR = 'D:\data\GUI-test-data'
npm run test -- --update-snapshots=none
```

运行预冒烟用例：`npm run test:smoke`。预冒烟使用默认后端端口 `9000`。

### macOS（Shell）

使用 Darwin Release 构建产物，并将数据目录设为绝对路径。先用 `--list` 检查用例列表，再逐文件隔离运行全量回归：

```sh
export MSINSIGHT_GUI_DATA_DIR="$HOME/data/GUI-test-data"
npm run test:full:mac -- --list
npm run test:full:mac:isolated
```

如果 `9000` 已占用，可在运行前执行 `export MSINSIGHT_GUI_PORT=9028`，选择一个空闲端口。

隔离模式为每个测试文件重新启动服务，避免上一个文件的服务状态影响后续用例。某个文件失败后仍会继续执行；只要有文件失败或后端异常退出，整轮就返回非零状态。

### 复现单个文件或用例

每组命令的第一行运行整个 Timeline 文件，第二行只运行一条用例。

Windows：

```powershell
npx playwright test src/tests/full-test/timeline.spec.ts --update-snapshots=none
npx playwright test src/tests/full-test/timeline.spec.ts -g test_unitsExpandAndCollapse_when_click --update-snapshots=none
```

macOS 使用普通入口传递 Playwright 参数，隔离脚本始终遍历全部文件：

```sh
npm run test:full:mac -- timeline.spec.ts
npm run test:full:mac -- timeline.spec.ts -g test_unitsExpandAndCollapse_when_click
```

### 查看测试报告

- 使用默认 HTML 报告时，执行 `npx playwright show-report`。
- macOS 隔离模式在终端打印 `Results:` 目录。按文件名查看 JSON 报告和失败截图；如有后端异常退出，查看对应的 `.exits` 日志。

## 维护截图基线

Windows 对比 `*-win32.png`，macOS 对比 `*-darwin.png`。正式回归使用 `--update-snapshots=none`，macOS 专用配置已默认关闭更新。

新增截图时，在目标平台以无头模式运行指定文件。以下命令仅生成缺失的基线。

Windows：

```powershell
npx playwright test src/tests/full-test/framework.spec.ts --update-snapshots=missing
```

macOS：

```sh
npm run test:full:mac -- framework.spec.ts --update-snapshots=missing
```

首次写入缺失截图时，用例会报错。检查候选图中的数据、选中状态和渲染结果。已有截图出现差异时，先对照预期图、实际图和差异图，排查数据、时区及异步加载的影响。

确认界面变更符合预期后，可用 `-g` 限定用例并将更新选项改为 `--update-snapshots=changed`。审核图片后关闭更新，重新运行用例确认结果。

## 编写测试用例

在前端服务已启动时录制操作：

```sh
npx playwright codegen http://localhost:5174 --viewport-size=1920,1080
```

- **定位元素**：优先用 `getByRole()`、`getByLabel()` 或 `getByText()`。缺少稳定标识时，可添加 `data-testid` 并使用 `getByTestId()`。避免依赖 Emotion 生成的类名。
- **等待数据**：等待请求完成并断言目标内容已显示。仅在调试时使用 `page.waitForTimeout()`。
- **控制截图范围**：只截取功能影响的区域。悬浮效果与断言无关时，先将鼠标移出截图区域。
- **隔离用例**：尽量让用例独立运行。只有后续用例依赖前序结果时，才在对应的 `describe` 内使用 `test.describe.configure({ mode: 'serial' })`。
- **检查代码**：执行 `npm run lint`，并检查 ESLint 自动修复的改动。

```ts
await page.mouse.move(0, 0);
await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('unit-offset.png');
```

## 常见问题

### 如何显示浏览器窗口？

在普通测试命令的 Playwright 参数中追加 `--headed`，或使用 `--ui` 打开调试界面。有头模式可能改变页面布局，请在无头模式下更新基线。

### 为什么 macOS 列出用例时就报 Python 路径错误？

[macOS 配置](playwright.full-mac.config.ts)加载时会检查 `server/output/darwin/bin/python/bin/python3` 是否可执行，并在仓库根目录创建指向构建产物的 `Resources/python` 符号链接。请检查 Release 构建是否完整，以及已有链接是否指向当前工作区的 Python 目录。
