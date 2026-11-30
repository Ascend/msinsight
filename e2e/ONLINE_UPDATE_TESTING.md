# Online Update Tests

These tests cover the shared desktop update bridge, the current Windows installer
path and Linux/macOS installation adapters. The additional InsightBot data/exit
protection was withdrawn on 2026-10-30; Bot behavior returns to the pre-feature
baseline. Shared-module or simulated GUI results do not establish a
working installer, general business-task protection, full recovery or package signing.
They follow the official `msinsight2.0` branch's CRA/Jest and Playwright entries,
not the different unified frontend runner on `master`. For the current protocol
and platform-specific recovery limits, see
[online update packaging and state](../docs/zh/development_guide/online_update_packaging.md).

## Standard Entry Integration

- The existing `modules` test entry runs Memory, Timeline, then `testFramework`.
  Framework runs with coverage, preserving the original module sequence.
- Framework's ordinary report stays under `framework/coverage/` and is included
  in the existing `build/test_unite.py` aggregation. No new report converter or
  workspace-wide test framework is introduced.
- On Windows Git Bash/MSYS/Cygwin, Linux and macOS agents, `build/llt_test.sh`
  additionally invokes the native entry for that host. The runner selects the
  Linux manifest where needed and enables `http,desktop-updater` without GUI
  dependencies. Each result belongs to its actual host/architecture, not Windows.
- The GUI spec remains in the existing smoke directory and is collected by
  `test:smoke`. `test:update` is only a selective convenience entry.

## Test Layers

| Layer | Location | Scope |
| --- | --- | --- |
| Rust UT | `updater.rs`, `updater_bridge_tests.rs`, `update_metadata_tests.rs`, cache and native worker tests | Command decoding, five-target selection, state transitions, cancellation, cache protection and file transaction rollback fixtures |
| Jest UT | `modules/framework/src/update/state.test.ts`, `useUpdateStatus.test.tsx` | Formatting, reminder storage, native event subscription and IPC commands |
| React components | `modules/framework/src/update/{UpdatePanel,UpdateNotice,Version,UpdateControls}.test.tsx` | Real components, translations, theme providers, notifications, About timeline, history selection and retries, progress and error routing |
| Release history and versions | `state.test.ts`, `platform/src/{release_history,update_metadata}_tests.rs` | Same-origin history loading, independent failures, normalization and ordering against shared `modules/framework/src/update/testing/versionCases.json` cases |
| Browser GUI | `e2e/src/tests/smoke/onlineUpdate.spec.ts` | Real Framework page and browser layout with a test-only native IPC fixture |
| Existing Bot regressions | `modules/insight_web_agent/src/test/`, `server/test/` | Baseline conversation, configuration and resource synchronization; no additional update preparation or data preservation guarantee |
| Native/installer verification | Separate isolated desktop environment | Real Wry IPC, networking, UAC, installer invocation, application exit and relaunch |

`Version.test.tsx` owns the notification/About lifecycle setup and bilingual
journeys. Component error actions stay in `UpdatePanel.test.tsx`.
`platform/src/update_test_http.rs` supplies bounded loopback HTTP fixtures for
native download and update-source tests, including fragmented request headers.
The Windows packaging tests in `build/test_windows_update_worker.py` validate PE
architecture, `resources/update-package.json` inventory generation and NSIS
template rendering for the native `msinsight-updater.exe` worker. Unix
control-command and relay fixtures reuse the same argument construction across
installation scenarios.

The first four layers cannot replace the last layer. In particular, an
`installing` event in a browser fixture does not demonstrate a successful install.

## Rust UT

Run from `platform` on Windows/macOS, or `platform/linux` on Linux:

```powershell
cargo test --no-default-features --features http,desktop-updater update -- --test-threads=1
```

The repository-root entry selects the current validation host:

```powershell
npm run test:update:native
# Test its platform guard and result handling without invoking Cargo:
node --test platform/tests/run-updater.test.cjs
```

This entry fails explicitly on unsupported hosts, Cargo failure or an empty
test result. It does not approve UAC or start an installer.

For the existing native regression tests as well:

```powershell
cargo test -- --test-threads=1
```

The updater is compiled into the desktop-native test target without enabling it in the
normal Debug runtime. The manifest parser is the same pure function used after
the production HTTPS read. Tests use inert files in uniquely created temporary
directories. They never execute an installer, elevate permissions or fetch a
production update.

The normal `build/build.py` Linux release-packaging path explicitly enables
`desktop-updater` for both x64 and ARM64. Direct Linux Cargo development builds
keep the prior defaults; the native UT runner also explicitly enables the feature.
An enabled build does not prove GTK/WebKit/OpenSSL compatibility on a target
node or successful desktop installation. See
`docs/zh/development_guide/online_update_packaging.md` for build inputs and
the platform verification checklist. There is no separate beta update channel.

Streaming and cached SHA verification use the production reader/verifier with
synthetic bytes, cancellation and IO errors. A private coordinator seam checks
verification, preparation, authorization, stop, exit and cancellation ordering.
Native `msinsight-updater` unit tests verify file transaction rollback,
obsolete-resource retirement, install mutexes and manual-cancel state handling.
The NSIS tests compile an inert installer container without executing it. No UT
calls a successful real authorization path or runs an installer.

## Jest UT and Components

Install the repository's existing module dependencies, then run from
`modules/framework`:

```powershell
npm run test:update
# Update-only report, not the complete Framework baseline:
npm run test:update:coverage
```

