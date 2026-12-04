# Changelog — hermes-studio

记录每次代码改动：新增 (Added) / 优化 (Changed) / 修复 (Fixed)。新条目放最上面。

## [2026-12-04]
- 新增: 补齐 `/person` 助理「记忆」面板与 `shared-memory` MCP 的展示/遗忘闭环：`personMemories()` 合并查询当前助理 `owner:bot:<session>` 记忆、当前项目共享认知及全局共享记忆（与本地 Ekko SQLite 记忆并存），`forgetPersonMemory()` 支持按 `mcp:<bank>:<id>` 软删 MCP 记忆，`bot_shared_memory_write` 写入后主动推送 `personUpdated` 刷新面板；前端 `PersonMemoryPanel.vue` 展示 `MCP` 标签、scope/project/topic/agent 元信息并支持按主题/项目搜索与一键遗忘；新增单元测试 `tests/server/person-shared-memory.test.ts`（AI 改动）
- 新增: 为助理新增可用模型目录查询工具 `bot_models_list`（`catalog.ts` 新增 `listPersonAvailableModels`，支持按 profile/runtime/关键字筛选与分页，返回可用 profile、已安装执行运行时及可选模型/推理能力且不暴露任何凭据），并补全助理 8 个跨项目 PM Starter Skills（含需求澄清、任务拆解并行、异常/限流止损、交付验收对账、风险把关及模型匹配指引）（AI 改动）
- 新增: 补齐助理（Person）的「项目经理大脑 + MCP 共享记忆 + 成长/纠错技能 + 轻量工作区感知」闭环：打通 `memory-mcp-server` 主动读写（`bot_shared_memory_search` / `bot_shared_memory_write`，由宿主自动打 `owner:bot:<session>` 与 `role:owner` 标记，支持跨项目全局偏好/纠错与项目级 `decision/convention/pitfall/fact` 认知更新，并在 `deskPrompt` 中自动注入全局偏好与项目共享认知）；新增只读 `bot_workspace_peek` 让助理派单前先摸底；为助理启用独立技能目录（`HERMES_WEB_UI_HOME/person/<userId>/skills`）并预置 3 个可自我演化的 PM/复盘/认知同步 Starter Skills；收紧 `model.ts` 派单规则（按轻重分级、禁止套八股清单和擅自往用户仓库写报告文件）并使 `task-prompt.ts` 工作目录提示与任务语言对齐；补齐单元测试 `tests/server/person-pm-cognition.test.ts`（AI 改动）
- 新增: 拆出独立常驻 `hermes-studio-runner` 守护进程（由 PM2 统一守护），通过 Unix 域套接字 `/tmp/hermes-studio-runner.sock` 托管全部 Coding Agent（Pi / Codex / Claude / Grok / Cursor / OpenCode / DSH）的 PTY/RPC 运行时以及内嵌 `ekko-agent` 运行时。Studio（`hermes-studio`）降级为纯 Face（展示与控制面），重启 `pm2 restart hermes-studio` 时不再杀掉 Coding Agent 子进程或中断 Ekko 运行，启动后自动重连并按游标回放停机期间的事件缓冲；新增 `ecosystem.config.cjs`、`packages/server/src/bootstrap/studio-runner.ts` 与 `packages/server/src/modules/studio/services/runner/`（AI 改动）
- 修复: Studio 重启接回运行中的 Hermes 会话后，排队消息出队时因合成 socket 缺少 `user.id` 抛出 `Studio user is required`，且 `runQueuedItem` 的 `catch` 直接 `return` 未重置 `state.isWorking`、未发 `run.failed`，导致会话永久卡死在 `working: true` 无法继续也无法插队。改法：入队记录 `originUserId`，出队缺少 `socket.data.user.id` 时自动按 `originUserId` / 会话所有者 `bindProviderSocket` 补齐身份；且非 person 排队任务异常时必须释放 `state.isWorking`、发送 `run.failed` 并继续出队后续消息（AI 改动）
- 新增: Hermes 会话运行中支持直接「追加」补充消息（不中断当前处理）。后端 `bridge_pool.py` 的 `steer` 优先调用 Hermes 原生 `agent.redirect()`（模型阶段改写重试、工具阶段自动降级 `steer` 并通知让出），新增 `append_active_run` / `append_queued_run` socket 事件与 `run.appended` 实时回显，同时放开 `api_server` 会话的队列插队支持；前端在 `ChatInput.vue`（输入补充消息时显示「追加」按钮）和 `MessageQueueFloatPanel.vue`（排队项增加 `+` 追加按钮）提供一键追加入口，补齐 12 份多语言文案（AI 改动）
- 新增: 模型提供商支持启用/停用开关。后端在 Web UI `appConfig.disabledProviders` 持久化停用列表，新增 `PUT /api/hermes/provider-enabled`，`/api/hermes/available-models` 默认过滤已停用提供商（模型选择列表不再显示），管理页传 `includeDisabled=1` 保留展示并标注 `enabled`；前端在 `ProviderCard.vue` 增加启用开关与停用状态提示，补齐全部 12 份多语言文案与单元测试 `tests/server/provider-enabled-filter.test.ts`（AI 改动）
- 修复: 新建会话点击模型选择器为空/无反应。根因：上游合并 c6ca94285(#3355) 后 SessionModelDialog 绑定 `showSessionModelModal`，但新建会话路径 `openSessionModelPicker(null)` 仍只置位已废弃的 `showSessionModelPicker`，弹窗永远打不开；且 `sessionModelProfile` 对草稿态返回 null → `sessionModelAllGroups` 为空列表。改法：新建路径两处同时置位 `showSessionModelModal`，关闭路径三处同步清零；`sessionModelProfile` 草稿态回退到 `newChatProfile`；`update:show` 关闭时重置 `sessionModelIsDraft` 防泄漏到已有会话。ChatPanel.vue（AI 改动）

## [2026-10-08]
- 优化: 聊天侧栏 SessionListItem 改两行布局——第一行标题独占整行（不再被时间/token 挤压截断），第二行「时间 + token/成本」元信息行（session-item-meta-row）；构建部署 8648，resume 回归内网 370ms/公网 290ms 通过
- 修复: 会话详情页消息不全（state.db 快照陈旧, 2341b44+1d946d8+3fd52a0）
- 修复: 新开 desktop 会话 resume 报 'Session not found' 被吞成 resume timeout（dbc5f9a）
- 修复: 活跃会话在 studio 冻结不更新（sessionMap 缓存永不刷新, 7928a1d）
- 新增: session 链路回归脚本 resume_matrix.js（每次更新必跑）
- 新增: 项目记忆面板 + 记忆注入诊断条（03dc639）
- 优化: 会话列表时间徽章显示最后消息时间而非创建时间（460d417）
