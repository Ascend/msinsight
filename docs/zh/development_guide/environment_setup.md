# 开发环境搭建

本文说明 MindStudio Insight 开发环境的准备方式，覆盖 Linux、Windows 和 macOS 三个平台。MindStudio Insight 是跨端工具，[开发指南](./develop_guide.md)默认以 Linux 为主线说明快速开发流程；Windows 和 macOS 开发者可参考本文对应平台章节完成环境准备。

> 说明：本文面向源码开发和本地调试，不等同于用户安装指南。用户侧安装请参见[MindStudio Insight 安装指南](../install_guide/mindstudio_insight_install_overview.md)。

## 1. 通用准备

### 1.1 获取代码

建议先 Fork 代码到个人仓库，再 clone 到本地，并配置官方仓库为 upstream。

```bash
git clone https://gitcode.com/<your-user>/msinsight.git
cd msinsight
git remote add upstream https://gitcode.com/Ascend/msinsight.git
git remote -v
```

如只需只读查看源码，也可以直接 clone 官方仓库：

```bash
git clone https://gitcode.com/Ascend/msinsight.git
cd msinsight
```

### 1.2 初始化后端第三方依赖

首次进行后端编译或重新生成 CMake 构建目录前，需下载并预处理第三方依赖。

Linux/macOS：

```bash
cd server/build
python3 download_third_party.py
python3 preprocess_third_party.py
```

Windows：

```powershell
cd server\build
python download_third_party.py
python preprocess_third_party.py
```

> 说明：执行该步骤前请保证网络畅通。若处于代理环境，请提前配置 git、pip、npm/pnpm 等工具的代理或镜像源。

#### Windows sqlite 源包缓存（可选）

Windows 预处理可通过下表配置复用源包。非 Windows 仍使用原 `configure && make sqlite3.c` 流程。

| 环境变量 | 必填 | 用途 / 默认值 |
| --- | --- | --- |
| `MSINSIGHT_SQLITE3_CACHE_DIR` | 否 | 流水线执行账户可读写、跨 Job 持久的目录；未设置或为空时不缓存，不隐式创建机器级目录 |
| `MSINSIGHT_SQLITE3_URL` | 否 | 可选下载源覆盖；未设置或为空时使用 `https://www.sqlite.org/2024/sqlite-autoconf-3460100.tar.gz` |

缓存文件名为 `sqlite-autoconf-3460100.tar.gz`；默认源和覆盖源均校验固定 SHA256：

```text
67d3fe6d268e6eaddcae3727fce58fcc8e9c53869bdd07a0c61e38ddf2965071
```

此值来自官方 HTTPS 文件下载后计算的自锚定值，不是官方签名或官方校验清单。参考大小为 3,265,571 字节，完整性以哈希为准。替代源必须提供相同字节内容。

在 Windows 产品仓库根目录执行（前置：第三方依赖已下载、MinGW 可用、执行账户已获目录权限）：

```powershell
# 示例目录；CI 应选择工作区外的持久目录，并将变量传入实际 Job 进程。
$env:MSINSIGHT_SQLITE3_CACHE_DIR = Join-Path $env:LOCALAPPDATA 'msinsight-cache\sqlite3'
python server\build\preprocess_third_party.py
```

预期退出码为 0。首次缺失缓存时下载、校验并尝试写回；后续**全新工作区**日志应出现 `cache_read_verify status=hit` 和 `download status=skipped`。已有 `sqlite-autoconf-3460100` 源目录会保持原跳过行为（仍检查 MinGW），不能用它证明缓存命中或源目录经过哈希校验。缓存命中使用工作区私有副本，避免校验后其他 Job 替换缓存影响解包。

缓存未配置、缺失、不可读或损坏分别记录 `unconfigured`、`missing`、`unreadable`、`invalid`，随后回退下载。下载异常或错误哈希返回失败，不解包、不发布缓存；日志仅记录异常类型，不输出覆盖 URL 或可能带凭据的异常消息。缓存目录创建、复制、原子替换失败（含 Windows 文件共享冲突）只告警，已验证下载仍可供本次构建使用。源包通过校验后采用缓存目录内唯一临时文件与原子替换发布；正常返回时仅清理本次调用的临时文件，强制终止遗留文件不会作为正式缓存读取。

