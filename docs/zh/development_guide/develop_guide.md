# **开发指南**

## 1. 代码仓目录说明

### 1.1 顶层目录结构

```text
├── build                              # 构建脚本
├── docs                               # 项目文档
├── e2e                                # 端到端测试用例
├── modules                            # 前端模块目录
│   ├── build                          # 前端构建脚本
│   ├── cluster                        # 概览、通信模块
│   ├── compute                        # 算子调优模块
│   ├── framework                      # 前端主框架模块（基础功能）
│   ├── leaks                          # 内存泄漏检查模块
│   ├── lib                            # 公共库目录
│   ├── memory                         # 内存模块
│   ├── memory-on-chip                 # 片上内存模块
│   ├── operator                       # 算子模块
│   ├── reinforcement-learning         # 强化学习模块
│   ├── statistic                      # 服务化调优模块
│   ├── timeline                       # 时间线模块
│   └── triton                         # Triton 模块
├── platform                           # 底座目录（Rust/Tauri）
├── plugins                            # 插件目录
├── scripts                            # 脚本目录
└── server                             # 后端服务模块
    ├── build                          # 构建脚本
    ├── cmake                          # CMake 配置脚本
    ├── src                            # 后端源码
    │   ├── channel                    # 网络通讯
    │   ├── defs                       # 全局定义
    │   ├── entry/server/bin           # 程序入口
    │   ├── protocol                   # 消息定义
    │   ├── modules                    # 业务模块
    │   │   ├── base                   # 模块共用基类
    │   │   ├── global                 # 全局消息
    │   │   ├── timeline               # timeline 消息处理
    │   │   │   ├── core               # 核心处理逻辑
    │   │   │   ├── handler            # 消息处理
    │   │   │   └── protocol           # 消息格式转换
    │   │   └── ...                    # 其他业务模块
    │   ├── server                     # server 服务
    │   ├── test                       # 后端开发者测试
    │   └── utils                      # 工具类
    └── third_party                    # 第三方依赖
```

### 1.2 前端模块说明

| 文件夹名称 | 对应模块 |
| --- | --- |
| cluster | 概览（summary）、通信（communication） |
| compute | 算子调优 |
| framework | 基础功能（微前端基座） |
| leaks | 内存泄漏检查 |
| memory | 内存 |
| operator | 算子 |
| reinforcement-learning | 强化学习 |
| statistic | 服务化调优 |
| timeline | 时间线 |

### 1.3 开发者文档地图

建议按以下顺序阅读开发者文档：

| 场景 | 推荐阅读 |
| --- | --- |
| 首次参与开发 | 本文 `2. Linux 环境快速搭建与运行`、`4. 测试指南` |
| 新增前端/后端模块 | 本文 `3.1 新增模块开发` |
| 新增前端 Agent Command | [Frontend Agent Command 实践指南](./frontend_agent_command_implementation.md)、[Frontend Agent Command 架构](./design/FrontendAgentCommandArchitecture.md) |
| 发布或更新第三方 Agent 接入指南 | [发布检查与验收场景](./agent_installation_checks.md) |
| 在 Agent 回复中展示可确认的页面操作 | [Agent 回复 Action 设计](./design/AgentReplyAction.md)、[Frontend Agent Command 架构](./design/FrontendAgentCommandArchitecture.md) |
| 新增 Native 分析助手或安装包 Skill | [为 Native Agent 添加分析助手](./native_primary_agent_implementation.md)、[Native Primary Agent 与 Skill 架构设计](./design/NativePrimaryAgentAndSkill.md)、[安装包 Skill 的 Runtime 原生发现集成](./design/PackagedSkillIntegration.md) |
| 为业务表格接入 Agent 能力 | [表格 Command 接入指南](./agent_table_command_implementation.md)、[AgentTable Command 设计](./design/AgentTableCommand.md)、[Frontend Agent Command 架构](./design/FrontendAgentCommandArchitecture.md) |
| 新增或维护 Timeline 泳道 | 本文 `3.2 DB 场景新增泳道`、[TrackRender](./design/TrackRender.md)、[Timeline](./design/Timeline.md) |
| 维护概览和通信模块 | [Summary](./design/Summary.md)、[Communication](./design/Communication.md) |
| 维护内存模块 | [Memory](./design/Memory.md)、[Device 内存分析](./design/support_device_memory_analysis.md)、[Snapshot 分析](./design/support_snapshot_analysis.md) |
| 维护算子和算子调优模块 | [Operator](./design/Operator.md)、[Compute](./design/Compute.md) |

阅读设计文档时，请优先确认文档中的代码路径、接口命令和数据结构是否仍与源码一致。若修改接口、数据字段或页面交互，应同步更新对应设计文档。

## 2. Linux 环境快速搭建与运行

MindStudio Insight 是跨平台工具，本文默认以 **Linux 开发环境** 为主线说明本地开发、调试和提交流程。Windows、macOS、CLion 工具链配置以及各平台出包环境准备请参见[开发环境搭建](./environment_setup.md)。

macOS 包内资源定位、内置 Python 构建门禁与快照解析失败状态约定，见[macOS 资源布局与解析运行时校验](./macos_runtime_layout.md)。

### 2.1 准备基础依赖

Linux 本地开发建议准备如下工具：

| 软件名 | 版本要求 | 用途 |
| --- | --- | --- |
| git | 无特殊要求 | 代码拉取与提交 |
| Node.js | v22.14.0+ | 前端开发、构建与 ACP Agent 运行时 |
| pnpm | 建议使用与 lockfile 兼容的版本 | 前端包管理 |
| Python | 3.11+ | 工具脚本、pre-commit、第三方依赖预处理 |
| CMake | 3.16~3.20 | 后端项目构建与编译 |
| GCC/G++ 或 Clang | 使用操作系统稳定版本 | 后端编译 |
| Ninja | 无特殊要求，推荐安装 | 后端构建 |

Ubuntu / Debian 系统可参考：

```bash
sudo apt update
sudo apt install -y git python3 python3-pip cmake ninja-build build-essential
```

openEuler / CentOS / RHEL 类系统可参考：

```bash
sudo yum install -y git python3 python3-pip cmake ninja-build gcc gcc-c++
```

Node.js 建议通过官方安装包、系统包管理器或版本管理工具安装，并确保版本满足 v22.14.0+（Native Agent 运行时的最低要求）。

完成安装后可执行如下命令验证：

```bash
git --version
node --version
python3 --version
cmake --version
g++ --version
ninja --version
```

### 2.2 获取代码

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

### 2.3 初始化后端依赖

首次进行后端编译或使用 IDE 重新加载 CMake 项目前，需下载并预处理第三方依赖。执行该步骤前请保证网络畅通；若处于代理环境，请提前配置 git、pip、npm/pnpm 等工具的代理或镜像源。

```bash
cd server/build
python3 download_third_party.py
python3 preprocess_third_party.py
```

### 2.4 构建并启动后端

在 `server/build` 目录执行后端构建脚本：

```bash
python3 build.py build
```

构建产物位于 `server/output/linux-<架构>/bin` 目录，其中 `<架构>` 通常为 `x86_64` 或 `aarch64`。启动 `profiler_server` 时建议显式指定 WebSocket 端口，避免和本机已打开的 Insight 桌面端应用冲突。

```bash
cd ../output/linux-$(uname -m)/bin
./profiler_server --wsPort=9000
```

如需在 CLion 中调试后端，可打开 `server` 目录，重新加载 CMake 项目后运行 `profiler_server` 目标，并在启动参数中配置 `--wsPort=9000`。如果本机已打开 Insight 桌面端应用，建议关闭应用或改用 `9050`~`9099` 范围内的端口。

### 2.5 安装并启动前端

安装 pnpm 和前端依赖：

```bash
npm install -g pnpm
cd modules
pnpm install
```

MindStudio Insight 采用模块化前端设计，`framework` 模块为基础功能模块，其他模块可按需启动加载。至少需要先启动 `framework` 模块：

```bash
cd framework
pnpm start
```

如需调试具体业务模块，可在新的终端进入对应模块目录并执行：

```bash
pnpm start
```

前后端均启动后，在浏览器访问 `http://localhost:5174` 打开开发者环境下的 MindStudio Insight。

### 2.6 配置 pre-commit

pre-commit 是基于 Git 钩子的代码质量管控工具，项目要求本地启用 pre-commit，提交前完成代码校验和格式规范化。

