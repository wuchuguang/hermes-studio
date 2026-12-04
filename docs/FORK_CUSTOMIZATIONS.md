# Fork 定制登记表（合并上游 `upstream/main` 时必核对）

每次执行 `git merge upstream/main` 同步上游版本时，必须逐项确认以下定制未被冲掉或静默失效；发生冲突时以本清单约定为准。

## 2026-12-04 新增定制

### 1. 模型提供商启用/停用开关
- **能力**：`/hermes/models` 每个提供商卡片右上角提供启用/停用 `NSwitch`；停用后仍留在管理页方便重新启用，但在所有模型选择列表（新建会话、切换模型、侧栏等）中隐藏。状态存在 Web UI `appConfig.disabledProviders`，不改写 Hermes / Magpie 原始配置。
- **涉及文件**：
  - `packages/server/src/modules/studio/services/config/app-config.ts`（`disabledProviders`）
  - `packages/server/src/modules/studio/public/provider-config.ts`（`displayKeys`）
  - `packages/server/src/modules/hermes/controllers/models.ts`（`normalizeDisabledProviders` / `applyDisabledProviders` / `setProviderEnabled` / `?includeDisabled=1`）
  - `packages/server/src/modules/hermes/routes/models.ts`（`PUT /api/hermes/provider-enabled`）
  - `packages/client/src/api/hermes/system.ts`、`packages/client/src/stores/hermes/models.ts`、`packages/client/src/components/hermes/models/ProviderCard.vue`
  - `packages/client/src/i18n/locales/*.ts`（全部 12 份多语言）
  - `tests/server/provider-enabled-filter.test.ts`
- **合并确认点**：
  - `npx vitest run tests/server/provider-enabled-filter.test.ts` 通过；
  - `fetchAvailableModels()` 默认不带 `includeDisabled=1`，仅模型管理页传 `includeDisabled=1`。

### 2. 会话运行中补充消息「追加（Append）」
- **能力**：Hermes 会话正在处理时，输入框支持点击「追加」直接把补充消息注入当前轮（不走排队）；已排队消息也支持点 `+` 立即追加到当前轮，同时放开 `api_server` 会话的队列插队支持。
- **涉及文件**：
  - `packages/server/src/modules/hermes/services/bridge/python/bridge_pool.py`（`steer()` 优先调用 `agent.redirect()`，降级 `agent.steer()`）
  - `packages/server/src/modules/studio/sockets/chat-run.ts`（`append_active_run` / `append_queued_run` / `run.appended` / `run.append_failed` / `api_server` 放开）
  - `packages/client/src/api/studio/chat.ts`、`packages/client/src/stores/hermes/chat.ts`
  - `packages/client/src/components/hermes/chat/ChatInput.vue`、`MessageQueueFloatPanel.vue`、`MessageList.vue`
  - `packages/client/src/i18n/locales/*.ts`（全部 12 份多语言）
- **合并确认点**：
  - 上游若改动 `ChatInput.vue` 发送区或 `MessageQueueFloatPanel.vue` 操作键，确认「追加」按钮与 `+` 键保留；
  - `run.appended` / `run.append_failed` 仍在 `api/studio/chat.ts` 监听列表内。

### 3. Studio 重启接回 Bridge 会话与队列防卡死
- **能力**：Studio 重启接回正在 Agent Bridge 中运行的 Hermes 会话时，补齐合成 socket 缺失的 `user.id`，避免后续排队消息出队时抛 `Studio user is required`；同时保证任何排队任务异常必释放 `state.isWorking`、发送 `run.failed` 并继续出队。
- **涉及文件**：
  - `packages/server/src/modules/studio/contracts/runs/session.ts`（`QueuedRun.originUserId`）
  - `packages/server/src/modules/studio/sockets/chat-run.ts`（`reattachBridgeRun` 补齐用户身份 + 队列快照广播；`runQueuedItem` 补齐用户身份 + `catch` 必解锁）
- **合并确认点**：
  - 严禁回退 `runQueuedItem` 的 `catch` 直接 `return` 而不释放 `state.isWorking`。

### 4. PM2 双进程常驻 Runner 解耦（Studio 纯 Face 化）
- **能力**：将 Coding Agent（Pi / Codex / Claude / Grok / Cursor / OpenCode / DSH）PTY/RPC 运行时及内嵌 `ekko-agent` 运行时拆入独立常驻进程 `hermes-studio-runner`（Unix socket `/tmp/hermes-studio-runner.sock`），由 PM2 与 `hermes-studio` 共同守护。重启 `pm2 restart hermes-studio` 不中断任何执行中的会话，启动后自动重连并按游标回放事件。
- **涉及文件**：
  - `ecosystem.config.cjs`（PM2 双进程配置：`hermes-studio-runner` + `hermes-studio`）
  - `scripts/build-server.mjs`（同步打包 `dist/server/studio-runner.js`）
  - `packages/server/src/bootstrap/studio-runner.ts`
  - `packages/server/src/modules/studio/services/runner/protocol.ts`、`client.ts`、`packages/server/src/modules/studio/public/runner.ts`
  - `packages/server/src/modules/coding-agents/services/runtime/run-manager.ts`（`useRemoteRunner()` 代理、`listActiveSnapshots()`、`shutdown()` 保留远端会话）
  - `packages/server/src/modules/studio/services/chat-run/handle-ekko-agent-run.ts`（远端委派 `ekko.run` / `ekko.abort` / `ekko.requestBoundaryInterrupt`）
  - `packages/server/src/bootstrap/http.ts`、`packages/server/src/bootstrap/lifecycle.ts`
- **合并确认点**：
  - `npm run build` 必须产出 `dist/server/studio-runner.js`；
  - `lifecycle.ts` 关机时不得在 `studioRunnerClient.isConnected()` 为真时杀掉 Coding Agent 或关闭远端 Ekko；
  - 合并升级后执行 `pm2 ls` 确认 `hermes-studio` 与 `hermes-studio-runner` 均处于 `online`。

## 关联外部环境配置（仓库外，升级 `hermes-agent` 时核对）
- **Hermes 原生共享记忆插件**：`~/.hermes/plugins/shared-memory/{plugin.yaml,__init__.py}`（软链到全部 13 个 `~/.hermes/profiles/*/plugins/shared-memory`），14 份 `config.yaml` 均为 `memory_enabled: false`、`user_profile_enabled: false`、`memory.provider: shared-memory`，同时保留 `mcp_servers.shared-memory` 供 Studio / Pi / 子 Pi / 其他 Agent 共用 `~/.hermes/mcp-shared-memory/banks/*.db`。