日志记录 `cache_read_verify`、`download`、`download_verify`、`cache_write`、`extract` 阶段状态和 `elapsed` 秒数。失败时根据对应阶段处理权限、下载源或源包一致性，再重跑；不自动接受新哈希。下载超时/重试策略维持原行为，冷缓存下载仍可能慢。

机器级变量设置后，已运行的 Agent 不一定继承新值。CI 部署必须在实际 Job 内核对变量、账户权限和全新工作区复用；Agent 重启须安排空闲窗口。部署前备份原变量存在性和值，回滚恢复原值（原来未设置则移除），并切回原分支；缓存可保留为未引用文件，删除另行确认。

产品仓库根目录可运行缓存/下载策略的模拟测试；测试本身无需联网、真实下载、编译器或机器配置（Python 3.11+）：

```bash
python -m unittest discover -s test/ut -p 'test_preprocess_third_party.py' -v
```

预期所有测试通过；失败时先定位测试场景再继续部署。模拟 Windows 分支的 macOS/Linux 测试不等于 Windows 实际账户与流水线验收。

#### 2.0 同步分支的构建网络策略

SQLite 预处理采用 26.3.0 策略：优先复用已有源码或经 SHA256 校验的缓存；Windows 缓存不可用时允许联网下载。`preprocess_third_party.py` **不提供严格离线模式**，传入 `--offline` 或未知参数将直接报错退出，不再静默忽略。正常调用不带该参数。

RAG 构建的 `MSINSIGHT_RAG_BUILD_MODE=0`（配置了完整 RAG 输入时的默认值）只是部分阶段的本地依赖复用策略，不是整条构建链禁止联网的开关：

| 阶段 | 模式 0 / 未设置 | 模式 1 |
| --- | --- | --- |
| Windows SQLite 预处理 | 已有源码/有效缓存优先，未命中允许下载 | 相同 |
| Windows/macOS 服务端内置 Python 依赖 | 仍允许安装依赖，可能访问 pip 源 | 相同 |
| 前端、内置 Node 运行时、Cargo、JupyterLab 依赖准备 | 按各阶段现有策略复用预置依赖；不因 SQLite 策略而放宽 | 允许相应依赖准备/安装 |
| RAG 知识包及模型 | 使用指定的本地输入 | 使用指定的本地输入 |

服务端本地依赖分支现命名为低并发构建（`build_server_low_memory`），仅将编译并发数限制为 2，不承诺禁止联网。构建入口帮助及日志会说明服务端的网络例外。非 Windows SQLite 仍使用已有源码的 `configure`/`make` 流程。

本次整合不改变 26.3.0 已有源码目录的跳过规则，不额外认证目录内容完整性；需要无网络运行时须事先准备各阶段所需材料，但不能仅凭模式 0 就认定整条构建已满足离线要求。

### 1.3 安装前端依赖

```bash
npm install -g pnpm
cd modules
pnpm install
```

### 1.4 配置 pre-commit 代码检查工具

pre-commit 是基于 Git 钩子的代码质量管控工具。项目要求本地启用 pre-commit，提交前完成代码校验和格式规范化。

安装 pre-commit：

```bash
python3 -m pip install pre-commit
```

Windows 如 `python3` 不可用，可使用：

```powershell
python -m pip install pre-commit
```

在项目根目录注册 Git 钩子：

```bash
pre-commit install
```

提交前检查已暂存文件：

```bash
git add <修改过的文件>
pre-commit run
```

如需检查全仓文件：

```bash
pre-commit run --all-files
```

检查过程中，格式化类问题（如代码缩进、换行等）会被自动修复，修复后需重新 `git add <修改过的文件>`。未能自动修复的错误请根据提示人工修复。

前端 `modules` 目录下暂存的 `js/jsx/ts/tsx` 文件会在 pre-commit 阶段执行 ESLint 检查。pre-commit 只检查暂存文件，不能替代 CI 中的全量 `cd modules && pnpm lint`。

## 2. Linux 开发环境

Linux 是开发指南默认采用的本地开发环境。

### 2.1 环境依赖

