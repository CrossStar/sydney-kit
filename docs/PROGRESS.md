# PROGRESS

## 密钥（src/secrets/，/secret 与 secret 工具）

- 目标：用户在打码输入框输入各种密钥，加密保存；agent 只拿到名称，bash 中 `$NAME` 按需注入。用户选择：按需占位符注入、主密钥放系统钥匙串。
- 决策：注入走 `tool_call` 改写 bash 命令（加取值前缀），值经一次性 token + 本地 socket 从 Pi 进程取，不出现在命令文本和会话记录里；`tool_result` 遮盖输出中的值；无法解密时 block。
- 失败过：测试里用 `spawnSync` 跑 bash 会死锁（socket 服务在同一进程），改为异步 spawn；`fetch.mjs` 加 10 秒超时，socket 服务 `unref`，避免卡住命令或 Pi。
- 已验证：真实 bash 取值、token 一次性、输出遮盖、打码输入框、WSL 下真实 DPAPI 往返。未在 Pi 实机验证 UI。

## zellij 恢复后接回 pi 会话（src/sessions/zellij-restore.ts）

- 目标：在 zellij 里照常敲 `pi`；开机后 `zellij attach -f <会话>` 恢复时，每个 pi 窗格自动回到原会话。
- 做法：session_start 把 `#<ID后8位> <会话名>` 写进窗格名（zellij 会保存恢复）；startup 时若是 zellij 恢复执行、当前为空新会话，就从窗格名解析 ID 并 switchSession。quit 时 undo-rename-pane。
- 待验证：(1) 恢复启动 vs 手动启动的区分；(2) 启动时 switchSession 的副作用；(3) pi 终端标题与窗格名谁优先；(4) 原会话已在别的窗格打开。
- 状态：实验中。

## /cd（src/sessions/cd.ts）

- 需求：用 `/cd` 改变 Pi 会话的工作目录。
- 决策：Pi 无原地改 cwd 的公开接口（`ctx.switchSession` 不暴露 cwdOverride）。做法同 Pi 处理“原目录已删除”的 fork：复制当前会话的内存条目到目标目录（或 `--session-dir`）的新文件，header cwd = 目标，`ctx.switchSession` 过去。用户选择：原文件移到回收站（`trash`，否则删除），避免两边 /resume 重复。
- 切换后旧 pi/ctx 失效：回收站操作改用 Node `execFile`，不用 `pi.exec`。只有 `withSession` 报告的新 cwd 等于目标时才删原文件；取消时删副本。
- 已完成：实现、`tests/cd.test.mjs`（真实 SessionManager）、README、CHANGELOG。
- 待做：在真实 Pi 中 /reload 后试 `/cd`（未验证）。

## 当前目标：模型与中转管理（entries/models.ts）

需求：让用户快速添加中转（provider）、选择模型。

### 已定决策
- 配置直接写 `~/.pi/agent/models.json`（Pi 原生格式），写前备份到 `~/.pi/agent/sydney-kit/backups/`，只改目标 provider。
- ~~API key 明文写入 models.json~~ → 第三版改为写入 auth.json（用户要求 edit 可直接填 key 并存 auth.json）。
- 第一版范围：
  1. `/provider add` 引导：名称 → 协议 → baseUrl → key → 自动拉取 `/models` → 多选 → 测通 → 写入 → 可选加入 enabledModels 并切换。
  2. `/provider list|sync|test|edit|remove`。
  3. `Alt+M` 快速选择器：换线路（同模型 id 的其他中转）、收藏、最近、全部；Tab 收藏。
- 不做：报错自动换线路。
- 新模型元数据：若 Pi 内置目录有同 id 模型则复制（reasoning/input/cost/contextWindow/maxTokens/thinkingLevelMap；协议一致时再复制 compat/promptCache）。
- enabledModels 通过 SettingsManager.setEnabledModels 写全局设置（Pi 自身在下次会话生效 Ctrl+P 范围）。

### 状态（已完成第一版）
- [x] src/models/{store,discovery,metadata,prefs,picker,index}.ts
- [x] entries/models.ts、config（features.models、models.*）、package.json、index.ts、entries/core 测试
- [x] tests/models.test.mjs（含 /provider add/remove/edit 流程的 mock 测试）
- [x] README、CHANGELOG
- [x] 真实中转 /models 拉取验证：shuaiapi(30)、openai 中转(31)、vm2api(36) 均成功（key 取自 auth.json）
- [ ] 在 Pi 中实际 /reload 后手动走一遍 add / Alt+M（需推送或本地 -e 加载，未做）