The module's relative test matches also avoid an existing CRA/Jest path-escaping
problem in Windows checkout paths containing `.codex`. The update-only report is
written to `framework/coverage/update/` with JSON, JSON summary, LCOV and HTML
outputs; it does not overwrite the full-module report.
Its source scope includes the update components and their native-event hook;
it is not the coverage report for the whole Agent or Framework.

The component tests use the actual update components, update hook, popover,
English/Chinese resources and dark/light themes. Only unrelated keyboard-help
content, help links and the help icon are stubbed in the Version integration
tests. Native snapshots are delivered through the actual `msinsight:update`
event, and outbound IPC commands are recorded.
Mocks are created per test. Replaced IPC, capability and media-query properties
are restored with their original descriptors; each snapshot gets its own copy
of mutable candidate data.

From `modules/insight_web_agent`, use these selective entries with the existing
declared dependencies available:

```powershell
npm run test:bot-ui
```

The existing Node tests use temporary profiles and inert configuration only.
They do not establish additional update-time Bot data protection. A dependency
resolution failure is an environment failure, not a passing skipped test.

## Browser GUI

Use the dependency versions declared in `e2e/package.json`. As with the other
repository GUI tests, the configured backend executable and Framework startup
dependencies must be available.

Run from `e2e`:

```powershell
npm run test:update
# Discover cases without running a browser:
npm run test:update -- --list --reporter=list
# Keep ordinary Playwright failure evidence:
npm run test:update -- --trace=retain-on-failure --screenshot=only-on-failure
```

The existing Playwright configuration starts or reuses Framework on port 5174
and the backend on port 9000. Use a dedicated test backend and data/log directory;
do not point this test at an in-use profiling session. Do not reuse a temporary
preview server that already injects another validation bridge. Test contexts
must be allowed to close their own WebSocket sessions between cases.

With a separately managed isolated backend and local Playwright configuration,
`MSINSIGHT_UPDATE_GUI_BACKEND_PORT` overrides the port in this suite's page URL.
It does not change which backend the repository's default configuration starts.

For independently owned frontends and a synthetic backend, the local entry
disables the default `webServer` definitions and refuses missing endpoint input:

```powershell
$env:MSINSIGHT_UPDATE_GUI_URL = 'http://127.0.0.1:<owned-framework-port>'
$env:MSINSIGHT_UPDATE_GUI_BACKEND_PORT = '<owned-synthetic-backend-port>'
$env:MSINSIGHT_UPDATE_GUI_REPORT = '<owned-evidence-directory>/gui-results.json'
npm run test:update:local
```

The local browser context grants local-network access for this loopback fixture;
production browser permissions and TLS/CORS are not changed.
The caller owns startup and shutdown of these services. Bot draft/preparation
cases were removed together with the withdrawn feature, not counted as passing.

`src/utils/onlineUpdateFixture.ts` is injected only by the GUI tests, before the
application loads. It has no production import and provides no release-build
mock switch. It records commands and publishes deterministic snapshots; it does
not download, run executables, request permissions or modify native files.

The spec injects `OnlineUpdatePage` with `test.extend`. This Page Object extends
the existing `FrameworkPage`, reusing its theme/language controls and keeping
update-specific locators and About navigation out of individual cases.

### GUI Cases

Component-level state transitions, error routing and retry flows are covered in
Jest (`modules/framework/src/update/*.test.tsx`). The Playwright smoke suite
(`e2e/src/tests/smoke/onlineUpdate.spec.ts`) focuses on real-browser integration:

1. End-to-end smoke journey: startup notice, About timeline capped at 5 versions
   (newest 4 higher versions + Current) with Latest/Current badges, right-header
   Check/Download actions, download progress, minimize, cancel, downloaded ready
   state and Later deferral.
2. Narrow 390x844 viewport layout: long release notes scrolling, reachable
   primary action within viewport bounds, no horizontal overflow, Escape closing
   and focus return to Help.
3. Real Framework theme and language controls updating the About modal, badges
   and localized buttons.
4. Remote release notes rendered as plain text without injecting executable HTML
   (`<img>`/`<script>`).
5. Browser-only host fallback (`msinsightUpdaterSupported = false`) preserving
   About without sending update IPC.

Native installation protocol is now 2 on all five targets. Native/script fixtures
cover the installation mutex, the ready handshake, preflight failure before READY
and rejection of old protocols. The former exclusive installer file lock, stale
executor identity gate and interrupted-install startup gate were removed by
decision; Windows manual repair records are exercised by native worker tests.
Windows fixtures compile an inert NSIS container and verify its generated
metadata without running it. These are not proof of real UAC, macOS activation or
full power-loss recovery.

Use Playwright `--list` for the current parameterized case count. Native snapshots
are simulated; these cases do not install or elevate.

## Evidence and Limits

Record the branch, HEAD and uncommitted source state together with commands,
exit codes and reports. Label separately:

- UT/component results;
- GUI discovery/type checking;
- actual browser GUI execution;
- native desktop execution;
- real installation and relaunch.

`--list`, TypeScript, lint, mocked worker events and component tests are not
browser or installer execution evidence. Windows results do not establish
Linux/macOS support. No automatic test should silently approve UAC or run a
production installer.

Integration changes do not themselves establish a passing full gate. Complete
Framework coverage, the official full pre-smoke workflow, full pre-commit checks
and an actual Windows CI job still require separate execution. A partial
`coverage/update/` report must not be presented as full-module coverage.
