# AGENTS.md

## 解耦原则

sydney-kit 只依赖 Pi 宿主（`@earendil-works/pi-coding-agent`、`pi-tui`、`pi-ai`）的公开接口，不与其他插件耦合：

- 不实现其他插件定义的接口：不监听或应答其他插件的事件总线频道（例如 `subagents:*`），不为其他插件提供执行后端、provider 或数据。
- 不调用其他插件的接口，不读取其他插件的会话记录或内部数据格式（例如 `customType` 为其他插件所有的条目）。
- 不按名称解析其他插件的工具：只为 Pi 内置工具（read、bash、powershell、edit、write、grep、find、ls）和本插件自己的工具编写专门的显示。其他插件的工具保留各自的渲染器；没有渲染器时使用通用的一行摘要。
- 测试只依赖 Pi 宿主 SDK，不读取其他插件的仓库或源码。
- 需要跨插件协作的功能，应在对方插件里实现，或做成独立插件，而不是加进 sydney-kit。

本插件内部入口之间的协调（`sydney-kit:*` 频道，见 `entries/shared/registration.ts`）不受此限。

## 开发

- 读 `docs/DEVELOPMENT.md`；长任务进度记在 `docs/PROGRESS.md`。
- 改动后运行 `npm test`，全部通过再提交。用 `npm test` 本身的退出码决定是否提交：不要写成 `npm test | tail … && git commit`，管道的退出码来自 `tail`，测试失败也会提交（需要截断输出时先 `set -o pipefail`）。
- 新功能尽量放进独立入口（`entries/*.ts`）并在 `config.ts` 的 `features` 中提供开关。