### 第二版：btw 风格弹窗（用户反馈原界面丑）
- 对话框串联改为单个 overlay 窗口（frame.ts：┌│├└ 边框、标题/摘要/状态/提示行；overlayOptions 宽 78%、top-center）。
- service.ts 抽出无 UI 操作；window.ts 的 ProviderWindow 以屏幕状态机实现 list/form/pick/confirm/busy；QuickWindow 用于 Alt+M。
- picker.ts 只渲染 body，由窗口加框；表单用 pi-tui Input（focused 透传以支持输入法）。
- 列表/表单/确认按内容自适应高度（最少 10 行），勾选列表用固定高度。

### 第三版：key 写入 auth.json
- src/models/auth.ts：模仿 proper-lockfile 的 `<realpath>.lock` 目录锁（30s 过期），JSON 两空格、0600；已验证与 Pi AuthStorage.modify 互斥且 Pi 能立即读到。
- add/edit 都写 auth.json；edit 写 key 时删除 models.json 的 apiKey；remove 删除 api_key 类型凭据（oauth 不动）。

### 发现
- 用户现有中转的 key 都在 auth.json（/login 写入），不在 models.json；auth.json 优先级更高。
  因此 edit 改 key 时若 auth.json 有凭据，提示改用 /login，不写 models.json；sync 用 modelRegistry.getApiKeyForProvider 取 key。
- pi-tui 的 decodePrintableKey 只解码 kitty 序列，普通字符需自行判断。

### 测试环境说明
- （已解决）ssh-agent 原先硬编码了大小写错误的 pi-subagents 路径；ssh-bg / ssh-persistent-real 等后台测试已随后台代码一起删除。

### 失败过的方案
- 无

## 紧凑输出样式（/compact-style）

- 用户要求类似 agy 的紧凑输出，可开关；选择「只用公开接口」+「命令即时切换并记住」。
- 实现：src/tools/compact-style.ts。按会话消息序列计算工具组（可见正文/思考、用户消息、非 kit 渲染的工具会分组）；组内最新已存在的组件绘制整组，其余返回 []（Pi self-render 返回空时不输出前导空行）；长组折叠中间；思考用 markdown transformer 压成一行（不能用反斜杠转义括号，`\(` 会被当成行内公式）。
- 限制：组与组、思考与工具之间仍有空行；拿不到思考耗时。
- 测试：tests/compact-style.test.mjs（真实 compact 渲染器 + 真实 AssistantMessageComponent）。
- 待做：在真实 Pi 中打开 /compact-style on 看效果（未验证）。

## 图片粘贴：OSC 5522 默认优先

- 用户要求默认走 OSC 5522。实现 src/clipboard/osc5522.ts（DECRQM 检测、type=read 列表/读取、id 回显可选、分块与大小上限、粘贴事件模式 + 一次性口令），接入 paste-image.ts：Alt+V 终端优先、失败退回平台读取；粘贴事件文字转为 bracketed paste，图片作为附件。
- 通过 ctx.ui.onTerminalInput 接收终端回复；pi-tui 在回复分段慢到时会拆成 ESC ] + 单字符，客户端按前缀累积重组。
- 模式 5522 跟随 pi-tui 的 2004l/2004h 写入开关（包装 process.stdout.write），覆盖 Ctrl+Z、外部编辑器、退出。
- 测试 tests/osc5522.test.mjs（模拟终端 + 真实 StdinBuffer）。未在真实 kitty/Ghostty 验证。

### 问题：WSL 内 ssh 会话按 Alt+V 提示缺少桥接
- 用户环境：Windows 终端（不支持 OSC 5522，DECRQM 无响应）→ ssh → 本机 WSL 2（SSH 客户端 = WSL 默认网关 172.24.224.1，无 DISPLAY，PATH 无 /mnt/c）。
- ~~按 SSH 客户端地址 = WSL 网关判断为本机登录并读 Windows 剪贴板~~：错误。用户实际从另一台 Windows 电脑登录，经本机 netsh portproxy 0.0.0.0:2222→WSL:22 转发，客户端地址同样是网关。已撤回，SSH 下一律不读宿主剪贴板。
- 用户真实路径：另一台 Windows（终端不支持 OSC 5522）→ 本机 portproxy → WSL。可行方案：那台电脑运行 clipboard-bridge + RemoteForward，或在那台电脑本地运行 Pi 并用 /remote。

## 清理：移除 pi-background-tasks 远端集成

- 原因：pi-background-tasks 已归档，后台作业由 pi-always-on 接管；sydney-kit 中为它写的远端 provider、持久化运行时部署、bg_run 拦截都不再被使用。
- 删除：src/ssh/{background,persistent-background,runtime-bootstrap}.ts、10 个相关测试、integrations/background/、demo-persistence 与 raspi 测试脚本、PERSISTENCE-DEMO.md。
- 保留：子代理执行后端（pi-subagents）、src/tools 中对 bg_* 工具名的展示摘要（不依赖该扩展，其他后台扩展也用同名工具）。
- 下一步（待用户决定）：在 pi-always-on 的 exec 中把 shell 输出落盘、加 systemd-run 内存上限，再让 sydney-kit 的 bash 走它。