```bash
python3 -m pip install pre-commit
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

检查过程中，格式化类问题（如代码缩进、换行等）会被自动修复，修复后需重新 `git add <修改过的文件>`。未能自动修复的错误请根据提示人工修复。前端 `modules` 目录下暂存的 `js/jsx/ts/tsx` 文件会在 pre-commit 阶段执行 ESLint 检查；pre-commit 只检查暂存文件，不能替代 CI 中的全量 `cd modules && pnpm lint`。

### 2.7 本地出包入口

Linux 环境完成基础依赖、后端第三方依赖和前端依赖初始化后，可在项目根目录执行本地出包脚本：

```bash
cd build
python3 build.py
```

产物位于项目根目录 `out` 目录下。Windows 和 macOS 出包需要额外准备 Rust、平台运行时、打包工具和集成 Python 解释器，详见[开发环境搭建](./environment_setup.md#5-本地出包环境)。

如果本次出包需要展示“新版本特性”，按[发版模板](../../../modules/framework/src/onboarding/whatsNew/templates/release.template.yml)中的步骤创建发布配置和素材目录，并在出包前校验。

“新版本特性”的展示状态通过现有 `global` 请求通道读写，命令为 `whatsNew/state/get` 和 `whatsNew/state/merge`。后端将 `schemaVersion` 与 `highestShownVersion` 保存到运行账户主目录下的 `.mindstudio_insight/onboarding/whats-new.json`，不使用浏览器存储、安装目录或当前选中的业务项目目录。Windows 提权但未切换账户时不追加 `admin` 子目录。

前端按内容版本的三个数字段比较，忽略 V/v 前缀和 `.beta` 展示身份差异，标题仍显示 YAML 原文。启动先读取状态再决定是否自动展示，自动与手动正文渲染后均更新最高值。旧浏览器记录只在文件不存在时取最高有效值迁移，不删除旧键、不再作为正常写入位置。读取失败沿用本次最多展示一次的兜底，持久化失败不阻塞主界面。

文件写入在跨进程锁内重新读取并取最大值，再通过同目录临时文件原子替换；权限、未知 schema 等错误不得覆盖原文件。文件不能加入安装包或更新受管资源，普通卸载和升级应保留，明确清理全部产品用户数据时才重置。浏览器与 JupyterLab 以产品后端进程的系统账户为保存主体，不应将其描述为访问者电脑的配置或 Web 账户隔离。

本次不新增 VS Code 扩展或其通信协议，保留已有前端适配代码。版本、迁移和界面测试在 `modules/framework/src/onboarding/`；文件及协议测试在 `server/src/test/modules/global/`，版本比较用例共用 `server/src/test/test_data/whats_new/versions.json`。本地文件测试必须注入临时用户目录，不能清空开发者真实配置来测试首启。

联调文件持久化时必须同时使用包含这两个新请求的后端产物。仅热更新前端并连接旧后端，只能触发读取失败的展示兜底，不能据此验证本地文件已保存。

#### 2.7.1 构建预激活 RAG 软件包

RAG 软件包通过环境变量提供知识包和 ONNX 模型输入，构建命令不再显式传递这些路径。路径变量全部设置时构建预激活 RAG；全部未设置时执行 code-only 构建；只设置部分变量会在清理和编译前直接报错。

RAG 前端构建优先复用工作区依赖。即使传入 `modules/build/build.py --no-install`，若 workspace 或模块的 `node_modules` 缺失，或缺少 `cross-env`、`craco`、`react-scripts`、`esbuild`，也会在 `modules` 目录兜底执行 `pnpm install --force --prod=false --frozen-lockfile`。兜底安装需要可访问依赖源；安装失败或检查仍不完整时停止构建，不启动并行模块编译。完全离线的构建服务器必须提前准备完整依赖。

| 环境变量 | 含义 | 输入要求 |
| --- | --- | --- |
| `MSINSIGHT_RAG_MODE` | RAG 构建模式 | 可选。`development`（默认）或 `product-bundled` |
| `MSINSIGHT_RAG_BUILD_MODE` | RAG 依赖构建策略 | 可选。`1` 使用 online 构建；未设置、空值或 `0` 保持现有 offline 路径 |
| `MSINSIGHT_RAG_PACKAGE` | RAG Knowledge Package v4 路径 | 指向 `knowledge-pack-v4.zip` 普通文件 |
| `MSINSIGHT_RAG_PACKAGE_SHA256` | 知识包 SHA256 sidecar 路径 | 指向与知识包匹配的 `knowledge-pack-v4.zip.sha256` 普通文件 |
| `MSINSIGHT_RAG_MODEL_DIR` | 已解压的 ONNX Embedding 模型目录 | 包含 `model-manifest.json`、`onnx/model.onnx` 和 Tokenizer 配置文件 |

设置 `MSINSIGHT_RAG_BUILD_MODE=1` 时仍须提供完整、有效的知识包、SHA256 sidecar 和模型目录；输入预检失败会在清理和编译前终止。online 模式允许前端 pnpm 安装依赖、后端预处理下载缺失源码，并取消 Cargo 的 `--offline`。知识包与 ONNX 模型仍从上述本地目录读取，不在线下载；RAG 顺序编译、预激活、元数据与 smoke 校验保持不变。此变量独立于 `MSINSIGHT_RAG_MODE`，开发模式和产品模式均支持。

```powershell
$env:MSINSIGHT_RAG_BUILD_MODE = "1"
```

Package schemaVersion 仍为 `4.0`，但知识包必须包含 `bm25-domain-dict.txt`，并满足以下约束：

- `manifest.json.retrieval.keyword.domainDictionarySha256` 等于词典文件 SHA256；
- `checksums.json.files` 包含 `bm25-domain-dict.txt`；
- ZIP member closure 和顺序包含该词典文件；
- 词典使用 UTF-8、LF 结尾，每行一个非空领域词，忽略大小写后不得重复；
- BM25 索引生产和消费端 query 分词必须使用同一份词典。

旧的 v4 知识包不包含该 member，不能继续使用，必须由知识库生产仓按新契约重新构建。领域词由知识库维护，`msinsight` 的生产 runtime 不再内置产品或工具关键词。

Windows PowerShell 示例：

```powershell
$env:MSINSIGHT_RAG_PACKAGE = "D:\rag\knowledge-pack-v4.zip"
$env:MSINSIGHT_RAG_PACKAGE_SHA256 = "D:\rag\knowledge-pack-v4.zip.sha256"
$env:MSINSIGHT_RAG_MODEL_DIR = "D:\models\bge-small-zh-v1.5"
$env:MSINSIGHT_RAG_MODE = "development"

Set-Location build
python build.py --build_version 26.1.1-rag-dev.1
```

Linux 或 macOS 示例：

```bash
export MSINSIGHT_RAG_PACKAGE=/opt/rag/knowledge-pack-v4.zip
export MSINSIGHT_RAG_PACKAGE_SHA256=/opt/rag/knowledge-pack-v4.zip.sha256
export MSINSIGHT_RAG_MODEL_DIR=/opt/models/bge-small-zh-v1.5
export MSINSIGHT_RAG_MODE=development

