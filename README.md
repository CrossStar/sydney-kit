# Sydney Kit

为 [Pi Coding Agent](https://github.com/earendil-works/pi) 提供紧凑工具输出、带语法高亮的文件差异预览、自定义输入框和图片粘贴的界面扩展。

目前主要在 **Windows + Pi 1.3.0** 上使用和验证。各项功能可单独开启或关闭。

## 功能

公式渲染可单独安装 [Fadouse/pi-math](https://github.com/Fadouse/pi-math)；sydney-kit 不再内置 LaTeX 渲染或公式宿主补丁。

| 功能 | 使用体验 |
| --- | --- |
| 紧凑工具输出 | 用状态图标、工具名和摘要展示调用结果，展开后查看完整输出。 |
| 文件差异预览 | edit / write 显示行号和单词级改动，默认上下排列，也可切换双栏。 |
| 输入框与运行状态 | 圆角边框、`❯` 提示符、由终端绘制的闪烁光标（在 Tern 里可用圆角方块、淡入淡出闪烁和滑动，见 `appearance.cursor`），以及跟随实际事件变化的工作状态。 |
| 用户消息分隔 | 用细线区分消息，不添加时间戳，保留原始正文。 |
| 状态栏 | 查看模型、思考等级、上下文使用量、当前路径和 Git 分支等信息。 |
| 图片粘贴 | 按 `Alt+V` 添加真实图片附件，支持连续粘贴多张和整段删除图片占位。终端支持 kitty 剪贴板协议（OSC 5522，如 kitty、较新的 Ghostty）时默认通过终端读取本地剪贴板，SSH 下也无需额外配置，终端自己的粘贴键也能粘贴图片；其他终端按平台读取（Windows、macOS、Linux），SSH 下可用剪贴板桥接。 |
| 紧凑输出样式（可选） | `/compact-style on` 后，连续的工具调用合并成紧贴的一组，每个工具一行，过长的组折叠中间部分；思考块压成一行 `○ Thought (…)`。默认关闭。 |
| 切换工作目录 | `/cd <目录>` 把当前会话移到另一个目录继续，历史、模型和分支都保留；参数支持 Tab 补全子目录、`..` 和 `~`。 |
| 上下文用量 | `/context` 在输入框上方显示上下文由哪些部分占用：系统提示词、内置工具、扩展工具、上下文文件、技能和消息，用方格图和数字列出，`/context all` 再按文件、技能、工具和消息类型分栏细分。 |
| 密钥 | `/secret set NAME` 在打码输入框里输入 API key、token、密码，加密保存；agent 只看到名称，在 bash 命令里写 `$NAME` 即可使用，输出中出现的值会被遮盖。agent 需要新密钥时会弹出同样的输入框，不必把密钥贴进对话。 |
| 中转与模型切换 | `/provider` 弹出中转管理窗口：添加时自动拉取模型列表，并可同步、测通、编辑；`Alt+M` 弹出切换窗口，同一模型一键换中转。 |

sydney-kit 不实现其他插件的接口，也不解析其他插件的工具输出：其他插件的工具保留各自的渲染器，没有渲染器时使用通用的一行摘要。

插件不修改 Pi 安装目录中的任何文件。早期版本的代码块样式、上下文压缩卡片和 Tern 图片补丁需要修改 Pi 安装文件，已归档到 [archive/host-patches](archive/host-patches/README.md)，不再默认执行。

## 下载与安装

### 使用 Pi 安装（推荐）

```powershell
pi install git:github.com/CrossStar/sydney-kit
```

也可以使用完整仓库地址：

```powershell
pi install https://github.com/CrossStar/sydney-kit.git
```

Pi 会克隆仓库、安装运行依赖并登记扩展入口，不需要手动复制文件或运行 `npm ci`。安装后在 Pi 中执行 `/reload`，或重新启动 Pi。

如果此前已经手动安装过本插件，请先通过 `pi config` 停用旧副本，避免同一功能被注册两次。

更新插件：

```powershell
pi update git:github.com/CrossStar/sydney-kit
```

仅运行 `pi update` 会更新 Pi 本身。修改过插件配置时，更新前请保存自己的设置。

### 手动下载与安装

从 [GitHub Releases](https://github.com/CrossStar/sydney-kit/releases/latest) 下载 `sydney-kit-0.2.0.zip`，或在 [仓库页面](https://github.com/CrossStar/sydney-kit) 选择 **Code → Download ZIP** 获取源码。

也可以克隆仓库：

```powershell
git clone https://github.com/CrossStar/sydney-kit.git
```

本插件尚未发布到 npm，不要使用 `npm install sydney-kit` 作为安装命令。GitHub 自动生成的源码包可能解压为 `sydney-kit-main/`，安装前请将目录重命名为 `sydney-kit/`。

安装包包含一个 `sydney-kit/` 文件夹。将它解压到 Pi 的用户扩展目录：

```text
~/.pi/agent/extensions/sydney-kit/
├── entries/                   # interface / tool-view / models
├── index.ts                   # 旧组合入口
├── config.ts
├── package.json
├── package-lock.json
├── src/                       # 功能代码
├── archive/                   # 已归档的宿主补丁
├── scripts/
├── docs/
├── themes/                    # Tokyo Night 主题
├── tests/
└── vendor/
```

Windows 对应目录为 `%USERPROFILE%\.pi\agent\extensions\sydney-kit\`。确认 `index.ts` 位于这一层，避免解压成两层同名目录。

### 手动安装依赖

使用上面的 `pi install` 时跳过本步骤。手动安装需要准备好可用的 Node.js 和 npm，然后在 PowerShell 中运行：

```powershell
cd "$env:USERPROFILE\.pi\agent\extensions\sydney-kit"
npm ci --legacy-peer-deps
```

源码包不包含 `node_modules`，需要这一步安装 Shiki 等依赖。`package-lock.json` 目前不记录 Pi 自身的 peer 依赖，因此需要加 `--legacy-peer-deps`；Pi 的包由宿主提供，不会重复安装。

### 加载插件

启动 Pi，或在已打开的 Pi 中执行：

```text
/reload
```

Git 和手动目录安装均通过 `package.json` 默认加载三个入口（不再加载旧 `index.ts`）：

| 入口 | 所属功能 |
| --- | --- |
| `entries/interface.ts` | 默认主题、状态栏、用户消息、EditorPipeline、图片粘贴与会话管理 |
| `entries/tool-view.ts` | 工具渲染与文件差异预览 |
| `entries/models.ts` | `/provider` 中转管理与 `Alt+M` 模型快速切换 |

通过 `pi config` 可以分别筛选入口；也可以在 settings.json 的 package 配置中设置 `extensions` 白名单，例如：

```json
{"packages": [{"source": "git:github.com/CrossStar/sydney-kit", "extensions": ["entries/tool-view.ts"]}]}
```

临时测试单入口可用 `pi -e ./entries/tool-view.ts`。旧 `index.ts` 仍可作为组合入口显式加载，但不要再单独安装旧副本。各入口保留 `features` 开关。

## 日常使用

- **查看工具详情**：使用 Pi 的 `Ctrl+O` 展开或折叠工具结果。默认隐藏原始参数 JSON，保留结果与错误。
- **查看改动**：edit / write 默认预览最多 6 行改动，展开后查看完整差异。
- **粘贴图片**：复制图片或文件管理器中的图片文件，按 `Alt+V`。编辑器会出现 `[图片 1]`，发送后保留带尺寸的标记，并附加实际图片数据。
- **删除图片**：光标位于图片占位内或末尾时，按 Backspace 删除整个占位。
- **修改配置**：编辑 `config.ts` 后执行 `/reload`。

图片粘贴需要支持图片输入的模型。Windows 使用 PowerShell，macOS 使用 Pi 自带的原生剪贴板组件；在 macOS 上需要把终端的 Option 键设为 Meta，`Alt+V` 才能生效，也可以把 `pasteImage.shortcut` 改为 `ctrl+v`。Linux 在 Wayland 下需要 `wl-clipboard`，在 X11 下需要 `xclip`；WSL 读取不到图片时，会改从 Windows 剪贴板读取。zellij、tmux 等会话若最初由 SSH 登录启动，窗格会一直带着当时的 SSH 环境变量；插件检查该 SSH 连接是否仍然存在，连接已断开就按本机处理（WSL 中照常读 WSLg 和 Windows 剪贴板，缺少 `WAYLAND_DISPLAY` 时使用 WSLg 的 socket）。通过 SSH 运行时，在本地运行 `npm run clipboard-bridge`，并在 SSH 配置中加一行 `RemoteForward`，远端 Pi 就能粘贴本地剪贴板中的图片，配置步骤见 [SSH 图片粘贴](docs/PASTE-IMAGE.md#ssh)。默认将图片长边限制为 2000 像素。未发送图片的关联保存在内存中，执行 `/reload` 或切换会话后，需要重新粘贴草稿中的图片。

## 会话管理

`entries/interface.ts` 默认启用 `features.sessions`。终端交互模式下，未命名会话在首次 `agent_settled` 后尝试自动命名，每个会话在本次加载期间只尝试一次；已命名会话跳过。

- `/sessions`：先输入搜索词，再选择会话；搜索名称、项目路径和消息内容。可切换当前项目／全部项目，默认当前项目。列表来自 Pi 自己的会话目录。
- `/sessions rename`：选择会话后，由当前模型生成标题，编辑预览并确认才写入；取消不写入，期间会话变化则拒绝应用。历史会话通过追加 `session_info` 保存名称。

标题生成使用当前模型的 `modelRegistry.complete`，缺少该能力或模型时跳过。`session.autoName` 默认 `true`；`session.transcriptChars` 默认 `12000`，限制发送的用户／助手文字；`session.timeoutMs` 默认 `15000`。关闭自动命名仍可使用上述命令，关闭 `features.sessions` 则停用整个功能。

### 切换工作目录

`/cd <目录>` 把当前会话的工作目录改为指定目录：相对路径按当前目录解析，支持 `~`，Tab 补全子目录（以 `.` 开头时才列出隐藏目录）。不带参数显示当前目录。

Pi 没有修改运行中会话目录的接口，所以 `/cd` 的做法是：把当前会话的全部条目复制成目标目录下的新会话文件（会话头的 `cwd` 改为目标目录，会话 id 新生成，`parentSession` 指向原会话文件，与 Pi 的 `/fork` 相同），切换过去，再把原会话文件移到回收站（优先 `trash`），使会话只存在一份。切换后 `/resume` 在新目录下能找到它，在原目录下不再出现。工具、AGENTS.md、技能等按新目录重新加载，与在该目录启动 Pi 相同；新目录首次带有 `.pi` 配置时，Pi 会照常询问是否信任。使用 `--session-dir` 时，会话留在该目录。内存会话（`--no-session`）不能切换。其他扩展取消切换时，复制出的文件被删除，原会话不变。`features.cd` 关闭此功能，`cd.completionLimit` 调整补全条数。

### 临时会话

`/ephemeral` 或 `Alt+E` 切换当前会话为临时会话，状态栏显示 Nerd Font 垃圾桶图标（`nf-fa-trash`，U+F1F8）。临时会话在退出 Pi，或用 `/new`、`/resume`、`/fork` 离开它时删除会话文件，因此不会出现在 `/resume` 和 `/sessions` 里；`/reload` 不删除。状态按分支保存，`/tree` 跳到开启之前的分支即恢复为普通会话。删除时优先使用 `trash`（可从回收站找回），否则直接删除；只删除会话目录中的 `.jsonl` 文件。快捷键和标记在 `config.ts` 的 `ephemeral` 中修改，`features.ephemeral` 关闭此功能。改编自 [pi-ephemeral](https://github.com/w-winter/dot314)（MIT），与它同时安装时请卸载其中一个，否则 `Alt+E` 和 `/ephemeral` 会冲突。

## 上下文用量

`/context` 在输入框上方打开一个上下文用量面板，整块显示在屏幕内，不需要滚动；按 `Esc`、再次执行 `/context` 或发送消息时关闭。空闲且输入框为空时，这次 `Esc` 只关闭面板，不计入 Pi 的双击 `Esc`；模型运行中、有弹窗或输入框有文字时，`Esc` 照常传给 Pi（中断、关闭弹窗或补全），同时关闭面板。面板不写入会话，也不发送给模型。

- 方格图：每格约为上下文窗口的 1/200，按类别着色；空闲为 `□`，自动压缩预留的空间为 `▨`（关闭自动压缩时不显示）。终端较窄又较矮时只显示图例。
- 总量：模型已有回复时显示 Pi 报告的数值（最近一次 API 用量加上之后消息的估算，与状态栏相同），并另列分类估算的合计；压缩后、尚无回复时只显示估算。
- 类别：系统提示词（按 `rules`、`tools`、`docs` 等分段）、内置工具与扩展工具（工具声明的名称、描述和参数）、上下文文件（AGENTS.md 等）、技能（只有名称、描述和路径在上下文中）、消息（用户、助手正文、思考、工具调用、工具结果，工具结果再按工具名细分）。
- `/context` 默认只显示方格图和各类别合计；`/context all` 再列出明细，按终端宽度分多栏排列，每类按占用从大到小排序。把 `context.detailLimit` 设为正数，可让 `/context` 也显示每类前几项，终端较矮时自动减少条目，使面板不超出屏幕（为输入框和状态栏留出 `context.reservedRows` 行）。

系统提示词和工具取自会话记录中最终发给模型的系统消息（按顺序重放补丁），首次请求前则用 Pi 当前的系统提示词和激活工具。估算方式与 Pi 相同（字符数 / 4，图片按 4800 字符），与模型实际分词有出入。`config.ts` 的 `context` 可调整方格行列数、符号、条目数和预留行数，`features.context` 关闭此功能。

## 密钥

`/secret set <NAME> [说明]` 打开打码输入框（只显示 `•` 和字符数，支持粘贴），Enter 保存、Esc 取消。`/secret list` 列出名称和说明，`/secret rm <NAME>` 删除。名称用大写字母、数字和下划线，例如 `GITHUB_TOKEN`。

- **存储**：`~/.pi/agent/sydney-kit/secrets.json`（权限 600），每个值用 AES-256-GCM 单独加密，名称参与认证，值不能被挪到别的名称下。主密钥保存在系统钥匙串：Windows 和 WSL 用 Windows DPAPI（当前用户，WSL 经 `powershell.exe`），macOS 用钥匙串，Linux 桌面用 Secret Service（`secret-tool`），都没有时退回权限 600 的密钥文件。单独拷走 `secrets.json` 无法解密。
- **agent 怎么用**：agent 有一个 `secret` 工具，只能列出名称，或请求你输入一个新密钥（弹出同样的打码输入框，值不经过模型）。agent 在 bash 命令里写 `$NAME` 或 `${NAME}` 时，执行前插件只为这一条命令导出用到的密钥：命令开头加一段取值代码，凭一次性 token（`secrets.tokenTtlMs` 内有效，只能用一次）从 Pi 进程的本地 socket（`$XDG_RUNTIME_DIR` 下，权限 700）取值。命令文本、会话记录里都没有明文。
- **输出遮盖**：解密过的值如果出现在任何工具的输出里（例如命令把它打印出来、读到含有它的文件），送给模型前替换为 `[secret:NAME]`。少于 4 个字符的值不遮盖。
- **边界**：命令拿到的是明文，这是使用密钥的前提；遮盖只能防止原样出现，挡不住 agent 有意变换后输出（如 base64）。只有内置 bash 工具会注入，其他工具和 `!` 命令不会。钥匙串里的主密钥丢失后已保存的密钥无法解密，需要重新设置。

`features.secrets` 关闭此功能。

## 紧凑输出样式

默认关闭。执行 `/compact-style on` 打开、`/compact-style off` 关闭，不带参数则切换；选择保存在 `~/.pi/agent/sydney-kit/compact-style.json`，重启后保持。打开后：

- 一条回复里连续的工具调用合并成一组，组内每个工具只占一行（失败的工具多显示一行错误），工具之间没有空行。
- 一组超过 `compactStyle.maxGroup`（默认 6）个工具时，保留开头 `groupHead` 个和结尾 `groupTail` 个，中间折叠成一行，例如 `… 另有 4 个操作（1 次读取、1 次编辑、2 条命令）…`；失败的工具始终显示。
- 思考块压成一行 `○ Thought (思考内容开头…)`，宽度不够时截断。
- 按 `Ctrl+O` 展开工具输出时，恢复逐个工具的完整显示。

实现只使用 Pi 的公开扩展接口：组内只有最新的工具负责绘制整组，其他工具返回空内容，Pi 因此不再为它们留空行。受此限制，思考块和工具组之间、两组工具之间仍各有一个空行；Pi 不提供每段思考的耗时，所以不显示「for 1m 5s」。可见的回复正文、用户消息和 sydney-kit 以外的工具渲染器会把工具分成不同的组。


`entries/models.ts` 默认启用 `features.models`，只修改 Pi 原生的 `~/.pi/agent/models.json`。每次写入前自动备份到 `~/.pi/agent/sydney-kit/backups/`（保留最近 `models.keepBackups` 份），只改动目标中转，其他字段原样保留。

所有操作都在一个居中弹出的窗口里完成（风格与 btw 一致），不再逐个弹对话框：

- **`/provider`**：打开中转管理窗口。上半部分列出 models.json 里的中转（协议、模型数、地址、测试状态 ●），下半部分显示选中中转的地址、协议、key 来源和每个模型的测试结果。快捷键：`a` 添加、`s` 同步、`t` 测试、`e` 编辑、`d` 删除；`Enter` 从该中转的模型中选一个并切换；`Esc` 关闭。
- **添加**（`a` 或 `/provider add`）：在窗口内的表单填写名称、协议（`←→` 切换）、Base URL、API Key，`Tab`/`↑↓` 切换字段，在最后一项按 `Enter` 提交。插件请求中转的 `/models` 接口（Base URL 带不带 `/v1` 都会尝试），在窗口内勾选模型；拉取失败时改为手动填写模型 id。Pi 内置目录有同名模型时复制它的上下文长度、推理能力、价格等元数据，协议相同时一并复制兼容性设置。写入后自动测通，失败可以撤销；如果设置了 `enabledModels`，新模型自动加入 Ctrl+P 循环；最后可以直接选择一个新模型切换过去。
- **同步**（`s` 或 `/provider sync <名称>`）：重新拉取模型列表，按「已配置 / 新增 / 远端已无」分组勾选，勾选结果即写入后的列表；已有模型条目中手动修改过的字段原样保留。
- **测试**（`t` 或 `/provider test <名称>`）：并发测试该中转的所有模型，结果实时显示在详情区。
- **编辑 / 删除**（`e` / `d`）：修改协议、Base URL、API Key（写入 auth.json）；删除时一并清理 auth.json 中的 key 和 `enabledModels` 中的对应条目。
- **`Alt+M`**（或 `/provider switch`）：同样风格的切换窗口。列表依次为：**换线路**（其他中转上的同 id 模型）、★ 收藏、最近使用、全部可用。输入文字筛选，`Tab` 收藏或取消收藏，`Enter` 切换。收藏和最近使用记录在 `~/.pi/agent/sydney-kit/model-prefs.json`。

API Key 与 `/login` 一样写入 `~/.pi/agent/auth.json`（明文、权限 600），models.json 只保存地址、协议和模型。编辑表单里 API Key 留空表示不修改；填写新 key 会写入 auth.json，并移除 models.json 里残留的 `apiKey`。删除中转时一并删除它在 auth.json 中的 key。写 auth.json 时使用与 Pi 相同的文件锁，Pi 无需 `/reload` 即可读到新 key，写前同样备份到 `sydney-kit/backups/`。新加入 `enabledModels` 的模型在新会话中加入 Ctrl+P 循环；`Alt+M` 和 `/model` 立即可用。Pi 自带的 `/model`（`Ctrl+L`）和 `/scoped-models` 不受影响。

## 配置

所有功能开关集中在 `config.ts`：

```ts
export const features = {
  sessions: true,       // 会话搜索、自动命名和重命名
  footer: true,          // 状态栏
  compact: true,         // 紧凑工具输出
  userMessage: true,     // 用户消息分隔线
  appearance: true,      // 输入框与运行状态
  diff: true,            // 文件差异预览
  pasteImage: true,      // 剪贴板图片粘贴
  models: true,          // /provider 中转管理与 Alt+M 模型切换
  compactStyle: true,    // 提供 /compact-style 紧凑输出样式（需同时开启 compact）
  ephemeral: true,       // /ephemeral 与 Alt+E 临时会话
  context: true,         // /context 上下文用量
  cd: true,              // /cd 切换会话工作目录
};
```

常用调整：

| 配置 | 默认值 | 用途 |
| --- | --- | --- |
| `diffs.sideBySide` | `false` | 开启双栏 diff；终端宽度不足时回退上下排列。 |
| `compact.showExpandedArgs` | `false` | 展开工具时显示原始参数，便于调试。 |
| `pasteImage.shortcut` | `alt+v` | 图片粘贴快捷键。 |
| `pasteImage.maxEdge` | `2000` | 图片最长边像素数。 |
| `pasteImage.osc5522.enabled` | `true` | 终端支持时通过 OSC 5522 读取剪贴板；`pasteEvents` 控制是否接管终端粘贴键。 |
| `pasteImage.bridgeSocket` | `/tmp/sydney-kit-{user}.sock` | SSH 剪贴板桥接在服务器上使用的 socket 路径，需要与 `RemoteForward` 一致。 |
| `compactStyle.enabled` | `false` | 未用 `/compact-style` 保存选择时的默认状态。 |
| `compactStyle.maxGroup` | `6` | 一组工具超过这个数量时折叠中间部分。 |
| `models.shortcut` | `alt+m` | 快速切换模型的快捷键。 |
| `models.probeTimeoutMs` | `45000` | 连通测试的超时时间（毫秒）。 |
| `highlighting.theme` | `github-dark-dimmed` | diff 使用的 Shiki 高亮主题。 |

输入框、分隔线和正文颜色还会受到当前 Pi 主题影响。本插件附带 `themes/tokyo-night.json`，保留现有测试样本中的配色。使用 `pi install` 安装后，启动或执行 `/reload` 时会默认应用 `tokyo-night`。可在 `/settings` → **Theme** 中选择其他主题；Pi 保存该选择后，插件在后续启动和重载时不再覆盖。此默认值只在终端交互模式应用。

手动安装的用户需将 `themes/tokyo-night.json` 复制到 `~/.pi/agent/themes/tokyo-night.json`（Windows 为 `%USERPROFILE%\.pi\agent\themes\tokyo-night.json`），再执行 `/reload` 即可应用默认主题。`tests/fixtures/tokyo-night.json` 仍为固定测试样本。diff 的 Shiki 高亮继续由 `highlighting.theme` 单独配置。

## 更新与停用

更新 Sydney Kit 前，建议保留自己的 `config.ts` 设置。替换源码、安装依赖后再对照新配置合并设置，避免直接覆盖掉新增选项。

从带宿主补丁的版本更新时：`codeblock`、`codeblockPatch`、`ternImagePatch`、`compactionCard` 开关和 `codeblocks`、`hostPatches` 配置已删除，合并配置时去掉即可。此前已应用到 Pi 安装目录的补丁不会自动撤销，可按 [归档说明](archive/host-patches/README.md#已应用补丁的安装) 手动 revert，或等 Pi 更新时被覆盖；不撤销也不影响插件运行。手动安装的副本应删除旧的 `patches/` 目录、`src/host/host-patches.ts`、`src/host/globals.ts`、`src/host/version.mjs` 和 `src/rendering/codeblock.ts`，避免残留两套实现。

停用插件：通过 `pi config` 停用，或删除插件目录后执行 `/reload`。

## 项目开发

根目录的 `index.ts` 是兼容组合入口，`entries/` 提供四个独立入口，`entries/shared/` 通过共享事件总线协调注册并在关闭时清理；`config.ts` 是统一配置入口。源码按职责划分：

| 目录 | 职责 | 扩展方式 |
| --- | --- | --- |
| `src/sessions` | 会话搜索、标题生成与只读快照；临时会话（`ephemeral.ts`）；`/cd`（`cd.ts`） | 通过 interface 入口注册 |
| `src/context` | `/context`：`analyze.ts` 按类别估算（纯函数），`view.ts` 绘制方格图与明细 | 只读取 Pi 公开接口（会话投影、系统提示词选项、工具列表、设置） |
| `src/ui` | 状态栏、用户消息、运行状态；`editor.ts` 统一组装输入框 | 输入框功能以“底座”或“装饰器”加入 `EditorPipeline`，不直接调用 `setEditorComponent` |
| `src/tools` | 紧凑工具输出：`catalog.ts` 列出 Pi 内置工具，`presenters/` 只为内置工具生成摘要，`status` / `layout` / `body` 负责表头与正文 | 只为 Pi 内置工具和本插件自己的工具加 presenter；其他插件的工具不按名称特殊处理 |
| `src/rendering` | Shiki 高亮、`diff/`（行模型与上下 / 双栏视图） | 视图只消费 `diff/model.ts` 的行模型 |
| `src/clipboard` | 剪贴板进程、图片附件、占位删除 | 占位格式集中在 `image-token.ts` |
| `src/host` | 定位 Pi 安装目录，供测试加载宿主 SDK | 非默认安装设置 `SYDNEY_KIT_PI_ROOT` |
| `archive/host-patches` | 已归档的宿主补丁、代码块渲染器及其测试和文档 | 不被入口加载，`npm test` 不运行 |

```powershell
npm test
npm run package
```

`npm test` 运行独立验证脚本，不启动 Pi 或模型会话。装有 Xvfb 和 xclip 时，剪贴板测试会额外跑一次真实 X11 读取。`npm run package` 在 `dist/` 生成源码 ZIP 和文件哈希清单，不包含 `node_modules`。开发环境、安装同步及回退见 [开发指南](docs/DEVELOPMENT.md)。

## 更多说明

- [Shiki 高亮与 diff](docs/HIGHLIGHT.md)
- [图片粘贴与附件行为](docs/PASTE-IMAGE.md)
- [默认主题](docs/THEME.md)
- [渲染性能与缓存](docs/INTERACTION-PERFORMANCE.md)
- [开发与目录维护](docs/DEVELOPMENT.md)
- [界面模块与迁移说明（历史）](docs/archive/MIGRATION.md)
- [已归档的宿主补丁](archive/host-patches/README.md)

使用其他会替换输入框、工具渲染器或状态栏的扩展时，可能需要关闭重叠功能。终端图片是否正常显示，还取决于终端支持的图片协议和 Pi 的对应设置。

## SSH 远程工作

SSH 远程工作已移出 sydney-kit，改为独立插件 [pi-ssh](https://github.com/CrossStar/pi-ssh)（`/ssh <主机>`）。sydney-kit 只负责显示：工具卡片照常渲染 pi-ssh 的结果；`write` 的差异预览只在工具按 Pi 约定返回 `details.patch` 时出现（pi-ssh 会返回，Pi 内置的本地 `write` 不返回，此时显示写入内容）。

## 公式渲染迁移

已移除内置 LaTeX 功能、`features.latex`、`/latex-*` 命令及公式专用启动入口。使用普通 `pi` 启动；需要公式图片时，单独安装 [Fadouse/pi-math](https://github.com/Fadouse/pi-math)，通过 `/math-render status` 查看其状态。旧自定义配置中的 `features.latex` 可以删除。
