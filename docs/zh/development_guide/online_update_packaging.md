# 在线更新：当前实现、出包与验收

> 当前基线：`dev-msinsight2.0-online-upgrade`（2026-11-26 核对）。
> 文中源码路径均相对仓库根目录。
> 真实五目标安装、UAC 和签名验收结果应随对应构建单独记录。

当前限制与恢复路径见第 6 节。

## 1. 信任模型与更新源

2026-11-03 决策后，客户端只信任：

1. **HTTPS 更新源**。构建可用 `MSINSIGHT_UPDATE_MANIFEST_URL` 指定入口，未指定时取 `updater.rs` 中的回退地址。出包前须核对实际地址及归属；源码回退值不是正式源审批记录。编译期默认地址为空、测试或 Debug 构建时，可用同名运行时变量覆盖。
2. **HTTPS 传输**：清单、历史、安装包均使用 `https`；一般下载重定向最多 5 跳，不得降级。GitCode Latest API 请求不跟随重定向，解析后的附件是独立的清单请求。
3. **SHA-256 + 文件大小**：下载流式校验、安装前复验、提权/执行前复验；尺寸与 `Content-Length` 交叉校验。
4. **GitCode Latest 发布入口支持**：更新源支持直接配置 GitCode Latest API（如 `https://api.gitcode.com/api/v5/repos/{owner}/{repo}/releases/latest?type=latest`），客户端自动解析同名 `update-meta.json` 附件（同时兼容旧命名 `updatemeta.json`），支持动态跟进最新正式版发布。

客户端不校验 Ed25519 清单签名或 Windows Authenticode 发布者指纹。更新源是发行内容的信任入口，哈希只验证完整性；安装时仍有各平台的包内身份、布局或系统安全检查。

清单和历史文件各限 256 KiB，GitCode API 响应限 1 MiB。`historyUrl` 以实际清单 URL 解析、必须同源；清单地址以 `/download` 结尾时需用同源绝对 URL。
示例：`platform/bundle/update-meta.multiplatform.example.json`、`platform/bundle/history.example.json`；示例中的域名、大小、摘要不可用于真实安装。

### 1.1 GitCode Release 发布清单核对

在 GitCode 创建 Release 时，需核对以下事项：

1. **正式发布**：确保 API 返回 `release_status=latest` 和 `prerelease=false`，并核对 tag 与附件清单版本，客户端不替发布方校对两者；
2. **附件清单**：必须上传包含五目标包 SHA-256、大小与下载地址的 `update-meta.json` 附件（旧命名 `updatemeta.json` 亦保持兼容）；
3. **同名附件唯一性**：同一个 Release 下不得存在重复同名的 `update-meta.json`（若同时存在 `update-meta.json` 与 `updatemeta.json`，优先选用 `update-meta.json`）；
4. **历史版本（可选）**：如需支持查看历史版本，可配置 `historyUrl` 并在对应 Release 或同源地址提供 `history.json`。

## 2. 构建与打包

### 2.1 入口

- 构建：`build/build.py`；桌面更新 feature 为 `desktop-updater`。
- 五目标：`windows-x64`（NSIS）、`linux-x64` / `linux-arm64`（zip）、`macos-x64` / `macos-arm64`（DMG）。
- 产品版本来自现有构建入口与 `modules/framework/src/version_info.json`；不要只改包名或清单版本。

### 2.2 Windows

- `platform/Cargo.toml` 定义 `msinsight-updater.exe`，由 `build/build.py` 随包放入安装根目录并纳入包内文件哈希清单。最终大小以实际工件为准。
- `build/windows_update_worker.py` 在最终组装产物上检查主程序、服务端与 `msinsight-updater.exe` 的 PE 架构，计算完整 `files` 哈希清单并回写 `resources/update-package.json`，随后将载荷体积 `{update_payload_size}` 渲染至 NSIS 模板。
- NSIS 安装包采用**单一安装包双模式**（`RequestExecutionLevel user` + `SetShellVarContext current/all` + `SHCTX`）：普通企业用户默认安装至 `%LOCALAPPDATA%\Programs\MindStudio Insight`（`HKCU`、免 UAC）；管理员安装或检测到存量 `HKLM` 安装时走 `Program Files` / 原目录（`HKLM`、按需提权）。
- 原有 Authenticode 签名（`build/sign_windows.py`）在配置了签名环境时仍会执行；客户端**不再校验**发布者。
- 在线 `/AU` 分支直接执行内置 `msinsight-updater.exe worker --from-env`；手动完整安装在修复记录钩子中同样调用该原生 worker，仍走 NSIS 的手动复制流程。安装互斥按作用域区分用户与机器安装。