| 软件名 | 版本要求 | 用途 |
| --- | --- | --- |
| git | 无特殊要求 | 代码拉取与提交 |
| Node.js | v18.20.8+ | 前端开发与构建 |
| pnpm | 建议使用与 lockfile 兼容的版本 | 前端包管理 |
| Python | 3.11+ | 工具脚本、pre-commit、第三方依赖预处理 |
| CMake | 3.16~3.20 | 后端项目构建与编译 |
| GCC/G++ 或 Clang | 使用操作系统稳定版本 | 后端编译 |
| Ninja | 无特殊要求 | 后端构建 |

### 2.2 依赖安装示例

Ubuntu / Debian 系统可参考：

```bash
sudo apt update
sudo apt install -y git python3 python3-pip cmake ninja-build build-essential
```

openEuler / CentOS / RHEL 类系统可参考：

```bash
sudo yum install -y git python3 python3-pip cmake ninja-build gcc gcc-c++
```

Node.js 可通过官方安装包、系统包管理器或版本管理工具安装，并确保版本满足 v18.20.8+。

### 2.3 环境验证

```bash
git --version
node --version
pnpm --version
python3 --version
cmake --version
g++ --version
ninja --version
```

### 2.4 VSCode 推荐配置

Linux 环境下可使用 VSCode 作为主要开发入口。建议安装以下扩展：

| 扩展 | 用途 |
| --- | --- |
| C/C++ | 后端 C/C++ 代码补全、跳转与调试 |
| CMake Tools | 后端 CMake 配置、构建与目标管理 |
| ESLint | 前端代码检查 |
| Prettier | 前端代码格式化（按团队规范使用） |
| Python | Python 构建脚本与工具脚本编辑 |

首次打开仓库后，建议确认 VSCode 集成终端使用 Linux 默认 shell，并在终端中完成[初始化后端第三方依赖](#12-初始化后端第三方依赖)和[安装前端依赖](#13-安装前端依赖)。

### 2.5 VSCode 前后端编译、启动与调试配置

项目 `.gitignore` 默认忽略 `.vscode` 目录，因此不建议直接提交工作区级 VSCode 配置。可在本地创建 `.vscode/tasks.json` 和 `.vscode/launch.json`，作为 Linux + VSCode 下前后端编译、启动和调试入口。

#### 2.5.1 tasks.json

`.vscode/tasks.json` 主要用于执行初始化、编译和前后端开发服务启动任务：

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "MSInsight: init backend third-party",
      "type": "shell",
      "command": "python3 download_third_party.py && python3 preprocess_third_party.py",
      "options": {
        "cwd": "${workspaceFolder}/server/build"
      },
      "problemMatcher": []
    },
    {
      "label": "MSInsight: install frontend deps",
      "type": "shell",
      "command": "pnpm install",
      "options": {
        "cwd": "${workspaceFolder}/modules"
      },
      "problemMatcher": []
    },
    {
      "label": "MSInsight: build backend",
      "type": "shell",
      "command": "python3 build.py build",
      "options": {
        "cwd": "${workspaceFolder}/server/build"
      },
      "dependsOn": [
        "MSInsight: init backend third-party"
      ],
      "problemMatcher": "$gcc"
    },
    {
      "label": "MSInsight: build frontend",
      "type": "shell",
      "command": "pnpm build",
      "options": {
        "cwd": "${workspaceFolder}/modules"
      },
      "dependsOn": [
        "MSInsight: install frontend deps"
      ],
      "problemMatcher": []
    },
    {
      "label": "MSInsight: build backend + frontend",
      "dependsOrder": "sequence",
      "dependsOn": [
        "MSInsight: build backend",
        "MSInsight: build frontend"
      ],
      "problemMatcher": []
    },
    {
      "label": "MSInsight: run backend ws 9000",
      "type": "shell",
      "command": "bash -c 'ws_port=9000; ./profiler_server --wsPort=$ws_port --logPath=\"${workspaceFolder}/.vscode/msinsight-log\" --notStrict & server_pid=$!; trap \"kill $server_pid 2>/dev/null\" EXIT; until (echo > /dev/tcp/127.0.0.1/$ws_port) >/dev/null 2>&1; do if ! kill -0 $server_pid 2>/dev/null; then wait $server_pid; exit $?; fi; sleep 1; done; echo \"MSInsight backend ready on $ws_port\"; wait $server_pid'",
      "options": {
        "cwd": "${workspaceFolder}/server/output/linux-${input:linuxArch}/bin"
      },
      "isBackground": true,
      "problemMatcher": {
        "owner": "msinsight-backend",
        "pattern": {
          "regexp": "."
        },
        "background": {
          "activeOnStart": true,
          "beginsPattern": ".*",
          "endsPattern": "MSInsight backend ready on 9000"
        }
      }
    },
    {
      "label": "MSInsight: run frontend framework",
      "type": "shell",
      "command": "pnpm start",
      "options": {
        "cwd": "${workspaceFolder}/modules/framework"
      },
      "isBackground": true,
      "problemMatcher": {
        "owner": "msinsight-frontend",
        "pattern": {
          "regexp": "."
        },
        "background": {
          "activeOnStart": true,
          "beginsPattern": ".*",
          "endsPattern": "(Compiled successfully|webpack compiled successfully|Local:|ready in)"
        }
      }
    },
    {
      "label": "MSInsight: run browser dev",
      "dependsOrder": "parallel",
      "dependsOn": [
        "MSInsight: run backend ws 9000",
        "MSInsight: run frontend framework"
      ],
      "problemMatcher": []
    },
    {
      "label": "MSInsight: cargo run platform dev",
      "type": "shell",
      "command": "cargo run --features dev",
      "options": {
        "cwd": "${workspaceFolder}/platform"
      },
      "dependsOn": [
        "MSInsight: run browser dev"
      ],
      "problemMatcher": []
    },
    {
      "label": "MSInsight: package Linux release",
      "type": "shell",
      "command": "python3 build.py",
      "options": {
        "cwd": "${workspaceFolder}/build"
      },
      "problemMatcher": []
    }
  ],
  "inputs": [
    {
      "id": "linuxArch",
      "type": "pickString",
      "description": "选择 server/output/linux-<arch>/bin 中的架构目录",
      "options": [
        "x86_64",
        "aarch64"
      ],
      "default": "x86_64"
    }
  ]
}
```

常用任务说明：

| 任务 | 作用 |
| --- | --- |
| `MSInsight: build backend` | 初始化后端第三方依赖并编译 `profiler_server` |
| `MSInsight: build frontend` | 安装前端依赖并构建所有前端模块 |
| `MSInsight: build backend + frontend` | 顺序执行后端和前端构建 |
| `MSInsight: run browser dev` | 并行启动后端 WebSocket 服务和前端 `framework` 开发服务，适用于浏览器调试 |
| `MSInsight: cargo run platform dev` | 启动 Rust 底座开发模式窗口，窗口会加载 `http://localhost:5174?port=9000` |
| `MSInsight: package Linux release` | 执行 Linux 本地出包，产物输出到项目根目录 `out` |

