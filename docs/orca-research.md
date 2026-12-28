# Orca 源码调研与接入取舍

[返回 OpenGod 产品设计与技术实现方案](design.md)

研究对象为 [stablyai/orca 固定提交](https://github.com/stablyai/orca/tree/6923f82f125844dd76a00b83d4904753828230d7)，提交时间 2026-12-25 16:34 UTC。下载的是这个提交的源码归档。[package.json](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/package.json#L1-L5) 内版本为 1.4.214，本机 `orca --version` 为 1.4.321。两者不能按同一构建处理，下文源码结论以提交为准。本机只查帮助与命令契约。

## 1. 先看 Orca 已经做到了什么

Orca 的 Bot 已经能维护事项、请求决策、发现闲置工作、安排等待、调度其他 Agent。单做一个把多个终端换成任务卡的界面，和上游重叠很大。值得把 OpenGod 的第一轮验证放在三个问题上。

1. 移除原聊天、换掉原执行者后，能否从事项本身继续？
2. 执行者声称成功但交付物缺失时，能否自动退回并重新验证？
3. 用户拒绝一个动作、批准另一个动作后，系统是否只推进正确分支，并能说明依据？

下面沿实际调用涉及的模块拆开看。每个链接都锁在同一提交。表中最后一列是 OpenGod 的设计选择。

### 事项、决策和记忆

| 观察点 | 源码事实 | 取舍 |
|---|---|---|
| 事项归属 | [Items 表迁移](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-items-schema.ts#L104-L146) 存 owner_bot_id、chat_id、done_means、version、问题与等待事件。状态含 planned、working、waiting、needs_you、done、canceled | 保留可读的完成条件和事件历史。主键及责任归属改为用户的目标和事项，Bot、主机、会话只参与每次执行 |
| 事务和并发 | [写事务](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-items-tables.ts#L47-L74) 用 BEGIN IMMEDIATE，失败回滚。[过期写测试](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-items-set-version.test.ts#L20-L44) 断言旧版本无法覆盖新回复和待发消息 | 所有改变目标、决策、验收的写入校验对应版本。进度心跳不改决策版本 |
| 回答和评论 | [ownerComment](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-items-owner.ts#L48-L126) 区分普通留言与针对问题的回复，带 requestId 和 questionEventId。[等待测试](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-items-waiting.test.ts#L67-L93) 覆盖启动 worker 时保留未答问题 | 决策与执行并存。评论不自动授权。每张卡关联具体分支，可并行继续其他工作 |
| 答复送回 | [欠发消息](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-item-owed-mail.ts#L4-L32) 逐页投递，只标已成功的事件，单条错误不会挡住后续 | 决策落库与待办事件同一事务。通知丢失仍能恢复，不靠前端回调继续 |
| 关闭检查 | [关闭前刷新与拦截](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-item-close-guard.ts#L136-L218)、[未完成工作汇总](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/shared/bots/items/bot-item-open-work.ts#L24-L65) 检查关联的 PR、活跃或状态不明的 worker、活动等待。[测试](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-item-close-guard.test.ts#L177-L258) 覆盖刷新时链接变化和刷新失败 | 保留未结工作检查，另外要求每个必选验收项有当前成果对应的有效证据。本路径的链接检查本身无法证明业务目标达成 |
| 历史 | [关闭日志](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/soul-memory/bot-memory-journal.ts#L1-L22) 从事项生成按月日志，避免缓存易失的 PR 状态 | 从事件生成可读的交接摘要。事实有来源与有效期，摘要不能修改授权和验收规则 |

### 主动发现和恢复

| 观察点 | 源码事实 | 取舍 |
|---|---|---|
| 主动巡查 | [Look around 执行](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/look-around/bot-look-around-runner.ts#L1-L49) 在启动前登记只读会话，设置运行期限。[提示构建](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/look-around/bot-look-around-prompt.ts#L32-L62) 把闲置和滞留条目作为引用数据。[候选视图](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/look-around/bot-look-around-up-next.ts#L14-L44) 只展示仍开放的建议 | 有限范围内找问题。已授权且属于原目标的动作可以继续，扩大范围的建议进入候选区 |
| 识别空转 | [工作视图](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/chats/bot-active-work.ts#L191-L218) 找出标为 working 却没有实际工作的事项、陈旧等待和计划 | 在数据库写入时保证下一步存在，再由巡检兜底发现漏项。禁止靠 Agent 自己记得回来看 |
| 等待回访 | [Waiting check-back](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-item-waiting-check-back.ts#L1-L28) 对只有说明、没有其他唤醒的等待，满 3 天后每个等待周期回访一次，检查节流 15 分钟。并非所有事项每 3 天重跑 | 每次等待显式记录条件、最迟检查点、超期策略，时间由事项类型决定 |
| 额度 | [usage limit wait](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/bots/items/bot-item-usage-limit-wait.ts#L1-L45) 只有所有活跃会话都受限时才汇总等待，区分自动续跑和额度重置 | 按执行渠道暂停调度，其他渠道与分支继续。备用渠道须满足数据和预算约束 |
| 低成本筛选 | [自动化启动](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/automations/dispatch/automation-launch-runner.ts#L79-L111) 的这一分支仅对 scheduled 运行预检，失败标记 skipped_precheck | 优先用文件版本、校验结果和时间做检查，没有变化就不调用模型。预检只用预定义函数 |
| 重启补跑 | [重启候选](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/automations/dispatch/automation-restart-catch-up.ts#L8-L82) 只保留符合条件的最近 pending 调度，dispatching 可能已接收，不当作未执行补跑。另有宽限期和新一轮取代旧一轮的判断 | 可合并的巡查只补最新一次。逐项必须处理的事件按来源 ID 补齐。已发出但结果未知的操作先对账 |

### 任务图与执行回执

| 观察点 | 源码事实 | 取舍 |
|---|---|---|
| 任务和尝试 | [任务表与派发表](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts#L152-L212) 将依赖、任务状态和执行身份、重试链、主机分开。[核心表](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts#L90-L177) 区分投递、修改回执、观测事实、worker | 一个任务多次尝试。每次派发有独立 ID，业务动作有跨重试稳定的 ID |
| 领取 | [claimTaskForStart](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/orchestration/db/tasks/task-start-claim.ts#L16-L79) 在写事务中检查远端预留、未答决策、重试归属等 | 从单机单写开始，领取时同时检查依赖、资源、权限和额度。跨机后仍由一处决定任务归属 |
| 决策 | [resolveGate](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/orchestration/db/decision-gates/decision-gate-store.ts#L119-L170) 只更新 pending，重复同答能重放，冲突答案报错。最后一个门解除时根据依赖回到 pending 或 ready | 保留并发保护。用结构化结果明确继续、取消或改计划。不能直接把 resolved 当成获批 |
| 启动未知 | [启动回执](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/rpc/methods/orchestration/worker/start/worker-start-receipt.ts#L96-L180) 区分未知结果和已知失败，记录副作用和残留资源。[放弃执行](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-abandon.ts#L15-L58) 单独处理 stopping、已结束和被替代 | 撤销旧尝试写入资格，并单独确认进程是否停止。未确认时继续占用冲突资源 |
| 消息和轮次 | [agent send/wait](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/cli/agents/agent-send-wait.ts#L163-L190) 有 done、timed_out、unproven、fenced、refused。done 内仍有 outcome | 明确区分已受理、已运行、轮次结束、成果已验收。禁止正则匹配终端里的“完成” |
| 成功报告 | [settleTaskForAttemptResult](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/orchestration/db/dispatch-context/attempt-task-settlement.ts#L11-L49) 在状态转换成功且报告 succeeded 后调用 promoteReadyTasks | OpenGod 先记候选成果。验收成功才解锁依赖。此函数做的是任务结算，不能据此推断整个 Orca 没有别的审查流程 |
| 熔断 | [阈值](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/orchestration/db/dispatch-context/dispatch-circuit-breaker.ts#L1)、[失败结算](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/src/main/runtime/orchestration/db/dispatch-context/dispatch-completion.ts#L145-L165) 在该派发链累计失败达 3 时进入 circuit_broken | 除尝试次数，再按没有新证据、重复计划、总预算和运行时长停止空转。新建任务不能清零事项预算 |

## 2. 隔离验证

[验证脚本](check-orca.mjs) 只接受散列匹配的 6 个上游 TypeScript 文件。它提取指定函数，去掉类型后在本地 Node 进程中执行。决策使用 SQLite 内存库、简化表和任务读写替身，消息使用内存替身，任务结算用记录调用的替身替代生命周期写入与下游调度。没有执行 Orca 安装脚本或连接实际账户。

在 OpenGod 仓库根目录，传入上述固定提交的源码根目录即可复查。

```sh
node docs/check-orca.mjs /path/to/orca-6923f82f125844dd76a00b83d4904753828230d7
```

实测 Node 24.14.0，6 项通过。SQLite 和去除 TypeScript 类型的接口在该环境会提示实验性警告。

| 输入 | 观察到的结果 |
|---|---|
| 同一任务两道决策，第一道 yes，最后一道 reject | 第一次仍 blocked，最后无未完成依赖时 ready。该函数不解释答案语义，未测试后续执行 |
| 两道均已答，仍缺上游任务 | pending |
| 同答重放、异答冲突、迟到超时 | 重放返回原结果，异答报 answer_conflict，超时保留原答 |
| 混合旧记录、禁用计划、正在派发和最新待派发记录 | 候选选择只保留启用且最新为 pending 的那条，未执行实际补跑 |
| 第一封消息抛错，第二封成功 | 只标第二封送达 |
| 分别给结算函数 failed 和 succeeded | 分别请求 failed 和 completed，只有成功分支调用下游提升 |

这是函数级验证。未运行上游完整测试套件，未实测桌面端、远程服务器、真实模型调用或权限隔离。

## 3. 接入方式

本机只读检查包括 `orca skills get orca-cli`、`orca agent launch --help`、`orca agent wait --help`、`orca bot item done --help`、`orca orchestration --help`、`orca orchestration gate-resolve --help`、`codex --version` 和 `codex exec --help`。

| 路线 | 直接得到 | 关键代价 | 建议 |
|---|---|---|---|
| 在 Orca 内开发 Bot 工作流 | Items、既有工作区、工具和交互 | 当前 CLI 帮助把 Bot Item 写入关联到 Bot 聊天。需要处理用户档案、运行时和所有权 | 若只验证 Orca 内体验，可做对照组 |
| 独立调度服务直接调用外部 Agent | 控制任务状态、验证、故障恢复，可以脱离 Orca | 自己做进程管理、工作目录隔离和观测 | 作为基准实现，先支持一个非交互 CLI |
| 独立服务通过 Orca 调用 Agent | 用户已有会话、工作区、远程机器和可见进度 | 兼容主机版本、聊天与终端差异、执行权限、回执关联 | 第二个适配器。Orca 管执行，OpenGod 管事项。避免两个调度器同时重试同一任务 |
| 整体 fork Orca | 保留完整桌面体验 | 持续同步多端 UI、终端、浏览器和运行时，改动面最大 | 暂缓。先验证用户是否还需要逐会话盯进度 |

**Orca 适配器的首个实验**。在隔离账户准备空白测试工作区，探测指定主机能力。用 `agent launch` 创建无业务提示的结构化聊天，检查实际返回类型和会话 ID。确认结构化会话及可执行范围后，只发送一次无副作用的测试任务，用 `agent send` 的 requestId 在同一主机调用 `agent wait`，再用 `agent read` 和产物核对。启动操作的 operationId 不能当消息 requestId。若回落到终端则停止该路径，不能再发送相同业务任务。未验证约束能力的主机不接自动写任务。以上实验尚未执行。

研究采用机制和接口思路，仓库未引入上游产品源码。上游 [LICENSE](https://github.com/stablyai/orca/blob/6923f82f125844dd76a00b83d4904753828230d7/LICENSE) 为 MIT，若以后分发含上游代码的副本或实质部分，保留对应版权与许可文本，依赖和素材单独核对。