cd build
python3 build.py --build_version 26.1.1-rag-dev.1
```

development RAG 包版本必须使用 `MAJOR.MINOR.PATCH-rag-dev.SERIAL` 格式，例如 `26.1.1-rag-dev.1`。正式产品构建设置 `MSINSIGHT_RAG_MODE=product-bundled`，并使用普通 `MAJOR.MINOR.PATCH` 产品版本。构建脚本会在产生输出前校验知识包摘要、Package manifest、模型目录和目标平台原生运行时；正式模式任一输入缺失都会失败。

Agent Server 根据根构建的产品目标自动选择 Windows x64、Linux x86_64/aarch64 或 macOS x86_64/arm64 原生依赖。各平台统一使用 `onnxruntime-node/onnxruntime-common 1.22.0`、`@node-rs/jieba 2.0.1` 和 N-API v6；一个安装包只包含当前目标的原生文件。

RAG 构建输入仅支持 `MSINSIGHT_RAG_*` 环境变量，不再接受任何 RAG 命令行参数（如已删除的 `--rag-mode`、`--rag-dev-pack`、`--rag-dev-sidecar`、`--rag-model-dir`）；传入未知或残留的 RAG 参数时构建直接报错退出。非 RAG 参数（`--revision`、`--build_version`、`--whl_version`、`clean`）保持不变。

## 3. 开发流程

### 3.1 新增模块开发

#### 3.1.1 前端部分

**Step 4. 执行出包脚本**

进入项目根目录下 `build` 目录，执行 `python build.py`，产物位于项目根目录 `out` 目录下。

### 3.6 Insight Web Agent (ACP server) 单独拉起与调试

Insight Web Agent 是一个独立 Node ESM runtime，承载 ACP（Agent Control Protocol）chat panel 与 agent server 之间的桥接服务，入口文件为 `modules/insight_web_agent/server/index.mjs`，构建产物为 `modules/insight_web_agent/dist-server/index.mjs`。

在对 ACP adapter / session manager / agent config save-reload 逻辑进行修改时，常常只需要让这一个进程生效即可，无需触发 C++ server、前端、Rust 底座、`.dmg` 的全量重出包。本节描述在不改出 `.app/.dmg` 的前提下独立拉起、调试和更新它的几种方式。

#### 3.6.1 目录与产物关系

| 资源 | 路径 | 说明 |
| --- | --- | --- |
| 源码入口 | `modules/insight_web_agent/server/index.mjs` | 启动时按目录推断 `--path` |
| 构建脚本 | `modules/insight_web_agent/scripts/build-server.mjs` | esbuild bundle + 拷贝 configs / prompts / agents / skills / docs |
| 构建入口 | `pnpm --filter insight-web-agent server:build` 或 `cd modules/insight_web_agent && pnpm server:build` | 产物位于 `dist-server/` |
| 构建产物 | `modules/insight_web_agent/dist-server/` | `index.mjs`、`native-agent/index.mjs`、配置文件以及 `prompts/`、`agents/`、`skills/`、`docs/` |
| App 内位置 | `<MindStudioInsight.app>/Contents/MacOS/resources/profiler/server/insight_web_agent/` | App 启动时由 `profiler_server` 通过 `node .../index.mjs --path ... --port <port>` 拉起 |
| 一键更新脚本 | `build/patch-acp-server.py` | 见 [§ 3.6.5](#365-一键更新到已安装-appbuildpatch-acp-serverpy) |

> 注意：因为 `.gitignore` 里有 `**/build`，`build/patch-acp-server.py` 默认被忽略。如要随代码一同提交，需要 `git add -f build/patch-acp-server.py build/test_patch_acp_server.py`。

#### 3.6.2 直接拉起源文件（源码级调试）

适合改 `server/**/*.mjs` 后立刻看效果，不依赖 esbuild。

同时调试 Web Agent 前端和服务端时，可分别在两个终端执行以下命令。开发脚本会使用仅供本机调试的共享 token，并将服务端限制在默认 loopback 地址；无需额外设置环境变量。

```bash
cd modules/insight_web_agent
pnpm run server
```

```bash
cd modules/insight_web_agent
pnpm start
```

浏览器访问 `http://127.0.0.1:3011`。Agent 前端使用 `3011` 端口，`3010` 端口用于 NUMA 模块。开发前端和服务端均仅监听 loopback，前端直接请求 `127.0.0.1:9090`，不通过开发服务器代理。直接执行 Node 入口时仍必须显式提供 token：

```bash
cd modules/insight_web_agent
ACP_CAPABILITY_TOKEN=<development-token> node server/index.mjs --path . --port 9002
```

行为说明：

- `--path` 指定运行时工作目录，等价于 App 内 `--path <app>/Contents/MacOS/resources/profiler/server/insight_web_agent`。该目录必须包含 `agent-servers.json` 与（可选）`acp-session-conf.json`、`prompts/`、`docs/`。
- `--port` 默认 `9090`；常用本地调试推荐显式指定 `9002`、`9004` 等与 App 错开的端口。
- `ACP_CAPABILITY_TOKEN` 必须显式设置（包括仅监听 loopback 的开发环境），所有 API（包括 `/api/events` 事件流）均通过 `Authorization: Bearer <token>` 请求头传入；token 不通过进程参数传递。
- 启动后会在 stdout 打印类似 `ACP web extracted API: http://127.0.0.1:9002/` 与 `Agent: <activeAgentName> (<command> <args>)`。

源代码模式支持 Node 原生调试器：

```bash
cd modules/insight_web_agent
ACP_CAPABILITY_TOKEN=<development-token> node --inspect server/index.mjs --path . --port 9002
# 或启动即断点
ACP_CAPABILITY_TOKEN=<development-token> node --inspect-brk server/index.mjs --path . --port 9002
```

随后在 Chrome DevTools 的 `chrome://inspect` 或者 VS Code 的 "Attach to Node Process" 中挂载即可步入 `server/services/*`、`server/controllers/*`、`server/infrastructure/*` 等模块。

#### 3.6.3 跑构建后 bundle（贴近 App 内行为）

App 内执行的 `node .../index.mjs` 就是 esbuild 打包后的 bundle。要复现 App 内行为，先构建再起服务：

```bash
cd modules/insight_web_agent
pnpm server:build
ACP_CAPABILITY_TOKEN=<development-token> node dist-server/index.mjs --path dist-server --port 9002
```

要点：