执行 `MSInsight: run browser dev` 后，在浏览器访问 `http://localhost:5174` 打开开发环境。若后端端口 `9000` 被占用，可复制任务并修改 `ws_port` 和 `problemMatcher.background.endsPattern` 中的端口号，同时同步修改前端访问地址中的 `port` 参数，或先关闭已启动的 Insight 桌面端应用。执行 `MSInsight: cargo run platform dev` 可启动桌面端开发模式窗口；该模式对应 `platform/src/dev.rs`，默认连接 `5174` 前端端口和 `9000` 后端 WebSocket 端口。

#### 2.5.2 launch.json

`.vscode/launch.json` 用于配置前后端调试命令。后端调试使用 VSCode C/C++ 扩展通过 `gdb` 启动 `profiler_server`，前端调试使用 Chrome 调试协议连接到 `framework` 开发服务。

> 说明：如果只调试前端页面，可使用 `MSInsight: Frontend Debug`。如果需要同时调试前后端，可使用 `MSInsight: Full Stack Debug`，该组合会启动后端 `profiler_server` 调试进程，并启动前端开发服务后打开 Chrome。

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "MSInsight: Backend Debug",
      "type": "cppdbg",
      "request": "launch",
      "program": "${workspaceFolder}/server/output/linux-${input:linuxArch}/bin/profiler_server",
      "args": [
        "--wsPort=9000",
        "--logPath=${workspaceFolder}/.vscode/msinsight-log",
        "--notStrict"
      ],
      "cwd": "${workspaceFolder}/server/output/linux-${input:linuxArch}/bin",
      "stopAtEntry": false,
      "environment": [
        {
          "name": "LD_LIBRARY_PATH",
          "value": "${workspaceFolder}/server/output/linux-${input:linuxArch}/bin:${env:LD_LIBRARY_PATH}"
        }
      ],
      "externalConsole": false,
      "MIMode": "gdb",
      "setupCommands": [
        {
          "description": "Enable pretty-printing for gdb",
          "text": "-enable-pretty-printing",
          "ignoreFailures": true
        }
      ]
    },
    {
      "name": "MSInsight: Frontend Debug",
      "type": "chrome",
      "request": "launch",
      "url": "http://localhost:5174?port=9000",
      "webRoot": "${workspaceFolder}/modules/framework/src",
      "preLaunchTask": "MSInsight: run frontend framework",
      "sourceMaps": true,
      "sourceMapPathOverrides": {
        "webpack://@insight/framework/src/*": "${workspaceFolder}/modules/framework/src/*",
        "webpack://@insight/*/src/*": "${workspaceFolder}/modules/*/src/*",
        "webpack:///src/*": "${workspaceFolder}/modules/framework/src/*"
      }
    }
  ],
  "compounds": [
    {
      "name": "MSInsight: Full Stack Debug",
      "configurations": [
        "MSInsight: Backend Debug",
        "MSInsight: Frontend Debug"
      ],
      "stopAll": true
    }
  ],
  "inputs": [
    {
      "id": "linuxArch",
      "type": "pickString",
      "description": "选择 server/output/linux-<arch>/bin 中的架构目录",
      "options": [
        "x86_64",
        "aarch64"
      ],
      "default": "x86_64"
    }
  ]
}
```

常用调试配置说明：

| 配置 | 作用 |
| --- | --- |
| `MSInsight: Backend Debug` | 使用 `gdb` 启动并调试后端 `profiler_server`，启动参数为 `--wsPort=9000 --logPath=${workspaceFolder}/.vscode/msinsight-log --notStrict` |
| `MSInsight: Frontend Debug` | 启动 `framework` 前端开发服务，并打开 Chrome 调试 `http://localhost:5174?port=9000` |
| `MSInsight: Full Stack Debug` | 同时启动后端调试进程和前端 Chrome 调试会话 |

