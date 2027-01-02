# Changelog

## Unreleased

- 输入框光标：默认改由终端绘制（`appearance.cursor.mode: 'terminal'`）。插件为本会话打开 Pi 的硬件光标（每次渲染时确认，`/reload` 后也生效，不改 settings.json），并用 DECSCUSR 请求闪烁方块，退出时恢复；Tern 等终端的光标效果（圆角方块、淡入淡出闪烁、滑动）因此可用，输入法候选框也对准光标。默认不设颜色，保持反色；`color` 填 `#rrggbb` 时用 OSC 12 设置光标色并在退出时恢复。`mode: 'drawn'` 为插件自绘的方块：`color` 可为 `#rrggbb` 或主题色名（空为反色），闪烁由插件重绘（每 `blinkMs` 切换，输入时常亮，`blinkIdleMs` 无输入或编辑器不再显示时停止）。
- 新增密钥（新入口 `entries/secrets.ts`，开关 `features.secrets`，配置 `secrets.tokenTtlMs`，实现 `src/secrets/`）：`/secret set|list|rm` 与 agent 工具 `secret`（`list` 只给名称，`request` 弹出打码输入框请用户输入）。值用 AES-256-GCM 加密存于 `sydney-kit/secrets.json`，主密钥在系统钥匙串（Windows/WSL 用 DPAPI，macOS 钥匙串，Linux `secret-tool`，否则 600 文件）。bash 命令引用 `$NAME` 时，`tool_call` 在命令前加取值代码，凭一次性 token 经本地 socket 从 Pi 进程取值并导出，只作用于这一条命令；`tool_result` 把输出中出现的值替换为 `[secret:NAME]`。无法解密时阻止命令并说明原因。
- 图片粘贴：SSH 环境变量已过时（zellij、tmux 服务端由早先的 SSH 登录启动，连接早已断开，之后从本机终端连入）时按本机处理。按 `SSH_CONNECTION` 的端口在 `/proc/net/tcp`、`/proc/net/tcp6` 中查找仍建立的连接，查不到即视为本机；无法判断时仍按 SSH 处理。WSL 中因此能读取 WSLg 和 Windows 剪贴板，缺少 `WAYLAND_DISPLAY` 时使用 `$XDG_RUNTIME_DIR/wayland-0` 或 `/mnt/wslg/runtime-dir/wayland-0`。连接仍在的 SSH 行为不变。
- 新增 `/cd <目录>`（`src/sessions/cd.ts`，开关 `features.cd`，配置 `cd.completionLimit`）：把当前会话移到另一个工作目录。Pi 没有修改运行中会话目录的接口，因此复制全部条目到目标目录的新会话文件（会话头 `cwd` 为目标目录，`parentSession` 指向原文件）并切换过去，原文件移到回收站。参数补全子目录，支持 `~` 和相对路径；内存会话不能切换；被其他扩展取消时删除副本、保留原会话。
- 新增 `/context`（新入口 `entries/context.ts`，开关 `features.context`，配置 `context`）：以方格图和明细显示上下文占用，分为系统提示词、内置工具、扩展工具、上下文文件、技能和消息，并显示空闲与自动压缩预留。面板显示在输入框上方（widget），按终端宽度分栏、按高度减少条目，不需要滚动；按 Esc、再次执行或发送消息时关闭，默认只显示方格图和类别合计，`/context all` 显示明细（`context.detailLimit` 可让默认视图也列出每类前几项）。不写入会话，不发送给模型。
- 新增临时会话（改编自 pi-ephemeral，MIT，许可证见 `vendor/pi-ephemeral-LICENSE.txt`）：`/ephemeral` 或 `Alt+E` 切换，退出或离开该会话时删除会话文件；`/reload` 不删除（原插件会删）；只删除会话目录内的 `.jsonl`。开关 `features.ephemeral`，配置 `ephemeral.shortcut`、`ephemeral.indicator`。
- 移除 SSH 远程工作区（`/remote`、`entries/ssh-workspace.ts`、`vendor/pi-ssh-remote`、`src/ssh`、`docs/SSH.md`），由独立插件 [pi-ssh](https://github.com/CrossStar/pi-ssh) 接替。同时移除本地 `write` 差异快照（`src/tools/write-snapshot.ts`），sydney-kit 不再替换任何工具的执行；`write`/`edit` 差异只来自宿主约定的 `details.patch`。移除配置 `features.ssh`、`diffs.maxSnapshotBytes` 与依赖 `ssh2`、`ssh-config`。
- 解耦：sydney-kit 不再实现或调用其他插件的接口（新增 `AGENTS.md` 记录该原则）。
  - 移除 SSH 子代理执行后端（pi-subagents 的 `subagents:execution-backend:v1`）；`/remote` 下启动的子代理不再在远端执行。
  - `/sessions` 不再读取 `subagents:record` 识别和隐藏子会话，列表只来自 Pi 自己的会话目录；移除子会话离线迁移与修复脚本。
  - 工具摘要只针对 Pi 内置工具；网页、后台任务、提问、并行、Fusion 等其他插件的工具不再按名称解析，有自己渲染器的保留原渲染器，否则显示通用一行摘要。紧凑样式中，带自有渲染器的外部工具会把工具组分开。
  - 移除 `compact.webPreviewLines`、`taskPreviewLines`、`logPreviewLines`、`nameCacheEntries` 配置项。
- 移除为已归档的 pi-background-tasks 提供远端执行的代码：`src/ssh/background.ts`、`persistent-background.ts`、`runtime-bootstrap.ts`，SSH 扩展里的后台 provider、`bg_run` 拦截和就绪事件，`integrations/background/`、持久化演示与 raspi 测试脚本，以及对应测试。`scripts/test-integrations.mjs` 只再联动 pi-subagents。`tests/ssh-agent.test.mjs` 改为按同级目录定位 pi-subagents（原硬编码路径大小写错误）。工具摘要仍识别 `bg_*` 等工具名，供其他扩展使用。
- 检测不到 OSC 5522 时，桥接提示会说明原因。撤回「从本机 Windows ssh 进 WSL 时读取 Windows 剪贴板」：经 netsh portproxy 转发的其他电脑也显示为 WSL 网关地址，会读到错误的剪贴板。WSL 中找不到 powershell.exe 时按 /mnt/c 下的绝对路径调用。
- 图片粘贴默认优先使用 kitty 剪贴板协议（OSC 5522）：终端支持时通过终端读取本地剪贴板（SSH 下无需桥接），并接管终端粘贴键以粘贴图片；不支持的终端自动退回原有读取方式。
- 新增可选的紧凑输出样式（`/compact-style on|off`，默认关闭）：连续工具调用合并成紧贴的一组，每个工具一行、长组折叠中间；思考块压成一行。只使用公开扩展接口。
- API Key 改为写入 auth.json（与 /login 相同，使用 Pi 兼容的文件锁）：添加和编辑都可直接填写 key，编辑时会移除 models.json 中残留的 apiKey；删除中转时一并删除其 key。
- `/provider` 与 `Alt+M` 改为 btw 风格的弹出窗口：列表、详情、表单、模型勾选、确认和进度都在同一窗口内完成；测试结果实时显示在详情区。
- 新增第四个入口 `entries/models.ts`：`/provider add` 引导添加中转并自动拉取模型列表、复制内置元数据、测通；`/provider list|sync|test|edit|remove` 管理 models.json（写前自动备份）；`Alt+M` 快速切换模型，支持同模型换中转、收藏和最近使用。

## 0.2.0

- 默认拆分为 interface、tool-view、ssh-workspace 三个独立入口，保留旧组合入口供显式加载。
- 远端子代理改用 CrossStar/pi-subagents v0.24.0 的原生 execution-backend 接口，移除旧源码补丁安装流程。
- 对接 CrossStar/pi-background-tasks v2.8.0 原生后台接口，加入 SSH 运行时部署、持久化任务与重连恢复；保留旧原生提供方的连接期兼容路径。此版本不承诺主机 reboot 或服务 restart 后恢复。
- 修复远端运行时、任务及凭据文件的私有权限与原子安装处理，补充 readiness 和持久化回归测试。
- 新增持久化演示脚本与演示文档，以及集成测试入口。默认套件不包含历史 ssh-bg-live 手动脚本或真实远端破坏性恢复测试。


- 修复用户历史消息分割线被列表、引用或表格吞入后缩进、折行的问题；分割线使用独立 Markdown 块，并在显示层闭合未完成的代码围栏。原始消息保持不变。

- 移除内置 LaTeX 渲染、公式专用启动入口和宿主补丁，以及对应依赖与测试。公式显示改由用户单独安装的 Fadouse/pi-math 提供；删除 `features.latex` 配置。

- 剪贴板图片粘贴支持 macOS（Pi 自带原生模块）、Linux（wl-paste / xclip）和 WSL，不再仅限 Windows；支持文件管理器复制的图片文件。BMP/TIFF 改用 SDK 的 `convertToPng` 转换，删除 `image-to-png.ps1`。
- 通过 SSH 粘贴本地剪贴板图片：本地运行 `npm run clipboard-bridge`，配合 `RemoteForward /tmp/sydney-kit-%r.sock 127.0.0.1:7395`。新增配置 `pasteImage.bridgePort` / `bridgeSocket` / `bridgeTimeoutMs`。
- 图片粘贴测试改用纯 JS 生成的样本，可在非 Windows 平台运行；删除 `verify-image-fixtures.ps1`。
- **归档宿主补丁，不再默认执行**：代码块钩子、上下文压缩卡片和 Tern 图片补丁连同代码块渲染器移至 `archive/host-patches/`，插件不再修改 Pi 安装目录。原因：Pi 1.3.0 的 `pi` 命令运行 `dist/bundle`，补丁修改的未打包文件不会被加载，补丁实际上没有生效且没有提示。
  - **配置变更**：删除 `features.codeblock`、`codeblockPatch`、`ternImagePatch`、`compactionCard` 以及 `codeblocks`、`hostPatches`；删除 `npm run patch:status`。
  - 助手回复中的代码块改由 Pi 自带渲染器显示；diff 的 Shiki 高亮不受影响。
  - 已应用的补丁不会自动撤销，可用归档目录中的脚本手动 revert。
- 重设计聊天历史压缩卡片：单行折叠、主题语义色、精确压缩前 token 数和可读摘要；保留宿主展开行为及窄终端宽度边界。
- 增加 Pi 1.3.0 可逆宿主补丁、渲染与补丁回归测试及重启说明。
- 架构整理（渲染输出、补丁产物与备份格式不变）：
  - 三份宿主补丁共用 `patches/engine.mjs` 与 `src/host/host-patches.ts`；支持版本集中在 `src/host/version.mjs`。
  - **配置变更**：`codeblockPatch` / `ternImagePatch` / `compactionCardPatch` 合并为 `hostPatches`；`codeblocks.patchVersion` 与 `compact` 中的内部正则移出配置。
  - `npm run patch:status` 增加压缩卡片补丁。
  - diff 拆为模型与视图（`src/rendering/diff/`），write 快照移至 `src/tools/write-snapshot.ts`。
  - 输入框由 `src/ui/editor.ts` 统一组装，不再依赖事件注册顺序。
  - 工具输出按类别拆分为 presenters，工具名集中在 `catalog.ts`。
  - 修正 README 中的补丁数量、`compactionCard` 开关，删除不存在的 `themeConfig` 说明。

## 0.1.0

- 首次发布到 CrossStar/sydney-kit，支持通过 Pi 的 Git 包安装命令加载。

- 功能代码按 UI、工具输出、渲染、剪贴板、宿主维护归类到 src。
- 独立测试迁入 tests，集中宿主 SDK 与项目路径解析。
- 固定旧状态栏和主题测试样本，移除测试对维护者配置文件的依赖。
- 文档移入 docs，历史迁移记录放入 docs/archive。
- 增加统一测试、补丁状态检查和源码 ZIP 打包命令。
- 宿主默认路径改为基于当前用户目录，并支持 SYDNEY_KIT_PI_ROOT。
- 保留根入口、配置开关、现有补丁格式与静默维护行为。