## 解耦清理（用户原则：插件之间不做接口耦合）

- 移除：SSH 子代理执行后端（child-binding/child-tools、childProvider）、`/sessions` 的子会话识别（subagents:record）、子会话迁移/修复脚本、scripts/test-integrations.mjs、integrations/subagents、其他插件工具的 presenter（web/background/interactive）与 result-names。
- 改动：compact 渲染器只对 Pi 内置工具强制使用自己的样式；其他工具若自带渲染器则保留（resolver 返回 next()），并通知紧凑样式重新分组。
- 新增 AGENTS.md 写明原则。npm test 16 个脚本全部通过。
- 后续“断网不丢的远端 bash”不放进 sydney-kit，也不借用 pi-always-on：单独做成 pi-ssh 插件（独立仓库 `~/Workspace/Projects/pi-ssh`，设计见其 docs/DESIGN.md）。

## 移除 SSH 功能（由 pi-ssh 接替）

- pi-ssh 已发布（github.com/CrossStar/pi-ssh），sydney-kit 不再替换任何工具的执行，只做显示。
- 删除：`vendor/pi-ssh-remote/`、`src/ssh/`、`entries/ssh-workspace.ts`、`src/tools/write-snapshot.ts`、`deferLocalSnapshot`、`docs/SSH.md`、`scripts/preview-remote-exec.mjs`、`tests/ssh.test.mjs`；依赖 `ssh2`、`ssh-config`；配置 `features.ssh`、`diffs.maxSnapshotBytes`。
- 显示层：去掉对 `remote` 工具名的特判，以及 `sydneyShell`/`sydneyWrite`/`sydneyDiffPatch`/`sydneyNewFile` 字段；write/edit 差异只读宿主约定的 `details.patch`。
- 已接受的损失：只装 sydney-kit 时本地 `write` 不再显示修改前后对比（卡片显示"written · N 行"和内容预览）；命令卡片不再显示主机标签（主机在 pi-ssh 底栏显示）。
- `scripts/preview-write.mjs` 中的 SSH 状态示例随之过时，仅供手动查看。

## /context 命令（类似 Claude Code 的 /context）

- 新入口 `entries/context.ts`（`features.context`），实现在 `src/context/`：`analyze.ts` 纯函数估算，`view.ts` 方格图与明细，`index.ts` 注册命令与条目渲染器。
- 数据只取公开接口：`sessionManager.buildSessionProjection().messages`（重放 system 消息得到实际发送的分段与工具声明）、`getSystemPromptOptions()`（上下文文件、技能明细）、`getAllTools()` 的 `sourceInfo.path` 以 `builtin:` 开头判断内置工具、`getContextUsage()`、`getSettings().compaction` 计算压缩预留。首次请求前没有 system 消息时，拆分 `getSystemPrompt()`。
- ~~报告用 `appendEntry` + `registerEntryRenderer` 插入对话~~：约 50 行，用户需要滚动。改为 `ctx.ui.setWidget` 组件工厂（字符串数组形式会被宿主截到 10 行，组件不受限），显示在输入框上方；明细按宽度分栏（每块放到最短的一栏），按 `tui.terminal.rows - reservedRows` 逐步减少每类条目，仍超出时窄屏去掉方格图、最后截断。再次 /context 或 interactive input 时关闭，`/context all` 全部明细。旧版写入的条目仍注册渲染器以便旧会话显示。非 TUI 模式用 notify 输出纯文本。
- 颜色：Pi 主题会把多个 token 映射到同一颜色（dark 下 accent = syntaxType），按候选列表贪心挑选互不相同的颜色；不能按 theme 对象缓存（切换主题时对象不变）。测试覆盖 dark/light 两个内置主题。
- 测试：tests/context.test.mjs（真实 buildSystemPromptSections、SessionManager、estimateTokens 对照）。core.test 的全部关闭开关列表加入 `features.context`。
- 用户反馈默认明细太多：`context.detailLimit` 默认改为 0，`/context` 只显示方格图与图例，`/context all` 显示明细。
- Esc 关闭：`ctx.ui.onTerminalInput`（在焦点组件之前运行）。仅在空闲、无 overlay（`tui.hasOverlay()`）、输入框为空时 consume，避免计入双击 Esc；否则放行，保证中断/关弹窗/关补全仍有效。监听器随面板关闭移除。
- 待做：在真实 Pi 中 /reload 后执行 /context 看效果（未验证）。