### 2.3 Linux / macOS

- Linux：zip；`resources/update-package.json` 含 `managedResources`（仅 `resources/**`）。按手动卸载重装的范围替换整个 `resources`，不合并目录内手工修改的文件。
- macOS：DMG；包内 `Contents/Resources/update-package.json`；保留 `codesign`、TeamIdentifier 一致性、`spctl` 系统检查。
- `stamp_unix_executable` 写入的 `executableSha256` 当前没有消费方，属于遗留字段。

### 2.4 A/B 版本

- A/B 必须是可解析、可比较的数字版本，且 **A 必须高于目标机器已安装版本**；降级会被拒绝。
- 若目标机器已装 `26.0.7`，`26.0.1/26.0.2` 不能作为 A/B；应使用 `26.0.8/26.0.9` 或更高。
- 两包指向同一份已检查提交，分别记录 run_id、实际检出和产品版本。

## 3. 客户端流程

### 3.1 检查与历史

- 启动自动检查一次（`startup`），用户手动检查为 `manual`；检查中/下载中不重复启动。
- 检查前串行撤销旧的磁盘授权记录。检查成功，或确认为瞬时离线且本地包仍匹配时，重新保存授权，不设有效期。如果检查被中断且记录未能恢复，需要重新检查。401 和持续的非限流 403 是拒绝访问，不作为断网放行。
- 检查中断或尚无确认结果时，重启不会仅因授权记录缺失而删除该次更新的完整包或下载片段。重新确认同一候选后，可复验完整包或从原偏移续传；文件本身不能恢复安装授权。明确撤回后清理未被占用的相应缓存。
- 清单解析：`schemaVersion`、`productId`、`channel=stable`、非草稿/预览、目标包 `type=full`、`installerProtocol=2`、os/arch/format/fileName 匹配。
- 历史按需读取，不下载安装包；失败不影响当前更新状态。

### 3.2 下载与网络传输

- **代理与证书**：支持环境代理与 Windows、macOS 系统代理探测；TLS 使用平台证书信任。日志不写代理凭据。代理行为以 `update_proxy.rs` 为准。
- **空间预检**：下载前检查缓存盘可用空间，需求为包大小加 64 MiB 余量；安装时另查暂存和安装目标空间。
  Windows 创建 `online-stage` 前，通过已存在的 NSIS 临时目录 `$PLUGINSDIR` 查询暂存盘。暂存盘空间不足或无法查询时均停止解包，保留已下载的安装包，提示用户清理对应临时盘或检查目录权限。
- **HTTP Range 断点续传**：支持 `206 Partial Content` 增量断点续传；遇到 Range 起始偏移不匹配或损坏时自动清理并优雅回退全量下载。
- **瞬时网络故障重试**：下载最多 3 次尝试（含首试）；网络失败后等待 1 秒、2 秒，可继续使用有效的部分文件，等待期间可取消。
- **进度与缓存保护**：下载到用户缓存 `update/`，流式计算 SHA-256；200 ms 节流上报进度。同一包的续传、校验和发布由跨进程锁串行执行，等待锁时可取消。校验通过后进入 `Stage::Downloaded`（就绪待重启）。

### 3.3 Windows 在线安装

