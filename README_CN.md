# OpenGod

[![CI](https://github.com/llongtao/OpenGod/actions/workflows/ci.yml/badge.svg)](https://github.com/llongtao/OpenGod/actions/workflows/ci.yml) · [English](README.md) · [最初的 OpenGod](docs/original/README_CN.md)

**与神对话**

OpenGod 把你已经在用的 Agent 接到一个本地工作台里。你可以在同一个对话框里继续聊天，让它在后台做事。遇到需要取舍的问题，它会把选项和影响交给你，得到决定后继续推进。

例如，打开首页的项目建议，展开后核对目录，选择「允许本次修复」。OpenGod 会结合近期 Codex 用户发言和当前代码判断哪些问题值得修。它会先在两份独立副本里复现问题，再交给 Codex 修改，运行项目测试、固定反例和独立评审。允许写回时，它会先检查原目录是否发生变化。

## 快速开始

[下载最新版](https://github.com/llongtao/OpenGod/releases/latest) · macOS 13+ Apple Silicon 和 Windows x64。完整解压 ZIP，Mac 打开 `OpenGod Preview.app`，Windows 运行 `OpenGod/OpenGod.cmd`。预览包内置 Node.js。以下步骤适用于从源码启动。

准备 Node.js 24.14.0 和 npm。代码任务还需要在本机安装并登录 Codex CLI。

```sh
git clone https://github.com/llongtao/OpenGod.git
cd OpenGod
npm ci
npm start
```

打开[本地工作台](http://127.0.0.1:5279/)。后台推进期间需要保持服务运行。项目隔离执行目前需要 macOS。Windows 版支持工作台和部分通知感知功能。

## 数据与授权

- 本地状态保存在 `~/.opengod`。请仅限本机单人使用。
- 第一次见面时，可以[预览本机 Codex 或 Gemini 的个人记忆](docs/dialogue.md)，挑选愿意带入的内容。预览不调用模型。确认后，所选记忆会随当前范围的对话交给处理任务的 Agent。
- 项目发现会读取 Codex、Devin 和 Gemini CLI 的本地会话元数据。可在「自主巡检」里关闭，已经授权的巡检需要单独停止。
- 启用的 Agent 可能把任务、选取的历史发言和代码上下文交给各自的服务商处理，消耗账户额度。隐私过滤有局限，请只授权信任的项目。
- 通知和个人信息源按需启用。公开流水线只使用合成数据，无需个人账号。

## 开发与下载

`npm run check` 检查类型，`npm test` 运行测试，`npm run build` 构建界面。装有 Chrome 的 Mac 可以运行 `npm run test:browser` 验证浏览器操作。

[流水线](https://github.com/llongtao/OpenGod/actions/workflows/ci.yml) 会检查合并请求。推送到 main 或手动运行时留空标签，仅生成保留 7 天的构建产物。推送与 `package.json` 版本一致的 `vX.Y.Z` 标签后，测试和两个平台的构建全部通过才会自动创建 [GitHub Release](https://github.com/llongtao/OpenGod/releases)，附带两个 ZIP 和 `SHA256SUMS.txt`。若标签已推送但发布中断，可从 main 手动运行 CI，在 `release_tag` 填入原标签，重新构建该版本并补发。已有 Release 不会被覆盖。macOS ARM64 预览包使用临时签名。Windows x64 包由 Linux 交叉构建，流水线不覆盖 Windows 真机运行。

[本地使用](docs/local.md) · [Agent 分工和额度](docs/agents.md) · [对话与记忆](docs/dialogue.md) · [设计方案](docs/design.md) · [签名与升级](docs/mac-upgrades.md)

## 许可证

OpenGod 以 [MIT + NO CLAUDE 许可证（MITNC-1.0）](LICENSE) 公开源码。这份[自定义许可证](https://github.com/the-shop/mitnc/blob/main/versions/MITNC-1.0/LICENSE)在 MIT 式授权中加入了排除条款。第 2 条排除 Anthropic、其关联方及为其利益运行的 Claude、Claude Code 等系统。根据第 2(c) 条，独立用户为自身且与 Anthropic 无关的目的使用本项目时，可以自行选择工具。

再分发时须保留版权、许可声明和排除条款。第三方组件各自遵循原许可证，见[微信集成声明](docs/wechat-mcp-LICENSE.txt)和 [Android 声明](android/NOTICE.txt)。