- `dist-server/index.mjs` 是单一 bundle，源码 `server/index.mjs` 之外不再被解析；调试时直接断点到 `dist-server` 也不再友好，因此建议源码级调试用 [§ 3.6.2](#362-直接拉起源文件源码级调试)。
- 构建过程会自动复制 `agent-servers.json`、`acp-session-conf.json`、`prompts/`、`agents/`、`skills/`、`docs/` 到 `dist-server/`；不要在 `dist-server/` 里手动改这些文件。

#### 3.6.4 与 App / profiler_server 共存时的注意事项

- **同一时刻只能有一份 web agent 监听同一端口**。App 启动后 `profiler_server` 会自己 spawn 一个 `node .../insight_web_agent/index.mjs --port <port>`；该实例退出前，你单独起的实例会因为端口冲突报 `EADDRINUSE`。
- 推荐先停 App，再独立调试：

  ```bash
  # 1. 退出 MindStudioInsight.app
  # 2. 兜底清理遗留的 web agent 与 profiler_server
  pkill -f 'insight_web_agent/index.mjs'
  pkill -f 'profiler_server --wsPort'

  # 3. 单独拉起
  cd modules/insight_web_agent
  ACP_CAPABILITY_TOKEN=<development-token> node server/index.mjs --path . --port 9002
  ```

- 如果只是要验证 reload-bug / config save / switch agent 这类纯后端逻辑，可以连接本地 `127.0.0.1:9002` + `curl` / 前端本地代理，不需要起 framework。

#### 3.6.5 一键更新到已安装 App：build/patch-acp-server.py

新增的 `build/patch-acp-server.py` 提供"构建并覆盖到 MindStudioInsight.app"或"仅根据现有产物覆盖"两种模式，用于在不改出 `.dmg` 的前提下把当前分支的 ACP server 替换到本机 App。

```bash
# 仅根据现有 dist-server 覆盖（需要先 pnpm server:build）
python3 build/patch-acp-server.py

# 等价于：
python3 build/patch-acp-server.py --app /Applications/MindStudioInsight.app
```

```bash
# 重新构建（pnpm server:build）再覆盖
python3 build/patch-acp-server.py --build
```

行为：

1. 默认覆盖目标：`/Applications/MindStudioInsight.app/Contents/MacOS/resources/profiler/server/insight_web_agent`，可通过 `--app <path>` 指定自定义 App。
2. 启用 `--build` 时会在 `modules/insight_web_agent/` 执行 `pnpm server:build`，再覆盖。
3. 覆盖前校验 `dist-server` 至少包含 `index.mjs`、`agent-servers.json`、`acp-session-conf.json`、`prompts/`，否则不会触碰目标 App。
4. 采用"临时目录 + 备份"原子替换：替换期间出现异常会回滚到旧目录。

#### 3.6.6 单独拉起后的快速验证

服务起来后可以先做一轮接口探活，再接入前端：

```bash
PORT=9002
BASE=http://127.0.0.1:${PORT}
TOKEN=<development-token>

curl -s -H "Authorization: Bearer ${TOKEN}" ${BASE}/api/agents -w '\nstatus: %{http_code}\n'
curl -s -H "Authorization: Bearer ${TOKEN}" ${BASE}/api/agent-config -w '\nstatus: %{http_code}\n'
curl -s -H "Authorization: Bearer ${TOKEN}" ${BASE}/api/sessions -w '\nstatus: %{http_code}\n'
```

对应的响应字段与错误码参见 `docs/zh/development_guide/design/InsightAgentBridge.md`。

#### 3.6.7 node:test 单测

后端逻辑改动建议同时补充 `server/**/*.test.mjs`，并通过 Node 自带 test runner 跑：

```bash
cd modules/insight_web_agent
node --test \
  server/test/services/agentConfigService.test.mjs \
  server/test/controllers/agentConfigController.test.mjs \
  server/test/services/permissionService.test.mjs \
  server/test/state/runtimeState.test.mjs \
  server/test/integration/indexReloadLifecycle.test.mjs
```

`indexReloadLifecycle.test.mjs` 是端到端 reload 生命周期测试，会启动真正的 Node 进程并验证：

- reload 失败时回滚到旧 runtime，旧 adapter 仍可用；
- 失败的 settings reload 不会让旧会话的状态丢失。

#### 3.6.8 常见错误与排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `EADDRINUSE 9002` | App 内已有一个 `insight_web_agent` 监听该端口 | `pkill -f 'insight_web_agent/index.mjs'`，或换一个端口 |
| `/api/agent-config` 返回 `Not found` | App 内的 web agent 进程跑的是旧 bundle | 用 `python3 build/patch-acp-server.py --build` 替换并退出再重开 App |
| `No ACP agent servers configured` | `--path` 指向目录里没有 `agent-servers.json` | 显式 `--path` 指向 `dist-server/` 或仓库根目录 |
| 启动后立即报错 `ACP agent initialization failed` | 当前 `--path` 下的 agent command / args / env 在本机不可达 | 编辑 `--path/agent-servers.json` 或 `acp-session-conf.json` |
| `--inspect-brk` 后访问 `127.0.0.1:9229` 无响应 | 防火墙或端口冲突 | 改用 `--inspect=0.0.0.0:9229` 或单独 IDE Attach |

## 4. 开发流程

### 4.1 新增模块开发

#### 4.1.1 前端部分

**1. 添加新模块目录**

在 `modules` 目录下创建新的模块，参考如下目录结构：

```text
.
├── modules
│   ├── framework
│   ├── new_module
│   │   ├── src
│   │   │   ├── assets
│   │   │   ├── components
│   │   │   ├── connection
│   │   │   ├── store
│   │   │   ├── theme
│   │   │   ├── units
│   │   │   ├── App.tsx
│   │   │   ├── index.tsx
│   │   │   └── index.css
│   │   ├── craco.config.js
│   │   ├── tsconfig.json
│   │   └── package.json
│   └── package.json
```

**2. 构建配置**

`craco.config.js`：

```js
const { webpackCfg, configureConfig } = require("../build-config");

const path = require("path");

const libPath = path.resolve(__dirname, "../lib/src");
const echartsPath = require.resolve("echarts");

module.exports = {
  devServer: {
    port: 3001,
    open: false,
    client: {
      overlay: {
        runtimeErrors: (error) => {
          // 禁止界面展示错误：ResizeObserver loop completed with undelivered notifications
          return !error?.message.includes("ResizeObserver");
        },
      },
    },
  },
  webpack: {
    alias: webpackCfg.alias,
    configure: (webpackConfig) => {
      return configureConfig(webpackConfig, [libPath, echartsPath]);
    },
  },
};
```

**3. 基础 scripts 配置**

`package.json`：

```json
{
    "scripts": {
        "start": "cross-env NODE_OPTIONS=--openssl-legacy-provider craco start",
        "build": "cross-env NODE_OPTIONS=--openssl-legacy-provider NODE_ENV=production GENERATE_SOURCEMAP=false CI=false craco build",
        "build:dev": "cross-env GENERATE_SOURCEMAP=true CI=false craco build",
        "..." : "// 自定义配置"
    }
}
```

**4. src 中必要模块**

**theme：主题**

`theme/index.ts`：

```ts
export { themeInstance } from "@insight/lib/theme";
export type { ThemeItem } from "@insight/lib/theme";
```

**connection：通信**

`connection/index.ts`：

```ts
import { ClientConnector } from "@insight/lib/connection";
export default new ClientConnector({
  getTargetWindow: (): any[] => [window.parent],
  module: [new_module_request_name],
});
```

其他部分根据新模块的实际需求自定义。

**5. 在主服务中加入新模块（微服务）**

framework 模块的 `moduleConfig.ts` 中，在 `modulesConfig` 中配置新模块：

```ts
{
    name: [new_module],   // 新模块的微服务名，自定义
    requestName: [new_module_request_name], // 前后端交互的模块名，与后端协定
    attributes: {
        src: isDev ? 'http://localhost:[new_port]/' : './plugins/[new_module]/index.html', // 本地开发端口自行分配
    },
    isDefault: true, // 默认是否显示该微服务
    // ... 其他配置条件
}
```

**6. 在 `ModuleConfig` 接口中添加新模块的属性**

**代码来源：** `modules/framework/src/moduleConfig.ts`

```ts
export interface ModuleConfig {
    name: string;
    requestName: Lowercase<string>;
    attributes: IframeHTMLAttributes<HTMLIFrameElement>;
    isDefault?: boolean;
    isCluster?: boolean;
    isCompute?: boolean;
    isLeaks?: boolean;
    isIE?: boolean;
    isRL?: boolean;
    hasCachelineRecords?: boolean;
    isOnlyTraceJson?: boolean;
    isHybridParse?: boolean;
    // 在此处添加新模块的属性
}
```

**7. 在更新数据场景中添加新模块处理**

**代码来源：** `modules/framework/src/components/TabPane/Index.tsx`

```tsx
export function updateDataScene(data: Record<string, any>): void {
    const sceneInfo = {
        // 在此处添加新增模块，对应数据更新
        isCluster: data.isCluster ?? false,
        isReset: data.reset ?? false,
        isIpynb: data.isIpynb ?? false,
        isBinary: data.isBinary ?? false,
        hasCachelineRecords: data.hasCachelineRecords ?? false,
        isOnlyTraceJson: data.isOnlyTraceJson ?? false,
        instrVersion: data.instrVersion ?? -1,
        isLeaks: data.isLeaks ?? false,
        isIE: data.isIE ?? false,
        isRL: false,
        isHybridParse: data.isCluster && data.isIE,
    };
    updateSession(sceneInfo);
}

// 在此处添加新增模块，对应页签改变的处理
useEffect(() => {
    if (session.isBinary === null && session.isCluster === null) {
        return;
    }
    setScene(session.scene);
    setDataCompose({ hasCachelineRecords: session.hasCachelineRecords, isRL: session.isRL });
}, [session.isBinary, session.isCluster, session.hasCachelineRecords, session.isOnlyTraceJson, session.isIE, session.isLeaks, session.isRL, session.isHybridParse]);
```

**8. 在 Session 类中添加新模块场景**

**代码来源：** `modules/framework/src/entity/session.ts`

```ts
// Scene：数据场景：默认、集群、算子调优、Leaks、只trace.json文件
export type Scene = 'Default' | 'Cluster' | 'Compute' | 'OnlyTraceJson' | 'IE' | 'Leaks' | 'RL' | 'HybridParse';

export class Session {
    isCluster: boolean | null = false;
    isBinary: boolean | null = false;
    isIE: boolean | null = false;
    isReset: boolean = false;
    isFullDb: boolean = false;
    isOnlyTraceJson: boolean = false;
    isLeaks: boolean = false;
    isRL: boolean = false;
    isHybridParse: boolean = false;
    hasCachelineRecords: boolean = false;
    instrVersion: number = -1;
    // 在此处添加新模块场景属性

    get scene(): Scene {
        let scene: Scene;
        if (this.isHybridParse) {
            scene = 'HybridParse';
        } else if (this.isOnlyTraceJson) {
            scene = 'OnlyTraceJson';
        } else if (this.isLeaks) {
            scene = 'Leaks';
        } else if (this.isBinary) {
            scene = 'Compute';
        } else if (this.isCluster) {
            scene = 'Cluster';
        } else if (this.isIE) {
            scene = 'IE';
        } else {
            scene = 'Default';
        }
        return scene;
    }
    // ...
}
```

**9. 在公共模块中添加查询接口和中英文翻译**

**代码来源：** `modules/lib/src/connection/index.ts`

```ts
// 新增模块的查询接口要写在 connection 中
```

**代码来源：** `modules/lib/src/i18n/index.ts`

```ts
// 新增模块的中英文切换由公共模块统一管理
import xxxEn from './xxx/en.json';
import xxxZh from './xxx/zh.json';

export const resources = {
    enUS: {
        ...en,
        ...frameworkEn,
        ...xxxEn,
    },
    zhCN: {
        ...zh,
        ...frameworkZh,
        ...xxxZh,
    },
};
```

**10. 构建脚本更新**

**代码来源：** `build/build.py`

新增模块的构建后清理：

```python
def clean():
    out = os.path.join(PROJECT_PATH, Const.OUT_DIR)
    if os.path.exists(out):
        shutil.rmtree(out)
    ascend_insight = os.path.join(PROJECT_PATH, Const.PRODUCT_DIR)
    if os.path.exists(ascend_insight):
        shutil.rmtree(ascend_insight)
    framework_dist = os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.FRAMEWORK_DIR, 'build')
    if os.path.exists(framework_dist):
        shutil.rmtree(framework_dist)
    # 需在此处添加你的新增模块
    modules = ['cluster', 'memory', 'timeline', 'compute', 'jupyter', 'operator', 'lib', 'statistic', 'leaks',
               'reinforcement-learning']
    for module in modules:
        build_dir = os.path.join(PROJECT_PATH, Const.MODULES_DIR, module, Const.BUILD_DIR)
        if os.path.exists(build_dir):
            shutil.rmtree(build_dir)
```

新增模块的名称以及构建：

```python
# 在这里添加你的模块以及对应的模块名称
MODULES_MAP = {
    'cluster': 'Cluster',
    'reinforcement-learning': 'RL',
    'memory': 'Memory',
    'operator': 'Operator',
    'compute': 'Compute',
    'statistic': 'Statistic',
    'leaks': 'Leaks',
    'timeline': 'Timeline',
}
```

#### 3.1.2 后端部分

**1. 后端模块目录结构**

```text
server
├── src
│   └── modules
│       └── xxx_module
│           ├── database
│           │   ├── xxxBase.h
│           │   └── xxxBase.cpp
│           ├── handler
│           └── protocol
```

**2. 协议处理**

**代码来源：** `server/msinsight/include/base/ProtocolUtil.h`

JSON 的协议处理、Response 的传递在这里编写：

```c++
struct JsonResponse : public Response {
    explicit JsonResponse(const std::string &command) : Response(command) {}
    [[nodiscard]] virtual std::optional<document_t> ToJson() const = 0;
};

struct Event : public ProtocolMessage {
    explicit Event(const std::string &e) : event(e)
    {
        type = ProtocolMessage::Type::EVENT;
    }
    ~Event() override = default;
    std::string event;
    bool result = false;
};

struct JsonEvent : public Event {
    explicit JsonEvent(const std::string &e) : Event(e) {}
    [[nodiscard]] virtual std::optional<document_t> ToJson() const = 0;
};

class ProtocolUtil {
public:
    ProtocolUtil() = default;
    virtual ~ProtocolUtil() = default;

    void Register();
    void UnRegister();

    std::unique_ptr<Request> FromJson(const json_t &requestJson, std::string &error);
    std::optional<document_t> ToJson(const Response &response, std::string &error);
    std::optional<document_t> ToJson(const Event &event, std::string &error);

    static bool SetRequestBaseInfo(Request &request, const json_t &json);
    static void SetResponseJsonBaseInfo(const Response &response, document_t &json);
    static void SetEventJsonBaseInfo(const Event &event, document_t &json);

    template <class SubRequest>
    static std::unique_ptr<Request> BuildRequestFromJson(const json_t &json, std::string &error)
    {
        static_assert(std::is_same_v<std::unique_ptr<Request>, decltype(SubRequest::FromJson(json, error))>,
                      "SubRequest must have a static FromJson method returning std::unique_ptr<Request>");
        return SubRequest::FromJson(json, error);
    }

    static std::optional<document_t> CommonResponseToJson(const Response &response)
    {
        try {
            const auto& jsonResponse = dynamic_cast<const JsonResponse&>(response);
            return jsonResponse.ToJson();
        } catch (const std::bad_cast& e) {
            return std::nullopt;
        }
    }
    // ...
};
```

**3. CMake 配置**

**代码来源：** `server/src/CMakeLists.txt`

```cmake
# new Module
include_directories(${SRC_HOME_DIR}/modules/xxx)
include_directories(${SRC_HOME_DIR}/modules/xxx/xxx)

# new Module
aux_source_directory(${SRC_HOME_DIR}/modules/xxx xxx_xxx_SRC)

list(APPEND DIC_MODULES_SRC_LIST
        ${DIC_MODULES_XXX_SRC}
        ${DIC_MODULES_XXX_XXX_SRC}
)
```

**4. 注册 Plugin**

**代码来源：** `server/src/modules/Plugins.cpp`

```cpp
/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          https://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
#include "AdvisorPlugin.h"
#include "GlobalPlugin.h"
#include "MemoryPlugin.h"
#include "OperatorPlugin.h"
#include "SourcePlugin.h"
#include "SummaryPlugin.h"
#include "TimelinePlugin.h"
#include "JupyterPlugin.h"
#include "CommunicationPlugin.h"
#include "IEPlugin.h"
#include "MemoryDetailPlugin.h"
// 在此处添加新模块相关信息
namespace Dic::Module {
    Core::PluginRegister ADVISOR_PLUGIN(std::make_unique<Advisor::AdvisorPlugin>());
    Core::PluginRegister GLOBAL_PLUGIN(std::make_unique<Global::GlobalPlugin>());
    Core::PluginRegister MEMORY_PLUGIN(std::make_unique<Memory::MemoryPlugin>());
    Core::PluginRegister OPERATOR_PLUGIN(std::make_unique<Operator::OperatorPlugin>());
    Core::PluginRegister SOURCE_PLUGIN(std::make_unique<Source::SourcePlugin>());
    Core::PluginRegister SUMMARY_PLUGIN(std::make_unique<Summary::SummaryPlugin>());
    Core::PluginRegister TIMELINE_PLUGIN(std::make_unique<Timeline::TimelinePlugin>());
    Core::PluginRegister JUPYTER_PLUGIN(std::make_unique<Jupyter::JupyterPlugin>());
    Core::PluginRegister COMM_PLUGIN(std::make_unique<Communication::CommunicationPlugin>());
    Core::PluginRegister IE_PLUGIN(std::make_unique<IE::IEPlugin>());
    Core::PluginRegister MEMORY_DETAIL_PLUGIN(std::make_unique<MemoryDetail::MemoryDetailPlugin>());
}
```

**5. 添加模块名常量**

**代码来源：** `server/src/modules/defs/ProtocolDefs.h`

```cpp
// 在此处添加新模块信息
const std::string MODULE_XXX = "xxx";

const std::string MODULE_SUMMARY = "summary";
const std::string MODULE_COMMUNICATION = "communication";
const std::string MODULE_MEMORY = "memory";
const std::string MODULE_MEMORY_DETAIL = "memory_detail";
const std::string MODULE_OPERATOR = "operator";
const std::string MODULE_SOURCE = "source";
const std::string MODULE_ADVISOR = "advisor";
```

**6. 全量 DB 查询（如涉及）**

**代码来源：** `server/src/modules/full_db/database/FullDbParser.cpp`

```cpp
// 如果涉及全量db查询，请在此添加查询
void FullDbParser::Reset()

void FullDbParser::BuildProfilingInitTask(
    std::shared_ptr<std::vector<std::future<void>>> &futures,
    std::string &dbId,
    std::unique_ptr<ThreadPool> &pool)
```

### 3.2 DB 场景新增泳道

#### 3.2.1 前端部分

**1. 配置 DB 场景显示模块**

`framework/src/moduleConfig.ts`：

```ts
[
    {
        name: 'Timeline',
        requestName: 'timeline',
        attributes: {
            src: isDev ? 'http://localhost:3000/' : './plugins/Timeline/index.html',
        },
        isIE: true,
    },
    {
        name: 'Statistic',
        requestName: 'statistic',
        attributes: {
            src: isDev ? 'http://localhost:3006/' : './plugins/Statistic/index.html',
        },
        isIE: true,
    }
]
```

**2. 导入 DB 文件**

选择 DB 文件并发送解析指令 `import/action`。

**代码来源：** `modules/framework/src/units/Project.tsx`

```ts
async function handleProjectAction({ action, project, isConflict, selectedFileType, selectedFilePath, selectedRankId }:
{action: ProjectAction;project: Project;isConflict: boolean;selectedFileType?: LayerType;selectedFilePath?: string;selectedRankId?: string}): Promise<void> {
    // ...
    runInAction(async() => {
        // ...
        const res = await addDataPath(newProject, action, isConflict, session);
        // ...
    });
    // ...
}
```

**3. 主服务将解析结果发送给微服务**

**代码来源：** `modules/framework/src/centralServer/server.ts`

```ts
export const addDataPath = async function(project: Project, action: ProjectAction, isConflict: boolean, session: Session): Promise<boolean> {
    // ...
    connector.send({
        event: 'remote/import',
        body: { dataSource: transformTimelineDataSource(project), importResult: res, switchProject },
        target: 'plugin',
    });
    // ...
}
```

**4. 微服务处理数据生成卡/泳道菜单**

**代码来源：** `modules/timeline/src/connection/handler.ts`

```ts
export const importRemoteHandler: NotificationHandler = async (data): Promise<void> => {
    // ...
    runInAction(() => {
        initUnitInfo(session, result, dataSource, isNeedResetRankId); // 根据解析结果初始化泳道信息
    });
    sendSessionUpdate(result, session);
    // ...
}
```

**5. 微服务接收并处理卡解析结果**

**代码来源：** `modules/timeline/src/connection/handler.ts`

```ts
export const parseSuccessHandler: NotificationHandler = (data): void => {
    // ...
}
```

**6. 微服务获取泳道数据并绘制泳道图**

**代码来源：** `modules/timeline/src/insight/units/AscendUnit.tsx`

```tsx
const ThreadUnit = unit<ThreadMetaData>({
    name: 'Thread',
    pinType: 'copied',
    chart: chart()
})
```

#### 3.2.2 后端部分

##### 创建一个 profiler.db 文件

![create_profiler_db](./figures/create_profiler_db.png)

##### 表结构说明

**1. slice（叶子泳道色块数据）**

表示 timeline 的一个长方形色块，对应 trace 文档中 `ph` 为 `X` 的数据。

![structure_slice](./figures/structure_slice.png)

```sql
CREATE TABLE slice (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp INTEGER,
    duration INTEGER,
    name TEXT,
    depth INTEGER,
    track_id INTEGER,
    cat TEXT,
    args TEXT,
    cname TEXT,
    end_time INTEGER,
    flag_id TEXT
);
```

**2. process（非叶子泳道）**

表示 timeline 的非叶子泳道，对应 trace 文档中 `ph` 为 `M` 的数据。

![structure_process](./figures/structure_process.png)

```sql
CREATE TABLE "process" (
    "pid" TEXT,
    "process_name" TEXT,
    "label" TEXT,
    "process_sort_index" INTEGER,
    "parentPid" TEXT,
    PRIMARY KEY ("pid")
);
```

**3. thread（叶子泳道）**

表示 timeline 的叶子泳道，对应 trace 文档中 `ph` 为 `M` 的数据。

![structure_thread](./figures/structure_thread.png)

**4. counter（折线图/直方图数据）**

表示折线图或者直方图数据，对应 `ph` 为 `C` 的数据。

![structure_counter](./figures/structure_counter.png)

```sql
CREATE TABLE counter (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    pid TEXT,
    timestamp INTEGER,
    cat TEXT,
    args TEXT
);
```

**5. flow（连线数据）**

表示连线，对应 `ph` 为 `s`、`f`、`t` 的数据。

![structure_flow](./figures/structure_flow.png)

```sql
CREATE TABLE flow (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flow_id TEXT,
    name TEXT,
    cat TEXT,
    track_id INTEGER,
    timestamp INTEGER,
    type TEXT
);
```

**6. dataTable（纯表展示的表）**

表示哪些表需要按照纯表方式展示。

![structure_dataTable](./figures/structure_dataTable.png)

表字段说明：

![structure_filed_description](./figures/structure_filed_description.png)

```sql
CREATE TABLE "data_table" (
    "id" INTEGER NOT NULL,
    "name" TEXT,
    "view_name" TEXT,
    PRIMARY KEY ("id")
);
```

**7. data_link（字段关联关系）**

表示字段与某张表的某个字段的关联关系。

![structure_data_link](./figures/structure_data_link.png)

```sql
CREATE TABLE "data_link" (
    "source_name" TEXT NOT NULL,
    "target_table" TEXT NOT NULL,
    "target_name" TEXT NOT NULL,
    PRIMARY KEY ("source_name")
);
```

**8. translate（中英文翻译）**

表示文本的中英文翻译。

![structure_translate](./figures/structure_translate.png)

```sql
CREATE TABLE "translate" (
    "key" TEXT NOT NULL,
    "value_en" TEXT,
    "value_zh" TEXT,
    PRIMARY KEY ("key")
);
```

##### 添加数据操作示意

- 添加非叶子泳道：在 process 表里添加二级泳道数据

  ![add_non_leaf_lane](./figures/add_non_leaf_lane.png)

- 添加叶子泳道

  ![add_leaf_lane](./figures/add_leaf_lane.png)

- 添加叶子泳道里的色块数据

  ![add_color_block_data](./figures/add_color_block_data.png)

- 添加色块关联关系

  ![adding_color_block_associations](./figures/adding_color_block_associations.png)

- 添加直方图数据

  ![add_histogram_data](./figures/add_histogram_data.png)

##### 创建好的 profiler.db 拖入 Insight 即可看见新增泳道

## 4. 测试指南

### 4.1 后端开发者测试

#### 4.1.1 测试框架与构建方式

- 测试框架：GoogleTest + GMock
- Mock 框架：mockcpp（通过 ExternalProject 自动构建）
- 两种构建模式：

| 构建模式 | 触发方式 | 覆盖率插桩 | 适用场景 |
| --- | --- | --- | --- |
| 完整测试构建 | CMake 添加 `-D_PROJECT_TYPE=test` | 启用（-fprofile-arcs -ftest-coverage） | CI 流水线、覆盖率统计 |
| 开发测试构建 | CMake 环境变量 `DEV_TYPE=true` | 不启用 | 本地开发快速验证 |

在 CLion 设置的**构建、执行、部署**中的**CMake**选项中添加环境变量 `DEV_TYPE=true`，然后重新加载 CMake，即可构建 `insight_test` 可执行文件。

完整测试构建（含覆盖率）需在 Linux 上执行：

```bash
cd build
python3 build.py test
```

#### 4.1.2 测试目录结构

后端 DT 代码位于 `server/src/test`：

```text
server/src/test/
├── CMakeLists.txt                  # 测试 CMake 配置
├── TestSuit.h / TestSuit.cpp       # 主集成 Fixture
├── DatabaseTestConst.h / .cpp      # 共享建表 DDL 常量
├── DatabaseTestCaseMockUtil.h       # 内存 SQLite 工具
├── FullDbTestSuit.cpp              # 全量 DB 解析集成测试 Fixture
├── framework/
│   ├── DtFramework.h               # 测试数据路径解析工具
│   └── DtFramework.cpp
├── mock/
│   └── MockDatabase.h              # 通用内存 SQLite Mock 工厂
├── modules/                        # 按模块组织的测试代码
├── fuzz/                           # 模糊测试（仅 _PROJECT_TYPE=fuzz 时构建）
├── performance/                    # 性能基准测试
├── server/                         # WebSocket 服务端测试
├── test_data/                      # 测试固件数据
└── utils/                          # 工具函数测试
```

#### 4.1.3 测试命名规范

- **Fixture 命名**：`<模块名><组件名>Test`，如 `MemoryHandlerTest`、`CommunicationProtocolRequestTest`
- **用例命名**：
  - 功能式：`QueryComputeStatisticsData`（描述测试的功能）
  - 场景式：`TestFindSliceByAllocationTimeHandlerWhenTimelineNotExist`（描述测试场景）
  - 参数校验式：`OperatorDetailsParamTest`（验证参数边界）
  - 安全注入式：`TestOpenDbWithPathInject`（验证路径注入等安全问题）
- **无状态工具测试**：使用 `TEST(UtilName, FunctionName)`，如 `TEST(StringUtil, IntToString)`

#### 4.1.4 新增测试用例步骤

1. **创建测试文件**：在 `server/src/test/modules/<模块名>/` 下创建测试文件，如 `<模块名><组件>Test.cpp`
2. **编写测试 Fixture 与用例**：使用 `TEST_F(FixtureName, CaseName)` 宏编写
3. **更新 CMakeLists.txt**：在 `server/src/test/CMakeLists.txt` 中添加新的 `aux_source_directory` 条目
4. **构建并运行**：重新加载 CMake 项目后构建 `insight_test`，执行测试验证

**常用命令：**

```bash
# 执行全部测试
./insight_test

# 执行指定测试套件或用例
./insight_test --gtest_filter=TestSuit.*
./insight_test --gtest_filter=TestSuit.QueryComputeStatisticsData

# 列出所有用例名称
./insight_test --gtest_list_tests
```

更多用法参考 [GoogleTest 官方文档](https://google.github.io/googletest/)。

#### 4.1.5 测试数据管理

- 测试数据位于 `server/src/test/test_data/` 目录，各模块按需创建子目录
- 使用 `DtFramework` 工具获取测试数据路径：
  - `SRC_TEST_DATA`：`server/src/test/test_data/` 下的数据
  - `ROOT_TEST`：项目根目录 `test/` 下的数据
- `TestSuit::SetUpTestSuite()` 会在测试套件初始化时解析 `test_rank_0/` 等真实 profiler 数据

#### 4.1.6 覆盖率

- **覆盖率要求**：行覆盖率达到 **80%**，分支覆盖率达到 **60%**
- 在 Linux 系统上，运行如下命令生成覆盖率：

```bash
cd build
bash cpp_coverage.sh
```

- `cpp_coverage.sh` 执行流程：
  1. 预处理第三方依赖
  2. 使用 `-D_PROJECT_TYPE=test` 构建带覆盖率插桩的 `insight_test`
  3. 执行 `insight_test` 生成 `.gcda` 覆盖率数据
  4. 使用 lcov 过滤 include/test/third_party 目录后生成覆盖率信息
  5. 使用 genhtml 生成 HTML 报告
- 覆盖率报告路径：`build_llt/output/cpp_coverage/result/index.html`
- 注意：当前 lcov/genhtml 报告生成功能暂时屏蔽，覆盖率数据文件（.gcda）仍正常生成

### 4.2 GUI 开发者测试

#### 4.2.1 测试框架与配置

- 测试框架：Playwright 1.57 + TypeScript
- 测试代码位于项目根目录 `e2e/` 下
- 配置文件：`e2e/playwright.config.ts`，关键配置如下：

| 配置项 | 值 | 说明 |
| --- | --- | --- |
| timeout | 60s | 单用例超时时间 |
| workers | 1 | 并行 Worker 数 |
| baseURL | `http://localhost:5174` | 前端开发服务地址 |
| headless | true | 默认无头模式 |
| viewport | 1920x1080 | 浏览器视口尺寸 |
| webServer[0] | profiler_server --wsPort=9000 | 自动拉起后端服务 |
| webServer[1] | framework npm run staging | 自动拉起前端开发服务 |

Playwright 会自动拉起前后端服务，无需手动启动。`profiler_server` 二进制路径根据操作系统自动选择：

- Windows：`../server/output/win_mingw64/bin/profiler_server.exe`
- macOS：`../server/output/darwin/bin/profiler_server`
- Linux：`../server/output/linux-{arch}/bin/profiler_server`

#### 4.2.2 测试目录结构

```text
e2e/src/
├── components/                    # 可复用 UI 组件操作封装
├── page-object/                   # Page Object Model 类
├── tests/                         # 测试用例
│   ├── smoke/                     # 冒烟测试
│   ├── full-test/                 # 全量回归测试
│   ├── joint-test/                # 联调测试
│   └── performance-test/          # 性能基准测试
└── utils/                         # 测试工具函数
```

#### 4.2.3 新增 GUI 测试用例步骤

1. **创建 Page Object**（如模块已有可跳过）：在 `e2e/src/page-object/` 下创建模块 Page 类，封装 iframe 定位与模块操作
2. **创建 spec 文件**：在 `e2e/src/tests/` 对应子目录下创建 `.spec.ts` 文件
3. **定义测试 Fixture**：扩展 Playwright 的 `test` 对象，注入 Page Object 和 WebSocket 连接

```typescript
interface TestFixtures {
    timelinePage: TimelinePage;
    ws: Promise<WebSocket>;
}
const test = baseTest.extend<TestFixtures>({
    timelinePage: async ({ page }, use) => {
        const timelinePage = new TimelinePage(page);
        await use(timelinePage);
    },
    ws: async ({ page }, use) => {
        const ws = setupWebSocketListener(page);
        await use(ws);
    },
});
```

1. **编写测试用例**：使用 `test.describe` 组织用例组，`test.beforeEach` 完成数据准备，`test` 编写具体场景
2. **在 `page-object/index.ts` 中导出**新 Page Object
3. **运行验证**

#### 4.2.4 测试数据管理

- 测试数据路径定义在 `e2e/src/utils/constants.ts` 中
- 主要数据目录：

| 常量 | 路径 | 用途 |
| --- | --- | --- |
| 文件路径常量 | `C:\msinsight-quick-start-demo\GUI-test-data\` | Windows 本地全量测试数据 |
| `SMOKE_DATA` | `../../test/st/level2` | CI 冒烟测试数据（相对路径） |
| `JOINT_DATA` | `/home/profiler_performance/task` | 联调测试数据（Linux 路径） |

- 测试数据可从数据仓库下载：[下载测试数据](https://gitcode.com/zhangruoyu2/msinsight-quick-start-demo.git)
- 请在 `constants.ts` 中修改路径为本地实际路径

#### 4.2.5 常用测试命令

```bash
# 安装依赖（首次运行）
cd e2e
npm install
npx playwright install

# 运行全量回归测试
npm run test

# 运行冒烟测试
npm run test:smoke

# 运行联调测试
npm run jointTest

# 运行单个测试文件
npm run test timeline.spec.ts

# 运行单个测试用例（按名称过滤）
npm run test -- -g test_unitsExpandAndCollapse_when_click

# UI 交互模式（方便调试定位）
npm run test -- --ui

# 查看 HTML 测试报告
npx playwright show-report

# 自动化录制用例（Codegen）
npx playwright codegen localhost:5174 --viewport-size=1920,1080

# 更新快照
npx playwright test tests/full-test/framework.spec.ts -u

# Lint 检查
npm run lint
```

#### 4.2.6 预冒烟测试（CI 环境）

##### Linux 环境（Docker）

- 推荐使用 Playwright 官方 Docker 镜像（[参考](https://playwright.dev/docs/docker)），镜像 tag 为 `v1.57.0-jammy`
- 从镜像创建容器后，安装前端和后端需要的其他依赖：

```bash
bash build/mindstudio_insight_gui_set_environment.sh
```

- 完成依赖安装后，执行预冒烟测试：

```bash
bash build/mindstudio_insight_gui_run.sh
```

- `gui_set_environment.sh`：安装 gcc-11、cmake、ninja、pnpm 及 Python 依赖
- `gui_run.sh`：构建后端 → 构建前端模块 → 执行 `npm run test:smoke`

##### Windows 环境

- 安装依赖参考 [GUI 指导文档](https://gitcode.com/Ascend/msinsight/blob/26.2.0/e2e/README.md)

```bash
cd e2e
npm run test:smoke
```

#### 4.2.7 注意事项

1. **WS 连接冲突**：运行前请关闭浏览器中已打开的 Insight 页面，WS 同时只能保持一个连接
2. **无头模式一致性**：快照必须在无头模式（`headless: true`）下生成，有头/无头模式下快照存在差异
3. **定位器选择**：优先使用 `getByRole()`/`getByText()`/`getByTestId()` 等稳定定位器，避免使用 Emotion 自动生成的类名
4. **避免硬等**：不使用 `page.waitForTimeout()`，应通过 WS 事件或元素可见性进行同步
5. **缩小快照范围**：快照断言时尽量缩小到功能影响区域，截图前将鼠标移出区域（`page.mouse.move(0, 0)`）
6. **串行执行**：默认测试并行执行，需要串行时在 `test.describe` 内设置 `test.describe.configure({ mode: 'serial' })`

### 4.3 桌面在线更新测试

原生更新状态由 `platform/src/updater.rs` 管理，下载、续传和包校验位于
`platform/src/update_download.rs`，平台安装适配器位于 `install_windows.rs` 和
`install_unix.rs`。前端入口是 `modules/framework/src/components/ToolBox/Version.tsx`，
时间轴和详情布局位于 `modules/framework/src/update/AboutUpdateContent.tsx`。

#### 测试入口

| 工作目录 | 命令 | 验证范围 |
| --- | --- | --- |
| 仓库根目录 | `npm run test:update:native` | 当前 OS/架构上的原生更新测试 |
| `modules/framework` | `pnpm test:update` | 前端更新组件、状态和交互 |
| `modules/framework` | `pnpm test:update:coverage` | 更新模块定向覆盖率，输出至 `coverage/update/` |
| 仓库根目录 | `python -m pytest build/test_online_update_packaging.py build/test_windows_update_worker.py -q` | 出包接线和 Windows worker 夹具 |
| 仓库根目录 | `npm run test:update:installer` | 安装器接线、准备回执及当前平台支持的执行夹具 |
| Linux/WSL 的 `platform` 目录 | `python3 -m unittest tests.test_unix_installer` | Unix 准备、锁、文件替换及失败清理 |
| `e2e` | `npm run test:update` | 浏览器中的真实 Framework 页面与模拟原生 IPC |

Framework 全模块测试仍由 `modules/package.json` 的 `testFramework` 入口收集。
定向覆盖率与全模块报告使用不同输出目录。平台专属跳过项须在验证记录中注明。
真实安装、UAC、桌面提权、macOS 签名和重启结果需要对应平台的安装包验证。

#### 元数据与安装接线

更新源支持直接 HTTPS 清单和 GitCode Latest Release API。默认来源及开发覆盖条件
由 `updater.rs` 中的 `DEFAULT_MANIFEST_URL`、`configured_source` 定义。
出包前应核对该构建实际使用的发行源。

公共清单按 OS/架构选择 `windows-x64`、`linux-x64`、`linux-arm64`、
`macos-x64` 或 `macos-arm64` 整包，安装协议为 `installerProtocol=2`。
发行元数据和安装包通过 HTTPS 获取，安装包使用 SHA-256 与大小校验。
macOS 还执行平台签名与系统安全检查。

应用、普通用户 relay 和安装执行器通过准备回执、commit/abort 标记交接。
用户应在重启安装前保存工作并结束运行任务。安装完成后的重启由 relay 协调。

出包布局、协议字段、平台条件及已知限制见
[在线更新接线与出包说明](online_update_packaging.md)。
用例分层及复现方法见 [在线更新测试说明](../../../e2e/ONLINE_UPDATE_TESTING.md)。

## 5. Pull Request 提交流程

### 5.1 提交前检查

在提交 PR 之前，请确保：

1. 代码通过本地编译和构建
2. **pre-commit 代码检查全部通过**（参见 [2.6 配置 pre-commit](#26-配置-pre-commit)）
3. 后端代码变更需补充 DT，行覆盖率 >= 80%，分支覆盖率 >= 60%
4. 前后端代码变更需通过预冒烟测试（参见 [4.2.6 预冒烟测试（CI 环境）](#426-预冒烟测试ci-环境)）
5. 涉及用户端功能的改动，请同步更新对应的用户和开发者文档
6. 每个 PR 仅包含**一个 commit**（如有多 commit 请先合并）

### 5.2 PR 标题规范

请在 PR 标题前添加合适的前缀，以明确 PR 类型：

| 前缀 | 说明 |
| --- | --- |
| `[Platform]` | 底座平台相关 |
| `[Common]` | 公共模块相关 |
| `[Timeline]` | 系统调优-时间线相关 |
| `[Memory]` | 系统调优-内存相关 |
| `[Operator]` | 系统调优-算子相关 |
| `[MemScope]` | 系统调优-内存详情相关 |
| `[Cluster]` | 系统调优-集群详情相关 |
| `[RL]` | 系统调优-强化学习相关 |
| `[Advisor]` | 系统调优-专家建议相关 |
| `[Source]` | 算子调优相关 |
| `[Servitization]` | 服务化调优相关 |

示例：`[Timeline] 新增 xxx 泳道支持`

### 5.3 PR 模板

请遵循 [Pull Request 模板](https://gitcode.com/Ascend/msinsight/blob/26.2.0/.gitcode/PULL_REQUEST_TEMPLATE.md) 填写以下内容：

- **PR 描述**：说明变更内容和变更原因，关联 issue 号（如有）
- **面向用户的变更**：是否包含 API、UI 或其他行为变更
- **功能验证**：自验截图、UT 覆盖说明

### 5.4 多提交合并为单 Commit

如果当前分支包含多个 commit，请使用以下方法合并为单个 commit：

**方式一：交互式变基（推荐）**

```bash
# 查看需要合并的最近几个 commit
git log --oneline -n 3

# 启动交互式 rebase（将 N 替换为需要合并的 commit 数量）
git rebase -i HEAD~N

# 在编辑器中：保留第一个 pick，其余改为 squash(s)
# 保存后编写合并后的 commit 信息

# 强制推送（仅限自己的特性分支）
git push --force-with-lease origin your-branch-name
```

**方式二：reset + 新建 commit**

```bash
# 获取最新的目标分支
git fetch origin main

# Soft-reset 到主干分支（修改保留在暂存区）
git reset --soft origin/main

# 将所有更改提交为一个新的 commit
git commit -m "feat: concise description of your change"

# 强制推送
git push --force-with-lease origin your-branch-name
```

> 警告：切勿对共享或受保护的分支执行强制推送。

### 5.5 提交与合入

1. 完成上述准备工作后提交代码
2. 输入 `compile` 命令触发机器人编译流水线
3. 流水线编译通过后联系[仓库管理和维护成员](https://gitcode.com/Ascend/msinsight/member)进行检视与合入

### 5.6 寻找可贡献的 Issue

- [good-first-issue](https://gitcode.com/Ascend/msinsight/issues?state=all&scope=all&page=1&categorysearch=%255B%257B%22field%22:%22labels%22,%22value%22:%255B%257B%22id%22:22797,%22name%22:%22good-first-issue%22%257D%255D,%22label%22:%22good-first-issue%22%257D%255D)
- [help-wanted](https://gitcode.com/Ascend/msinsight/pulls?categorysearch=%255B%257B%22field%22:%22labels%22,%22value%22:%255B%257B%22id%22:22796,%22name%22:%22help-wanted%22%257D%255D,%22label%22:%22help-wanted%22%257D%255D&state=opened&scope=all&page=1)
- [RFC](https://gitcode.com/Ascend/msinsight/issues?state=all&scope=all&page=1&categorysearch=%255B%257B%22field%22:%22labels%22,%22value%22:%255B%257B%22id%22:25328,%22name%22:%22rfc%22%257D%255D,%22label%22:%22rfc%22%257D%255D)
- [Roadmap](https://gitcode.com/Ascend/msinsight/issues?state=all&scope=all&page=1&categorysearch=%255B%257B%22field%22:%22labels%22,%22value%22:%255B%257B%22id%22:22807,%22name%22:%22roadmap%22%257D%255D,%22label%22:%22roadmap%22%257D%255D)

## 6. Rust 平台日志（release/default 桌面端）

以下说明仅适用于 **release + default feature** 的桌面入口。Rust 日志在既有 `cache_path` 创建成功后，使用 `create + append` 模式打开固定文件 `cache_path/msinsight.log`；启动时不会清空或删除已有文件，后续进程产生的日志继续追加在原内容末尾。该文件与 `profiler_server` 日志共享同一个 cache 目录。默认级别为 `INFO`，输出 `INFO`、`WARN`、`ERROR`；`DEBUG` 级别额外输出 `DEBUG`，不会输出 `TRACE`。本次确定采用追加策略，不提供启动覆盖、轮转、压缩或自动清理。

启动时只接受以下两个精确参数：

```text
--rust-log-level=INFO
--rust-log-level=DEBUG
```

参数值非法时安全回退到 `INFO`，且不会暴露原始值；分离写法 `--rust-log-level <LEVEL>` 不支持。

调整级别前，先完全退出 Insight，再带参数重新启动。参数只在新进程启动时读取；macOS 上仅关闭窗口不一定会退出应用，应用仍运行时再次执行 `open` 不能改变当前进程的启动级别。

Windows：在安装目录打开 PowerShell，执行：

```powershell
.\MindStudio-Insight.exe --rust-log-level=DEBUG
```

macOS：安装应用后，在终端执行：

```bash
open -a "MindStudioInsight" --args --rust-log-level=DEBUG
```

若系统找不到该应用名称，可将 `"MindStudioInsight"` 替换为应用实际的 `.app` 完整路径。恢复 `INFO` 时，完全退出后正常启动，或将上述命令的参数改为 `--rust-log-level=INFO`。

可通过应用中的“在资源管理器中显示日志”打开日志目录。在 `msinsight.log` 末尾的新启动记录中，`event="logging_initialized" level="DEBUG" source="command_line"` 表示 DEBUG 参数已生效。旧启动记录会保留，因此应检查最后一次启动后的日志。

release/default 不额外开启 DevTools。现有 `setRustLogLevel|DEBUG` 和 `setRustLogLevel|INFO` IPC 命令保留，但不提供新的界面入口；日常操作使用上述退出、重启方式。这些级别设置仅影响 Rust 进程，不改变 `profiler_server` 或 C++ 的日志级别。

日志记录白名单事件及固定枚举/数值字段；资源读取成功或失败时，额外记录应用前端静态资源目录下的 `resource_name`，例如 `index.html`、`main.7d331fa9.js`，只包含文件名。目录跳转、非前端资源路径或带异常字符的请求只记录固定值 `<redacted>`。不记录完整或部分目录路径、原始 URL、用户导入的数据文件名、原始 IPC、其他用户输入或错误正文。`backend_started` 仅表示 spawn 成功，不表示进程健康、持续存活或已退出。