注意事项：

- 后端 `cppdbg` 配置依赖 VSCode C/C++ 扩展和本机 `gdb`；如使用 `lldb-mi` 或其他调试器，可按本机工具链调整 `MIMode`。
- 首次调试后端前，请先执行 `MSInsight: build backend`，确保 `server/output/linux-<架构>/bin/profiler_server` 已生成。
- 前端入口 URL 中的 `port=9000` 需要与后端 `--wsPort=9000` 保持一致。
- 若 `9000` 端口被占用，请同步修改 `launch.json` 中后端 `--wsPort` 和前端 URL 的 `port` 参数。
- VSCode 后台任务不会自动结束。调试完成后，可在 VSCode Terminal 面板中手动停止对应的 `pnpm start` 终端。

完成环境准备后，可回到[开发指南](./develop_guide.md)继续执行 Linux 快速构建与运行步骤。

## 3. Windows 开发环境

Windows 平台后端编译使用 MinGW 工具链。

### 3.1 基础开发依赖

| 软件名 | 版本要求 | 用途 |
| --- | --- | --- |
| git | 无特殊要求 | 代码拉取与提交 |
| Node.js | v18.20.8+ | 前端开发与构建 |
| pnpm | 建议使用与 lockfile 兼容的版本 | 前端包管理 |
| Python | 3.11+ | 工具脚本、pre-commit、第三方依赖预处理 |
| MinGW | 10.0+（msvcrt 版本）；出包建议 11.0+ | 后端编译 |
| CMake | 3.16~3.20 | 后端项目构建与编译 |

### 3.2 后端工具链配置