1. 应用完成下载与哈希校验后，创建 commit 预留文件，将 `msinsight-updater.exe` 暂存至系统临时目录（`%TEMP%\msinsight-update-relay\`，严格位于安装目录外）并写入 `relay-plan.json`，以普通用户启动原生 `msinsight-updater.exe relay`。
2. `relay` 持有安装包的只读共享文件句柄（`FILE_SHARE_READ`）跨过 SHA-256/大小复验直到拉起安装器（防止校验后替换窗口）；失败输出 `TRUST_FAILED`。
3. `detect_install_scope` 依次校验 `HKCU`（32 位视图）与 `HKLM`（32 位视图）登记的 `InstallPath` 与当前目录一致；均不匹配则拦截 `LOCATION`。
4. **按安装作用域授权**：用户级安装仅以当前用户更新；目录不可写则保留下载包，在退出前提示恢复当前账户权限。机器级安装按需请求 UAC，不改变安装作用域。
   机器级安装在解包前创建专用暂存目录，创建时设置不继承父目录的 DACL，仅管理员和 SYSTEM 可写。普通用户安装不要求 UAC。
5. `check-space` 创建暂存目录、检查空间，不发送 `READY`。NSIS 暂存载荷和卸载器；Worker 核对协议 2 身份、目标版本、文件清单、尺寸及摘要，并检查目标路径冲突和关键登记后才写入 `prepared`。替换文件时复核目标，提交前确认其他窗口没有撤销安装资格。
6. `relay` 观察到 `prepared` 后写 `.ready`，应用提交 commit 并退出。`worker` 等待相关进程退出后写入 `phase=mutating`，同卷重命名备份旧文件，并在各目标文件所在目录创建继承目录权限的临时文件，再原子切换到正式文件名。入口主程序最后切换。文件替换和退休规则如下：
   - 仅内置知识库 `resources/profiler/server/insight_web_agent/rag-data` 和内置 Skill 源目录 `resources/profiler/server/insight_web_agent/skills` 整目录换新。
   - 安装目录下的 `config` 和 `.mindstudio_insight/agent-workspace/.agents/skills` 逐文件覆盖同名预置文件，保留用户添加的文件。新版不再提供的旧版文件无论是否修改过，都不退休。
   - 其余受管文件按清单更新。新版不再提供的文件仅在哈希与旧 `resources/update-package.json` 记录一致时退休。
7. 文件和卸载器保留备份，更新并回读关键版本登记、持久化完成状态后才提交。登记失败时尝试恢复旧版本和文件，无法完整回退则提示用可信整包修复；仅应用列表展示信息未刷新不回滚。
   提交后用文件系统 API 清理本次事务的备份，不调用命令解释器。清理未完成会提示并记录，不把已经成功的安装回滚。

交接前失败由仍在运行的应用提示；交接后由 relay 记录并提示相关失败，不自动重试安装。不要将安装器锁或失败状态当成启动门禁。

### 3.4 Windows 手动安装 / 修复

- 手动安装时若当前未提权但检测到存量 `HKLM` 安装（且无 `HKCU` 安装），弹窗引导以管理员身份原地升级；卸载 `HKLM` 安装时 `un.onInit` 自动提权并清理 `HKLM` 项，卸载 `HKCU` 安装则全程免 UAC。
- NSIS 手动分支在复制前若检测到 `<target>\.msinsight-update\*.*`，调用内置 `msinsight-updater.exe worker --from-env` 记录 `manual-start` / `manual-mutate` / `repair-complete` / `manual-failed` / `manual-cancelled` 状态。
- NSIS 手动覆盖安装与在线更新对上述四个目录的处理一致：先移除旧的内置知识库和内置 Skill 源目录，再复制新版内容；`config` 和工作区 `.agents/skills` 只覆盖同名预置文件，保留额外文件和新版不再提供的旧文件。

### 3.5 Linux

1. 包内身份清单校验；校验 `resources/update-package.json` 的 `managedResources`。
2. 需要提权时通过 `pkexec` 执行 worker；否则普通用户执行。
3. 在同一文件锁下：复制安装包/元数据到安装目录内临时目录 → 旧入口二次校验 `--msinsight-verify-update` → 解压/身份/架构/布局检查 → 切换 `resources/`、写入随包预置 Skill、替换主程序。
4. 写结果状态，由原 relay 重新打开应用；写入前失败记录 `failed`，可能已有写入时记录 `needsRepair`。不提供目录级回滚。

Linux 在线更新整体替换 `resources/`。安装目录下的 `.mindstudio_insight/agent-workspace/.agents/skills` 与 Windows 一样，只覆盖同名预置文件，保留用户添加的文件和新版不再提供的旧文件，不从包内导入其他工作区或账户数据。macOS 仍整体替换 `.app`，不操作包外的账户数据。

在 Windows 和 Linux 上，更新后重启 InsightBot 时，程序会通过 `workspaceSkillSync.mjs` 按目录名同步内置 Skill。如果工作区中的同名目录与内置 Skill 内容不同，InsightBot 会整体替换该目录，包括其中额外添加的文件。

`run_locked` 接受 `needsRepair` 状态，可用合法候选包再次覆盖安装。
旧的 `--msinsight-verify-repair` 入口保持禁用，返回 1。

### 3.6 macOS

1. 挂载 DMG、校验包内身份及候选签名，执行 `codesign --verify --deep --strict` 和 `spctl`。能够读取旧应用发布者时，校对 TeamIdentifier。
2. `ditto` 复制到同卷临时目录，再用 `mv` 交换 `.app`；失败时尝试恢复旧 `.app`。
3. 提权通过 `osascript` 的管理员授权；完成后由原 relay 请求打开应用。启动请求成功不等于业务启动验收。

**签名预期与开发期放宽**：

- **正式发布版**需完成 Apple 签名与系统安全验收，候选应用须具备 TeamIdentifier 并通过 `spctl --assess`。
- **开发验证期**通过 `MSINSIGHT_UPDATE_ALLOW_TEST_SIGNATURE=1` 或 `MSINSIGHT_UPDATE_SKIP_GATEKEEPER=1` 显式允许测试签名及 Gatekeeper 检查放宽。能够读取旧应用发布者时仍须匹配。

### 3.7 取消与退出边界

- 下载中可取消，也可以关闭“关于”让下载继续。关闭应用与关闭“关于”不同；异常退出可能留下部分文件，由后续缓存处理。
- 准备/安装中关闭窗口会转为取消请求；已 commit 后无法再停止安装。
- macOS 应用在本地准备阶段收到取消请求后，会等待当前操作结束并卸载 DMG，再清理暂存目录。卸载失败时保留挂载点并提示失败，不当作取消成功。
- 从 DMG 启动不影响正常使用。点击“重启并安装”时，若当前副本位于已挂载的磁盘映像，更新器提示退出、将 App 拖入“应用程序”并从那里重新打开；外置卷或 App Translocation 使用独立的位置提示。
- macOS 更新时如有同一安装目录下的其他实例或额外 `profiler_server`，界面提示先保存分析并关闭其他实例，可在“活动监视器”中检查残留进程。关闭占用后可重试安装，不必重新下载；安装器不会终止这些进程。
- 下载完成后进入就绪态，用户选择重启安装。应用在安装器 ready 且 commit 后退出，用户应提前保存工作。

## 4. 日志与诊断

- 统一日志：`<cache>/upgrade-logs/upgrade.log`（纯文本 logfmt 格式，记录应用侧 `updater`、协调进程 `relay` 与执行器 `worker` 事件），1 MiB 轮转（`upgrade.1.log` ~ `upgrade.3.log`、最多保留 4 个文件）、30 天清理；字段白名单，不写 URL/正文。
- `logsAvailable=false` 时更新面板显示诊断日志不可用提示。

## 5. 测试与验证

```sh
# Rust 原生更新单测（含 msinsight-updater 事务单测）
npm run test:update:native

