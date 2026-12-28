# OpenGod

[![CI](https://github.com/llongtao/OpenGod/actions/workflows/ci.yml/badge.svg)](https://github.com/llongtao/OpenGod/actions/workflows/ci.yml) · [简体中文](README_CN.md) · [Original project](docs/original/README.md)

OpenGod is a local desktop workspace that coordinates agents you already use. Talk in one conversation while longer tasks run in the background. When a task needs a decision, you can answer it and let the work continue.

For example, let OpenGod investigate a project you've been working on. It can use local agent session metadata to find a likely repository. After you authorize that project, it can compare recent Codex requests with the current code, reproduce a problem twice, work in a copy, then run tests and an independent review. If you enable write-back, it checks for conflicting changes before applying the patch.

## Start locally

[Download the latest release](https://github.com/llongtao/OpenGod/releases/latest) for macOS 13+ on Apple Silicon or Windows x64. Extract the ZIP and open `OpenGod Preview.app` or run `OpenGod/OpenGod.cmd`. Both previews include Node.js. To run from source, follow the steps below.

Use Node.js 24.14.0, npm and a signed-in Codex CLI for coding tasks. The interface and detailed guides are currently in Chinese.

```sh
git clone https://github.com/llongtao/OpenGod.git
cd OpenGod
npm ci
npm start
```

Open [the local workspace](http://127.0.0.1:5279/). Keep the server running while tasks are active. Project execution currently requires the macOS sandbox. Windows supports the local workspace and selected notification features.

## Data and permissions

- OpenGod keeps its local state in `~/.opengod`. Run it as a single-user application on loopback.
- On first use, you can [preview local Codex or Gemini profile notes](docs/dialogue.md) and choose which ones to bring over. Previewing uses no model calls. Selected notes can reach the agents handling conversations and tasks in that scope.
- Project discovery uses local Codex, Devin and Gemini CLI session metadata. You can disable discovery under 自主巡检. Stop existing patrols separately.
- Tasks can send prompts, selected history and source context to the enabled agent providers and consume your plan allowance. Only authorize projects you trust. Sensitive data filters are imperfect.
- The notification and personal signal integrations are optional. The public CI uses synthetic data and needs no personal logins.

## Development

Use `npm run check` for TypeScript, `npm test` for tests, and `npm run test:browser` for browser coverage on macOS with Chrome installed. Run `npm run build` to build the web interface.

[GitHub Actions](https://github.com/llongtao/OpenGod/actions/workflows/ci.yml) checks pull requests. Main pushes and manual runs without a tag produce artifacts retained for seven days. Push a `vX.Y.Z` tag matching the version in `package.json` to publish a [GitHub Release](https://github.com/llongtao/OpenGod/releases) after tests and both builds pass. The release contains both ZIPs and `SHA256SUMS.txt`. If a release is missing, run CI from main with the existing tag in `release_tag` to rebuild that exact revision. Existing releases are never overwritten. The macOS preview uses an ad hoc signature. The Windows build is cross-compiled and does not undergo a Windows desktop test in CI.

See the [local guide](docs/local.md), [agent settings](docs/agents.md), [design notes](docs/design.md) and [macOS signing guide](docs/mac-upgrades.md).

## License

OpenGod is source-available under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). It grants MIT-style permissions subject to the exclusions in Section 2. Those exclusions cover Anthropic, its affiliates and systems such as Claude and Claude Code when operating for their benefit. Independent users can choose their own tools for their own non-Anthropic purposes under Section 2(c).

This is a [custom license](https://github.com/the-shop/mitnc/blob/main/versions/MITNC-1.0/LICENSE). Redistributors must retain the notices and exclusions. Third-party components retain their own licenses. See the [WeChat integration notice](docs/wechat-mcp-LICENSE.txt) and [Android notice](android/NOTICE.txt).