后端编译前需保证 MinGW 的 `bin` 目录已加入系统 PATH，且 CMake 能够使用 MinGW 编译器。首次配置完成后，先完成[初始化后端第三方依赖](#12-初始化后端第三方依赖)，再重新生成 CMake 构建目录。

### 3.3 环境验证

```powershell
git --version
node --version
pnpm --version
python --version
cmake --version
g++ --version
```

### 3.4 出包环境入口

如果只进行源码开发和本地调试，完成上述基础依赖即可。如果需要构建 Windows 安装包，还需准备 Rust、Windows 运行时、Ninja、NSIS 和集成 Python 解释器，详见[本地出包环境](#5-本地出包环境)。

## 4. macOS 开发环境

macOS 平台后端编译使用 Clang 工具链。

### 4.1 基础开发依赖

| 软件名 | 版本要求 | 用途 |
| --- | --- | --- |
| git | 无特殊要求 | 代码拉取与提交 |
| Node.js | v18.20.8+ | 前端开发与构建 |
| pnpm | 建议使用与 lockfile 兼容的版本 | 前端包管理 |
| Python | 3.11+ | 工具脚本、pre-commit、第三方依赖预处理 |
| Clang | 15 | 后端编译 |
| CMake | 3.16~3.20 | 后端项目构建与编译 |
| Ninja | 无特殊要求 | 后端构建 |

可通过 Xcode Command Line Tools 安装基础编译工具：

```bash
xcode-select --install
```

Node.js、pnpm、Python、CMake、Ninja 可通过官方安装包或包管理器安装。

### 4.2 环境验证

```bash
git --version
node --version
pnpm --version
python3 --version
cmake --version
clang --version
ninja --version
```

### 4.3 出包环境入口

如果只进行源码开发和本地调试，完成上述基础依赖即可。如果需要构建 macOS 安装包，还需准备 Rust、cargo-bundle、dmgbuild 和集成 Python 解释器，详见[本地出包环境](#5-本地出包环境)。

## 5. 本地出包环境

本地出包会同时构建前端、后端和桌面端底座。Linux 出包复用基础开发依赖；Windows 和 macOS 出包还需要额外准备平台运行时、打包工具和集成 Python 解释器。

### 5.1 Linux 出包

完成 Linux 基础依赖、后端第三方依赖和前端依赖初始化后，可在项目根目录执行：

```bash
cd build
python3 build.py
```

产物位于项目根目录 `out` 目录下。

### 5.2 Windows 出包

#### 5.2.1 环境依赖

| 软件名称 | 版本 | 用途 |
| --- | --- | --- |
| rust | 1.89 | 底座编译构建 |
| Windows 11 SDK | 10.0.22000.0+ | Windows 平台基础开发运行时 |
| MSVC | v143 | Windows 平台基础开发运行时 |
| MinGW | 10.0+（msvcrt 版本）；建议 11.0+ | 后端编译器 |
| Ninja | 无要求 | 后端编译 |
| CMake | 3.16~3.20 | 后端构建 |
| NSIS | 无要求 | 安装包打包软件 |
| nsProcess 插件 | unicode support | 检查是否有重复运行 |
| Node.js | v18.20.8+ | 前端构建 |
| pnpm | 无要求 | 前端构建 |
| Python | 3.11+ | 集群工具打包 |

Python 运行时依赖：

```text
click
networkx
jinja2
PyYAML
tqdm
prettytable
ijson
xlsxwriter>=3.0.6
sqlalchemy
numpy<=1.26.4
pandas<=2.3.2
psutil
```

Python 开发时依赖：

```shell
pyinstaller
```

#### 5.2.2 出包步骤

1. 进入项目根目录下 `server/build` 目录，执行：

   ```powershell
   python download_third_party.py
   python preprocess_third_party.py
   ```

2. MindStudio Insight 会在 Windows 出包产物中集成 Python 解释器。请在构建环境上手动安装 Python 解释器（同时包含 pip），建议 Python 版本 3.12.10，并设置环境变量 `MINDSTUDIO_INSIGHT_PYTHON_INTERPRETER` 为 Python 解释器安装目录。该目录需包含 `python.exe`，例如 `D:\xxx\python`。
3. 进入项目根目录下 `build` 目录，执行：

   ```powershell
   python build.py
   ```

产物位于项目根目录 `out` 目录下。

#### 5.2.3 依赖安装附录

- Windows 运行时安装（Windows 11 SDK 和 MSVC）：下载 Visual Studio Installer，双击打开，选择如下依赖（通常默认即可）：

  ![MSVC_install](./figures/MSVC_install.png)

- MinGW 安装：从 [WinLibs](https://www.winlibs.com/) 下载，版本选择 11.0 以上。下载后解压，将解压后 MinGW 路径下的 `bin` 目录添加到系统 PATH 环境变量：

  ![mingw_path_add](./figures/mingw_path_add.png)

  验证安装：终端执行 `g++ -v`，正常输出版本信息即可。

- nsProcess 插件安装：首先安装 NSIS（需装在 `C:\Program Files (x86)` 下）。从 [NsProcess plugin](https://nsis.sourceforge.io/NsProcess_plugin) 获取压缩包，将 `Include/nsProcess.h` 放到 `C:\Program Files (x86)\NSIS\Include`，将 `Plugin/nsProcess.dll` 和 `Plugin/nsProcessw.dll` 放到 `C:\Program Files (x86)\NSIS\Plugins\x86-unicode`。
- Rust：可通过 [rustup](https://www.rust-lang.org) 安装，验证：`rustc --version` 和 `cargo --version`。
- Ninja：通过 [官网](https://ninja-build.org) 下载二进制文件或包管理器安装，验证：`ninja --version`。
- Node.js：通过 [官网](https://nodejs.org) 安装 LTS 版本（v18.20.8+），验证：`node --version`。
- pnpm：执行 `npm install -g pnpm`，验证：`pnpm --version`。
- Python：通过 [官网](https://www.python.org) 安装 3.11+，勾选“Add Python to PATH”，验证：`python --version`。

### 5.3 macOS 出包

#### 5.3.1 环境依赖

| 软件名称 | 版本 | 用途 |
| --- | --- | --- |
| rust | 1.89 | 底座编译构建 |
| cargo-bundle | 无要求 | 打包 |
| Ninja | 无要求 | 后端编译 |
| Node.js | v18.20.8+ | 前端构建 |
| pnpm | 无要求 | 前端构建 |
| Python | 3.11+ | 集群工具打包 |
| Clang | 15 | 编译 |
| CMake | 3.16~3.20 | 后端构建 |
| dmgbuild | 无要求 | dmg 产物构建 |

Python 运行时依赖：

```text
click
networkx
jinja2
PyYAML
tqdm
prettytable
ijson
xlsxwriter>=3.0.6
sqlalchemy
numpy<=1.26.4
pandas<=2.3.2
psutil
dmgbuild
```

Python 开发时依赖：

```shell
pyinstaller
```

#### 5.3.2 出包步骤

**Step 1. 预处理构建依赖**

```bash
cd server/build
python3 download_third_party.py
python3 preprocess_third_party.py
```

**Step 2. 指定 APP 签名证书（可选）**

> 注意：请您确保已阅读并知悉 [LICENSE](../../LICENSE) 要求。

Insight macOS ARM 版本在构建出包时，会对产物 APP 进行 macOS 开发者证书签名。您可以通过环境变量配置签名证书。如不指定，缺省时使用临时证书签名，可能导致产物无法通过网络分发（本地调试运行不受影响）。

- 证书使用前置：要求为可用于签名的苹果开发者证书，并确保已正确导入钥匙串中（如登录钥匙串 `~/Library/Keychains/login.keychain`）。
- 通过环境变量配置证书，支持证书名或证书 ID。

```bash
export INSIGHT_APP_SIGN="insight_cert"
security unlock-keychain -p {您当前用户的密码} ~/Library/Keychains/login.keychain
```

**Step 3. 设置集成 Python 解释器的环境变量**

MindStudio Insight 会在 macOS 出包产物中集成 Python 解释器：

- 第一步：在构建环境上手动安装可移植的 Python 解释器（同时包含 pip），建议 Python 版本 3.12.10。
- 第二步：设置环境变量 `MINDSTUDIO_INSIGHT_PYTHON_INTERPRETER` 为 Python 解释器安装目录。该目录需包含 `bin/python3`，例如 `/Users/xxx/python`。如 Python 版本不为 3.12，需手动修改 `server/build/build.py` 中的 version 变量值。

“可移植”指将 A 机器上的 Python 文件夹拷贝到 B 机器上仍可直接使用。macOS 上某些 Python 版本依赖 `/Library` 下的动态库，需确保安装的是可移植版本。

**Step 4. 执行出包脚本**

进入项目根目录下 `build` 目录，执行：

```bash
python3 build.py
```

产物位于项目根目录 `out` 目录下。