# 前端 update 单测
cd modules/framework && pnpm test:update

# 构建与 Windows 清单/PE 校验测试
python -m pytest build/test_online_update_packaging.py build/test_windows_update_worker.py -q

# 安装器/NSIS 编译与入口测试
npm run test:update:installer

# Linux/macOS 安装器夹具（Windows 上需在 WSL/真实 Linux 运行）
cd platform && python3 -m unittest tests.test_unix_installer
```

验证记录应注明代码提交、工作树改动、平台、命令、退出码和跳过项。
真实 Windows A/B/UAC、Linux 桌面提权、macOS 签名与激活、断电恢复需对应平台的实包验证。

## 6. 当前限制与恢复路径

| 限制 | 处理方式 |
| --- | --- |
| Windows 回退仅覆盖原生文件替换事务中的可恢复失败 | 回退失败、替换中断或结果未知时使用可信完整包修复，不依赖自动重启 |
| Linux 不做完整回滚，macOS 仅尝试恢复失败的 `.app` 切换 | 分平台记录故障和恢复结果；最终运行版本必须在目标机核对 |
| 旧签名协议客户端、Windows ARM64 或不支持的布局 | 旧客户端用可信完整包建立新基线；不对未支持的目标发布在线更新 |
| 同名默认资源可能覆盖旧内容；没有额外的 InsightBot 数据保护 | 保存工作并备份重要内容；不要把受管退役文件的保护规则当成用户数据迁移 |
| 安装准备与完成等待不是同一超时 | 按各平台 relay、worker 和应用侧等待的阶段分析日志；不承诺统一的 900 秒替换时限 |

## 7. 出包与验收清单

1. 在干净检出上构建，记录基线提交、构建参数和实际更新源。
2. 构建 A（高于目标机已装版本），手动安装或通过可信渠道分发。
3. 准备 B：五目标清单含 `type=full`、`os`、`arch`、`format`、`fileName`、`sizeBytes`、`sha256` 和 `installerProtocol=2`；以最终分发文件核对大小与摘要。
4. 旧客户端不在本轮范围；新基线使用完整安装包分发，避免依赖旧客户端升级链。
5. A 内检查更新 → 下载 → 授权 → 安装 → 重启；核对运行版本、业务启动和日志。Windows 验证 `HKCU` 普通账号免 UAC，以及 `HKLM` 使用另一管理员账号授权后原桌面用户能启动。
6. 故障演练：断网、两个实例同时下载同一包、macOS 挂载 DMG 后取消、错误哈希、目录占用、磁盘不足、安装中断；记录恢复路径。
7. 记录实际工件大小/SHA-256、run_id、分支/提交、测试证据；未实测不写“已通过”。
