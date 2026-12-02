> [!NOTE]
> **二开说明（基于上游 [daoif/tokless](https://github.com/daoif/tokless) 最新主干同步）**
>
> *此前本 Fork 针对 Java 嵌套类/泛型/注解与前端 IIFE 的骨架修复已合入上游主干并升级为模块化词法解析（含注解数组花括号抹平等增强），故不再列为差异项。*
>
> 在上游全套能力基础上，本 Fork 额外提供 **Antigravity 会话上下文实时监控** 增强：
> 1. **实时上下文遥测引擎**（`tools/agy-audit/lib/live-metrics.js`）：0 模型 Token 开销，零依赖直读 `conversations/<id>.db` Protobuf 纳秒时间戳与原生 Token 拆分，并实时补齐 SQLite WAL 领先步骤；精准展示**当前上下文水位（`Xk/512k`，`/compact` 压缩后秒级降水位刷新）**、**全轮次平均缓存率**、**流式/端到端 `tok/s`**、**首字延迟 TTFT**、**思维链 vs 正文占比**与**最近轮次趋势**。
> 2. **官方 Sidecar 面板 + 每轮一键胶囊入口**（`sidecars/tokless_monitor/` + `rules/AGENTS.md`）：每轮答复末尾自动附带 `[📊 Tokless 实时监控](sidecar://agy-tokless/tokless_monitor/)` 原生胶囊按钮，一键展开/收起右侧实时监控面板（2.5s 自动刷新，支持 `mtimeMs` 热重载）；纯官方插件机制，客户端日常升级永不失效。
> 3. **Windows 稳定安装容错**（`targets/antigravity.js`）：安装时自动写入 `node` 绝对路径，遇运行中 Sidecar 目录锁报 `EBUSY` 时自动就地覆写，并完整保留上游默认关闭 `--with-guard` 护栏语义。
> 4. **本地启用方式**：克隆本仓库后执行 `node install.js --target agy --copy`（含 `tests/live-monitor.test.js` 自动回归测试）。

<p align="left">
  <img src="./assets/logo.svg" width="60" height="60" alt="Tokless Logo" />
</p>

# Tokless

[![License: MIT](https://img.shields.io/badge/License-MIT-18181B.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18.0.0-10B981.svg)](./package.json)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-18181B.svg)](./package.json)

简体中文 | [English](./README.en.md)

> **在不损失一行代码排查与修复质量的前提下，把 AI 编程工具里无意义的大文件盲读膨胀与滚雪球 Token 消耗砍掉一半以上。**

`tokless` 是面向主流 AI 编程 Agent（原生一键挂载 **Google Antigravity**、**Claude Code**、**Codex CLI**，通用支持 Cursor / Windsurf / Cline / Roo Code 等）的 **纯 Node.js（`>=18`）零外部依赖** 省流与账单透视套件：

1. **防盲读省探索（`tokless skeleton` / `tokless slice`）**：IDE 的 `@Codebase` 只管找到文件，不管怎么读；AI 拿到文件名后常把上千行源码整份塞进上下文，在多步循环中引发 `Cache Read` 复利滚雪球。`tokless` 毫秒级提取函数/类/宏/类型定义与 **`[L起-L止]` 行号骨架**，并支持按函数/类方法/章节名在单文件或跨目录抗漂移精准切片（探索期单文件省流 **85%~97%**）。
2. **原价省 MCP 底座（默认 Agent + `agy mcp disable`）**：坚持使用默认 Agent（1 倍原价），先用 `tokless audit project` 揪出闲置的外部 MCP 与常驻规则税，再直接执行 `agy mcp disable <name>` 关掉当前用不上的 MCP，省掉每步固定底座开销且不踩 4x 自定义 Agent 坑。
3. **查真账捉黑洞（`tokless audit`）**：0 模型 Token 离线解剖本地会话账单，一眼定位最烧钱的 Top 5 步骤、跨模型切换/闲置引起的 Prefix Cache 断层，并自动体检项目规则、MCP 空载开销与 Antigravity 4x 自定义 Agent 雷区。

> [!WARNING]
> **Antigravity CLI >= 1.5.17 计费避坑公告（自定义 Agent 4 倍扣额）**
> - **4x 扣额雷区**：自 Antigravity CLI `1.5.17` 起，凡通过 `--agent`、`.agents/agents/*`、插件内置 `agents/*` 及其派生子智能体运行的自定义 Agent，均按 `custom_agent` 消耗 **4 倍额度**（社区实测每 1% 周额度等效从 `$6` 降至 `$1.5`）；Google 维护者 `@yaoshengzhe` 已在 [antigravity-cli#1890](https://github.com/google-antigravity/antigravity-cli/issues/1890) 确认该行为属预期设计，官方建议停用 `--agent`，改将规范写在 `AGENTS.md` / `GEMINI.md` 或 `skills/` 中。
> - **`tokless` 核心能力 100% 安全（1x 原价）**：`skeleton`、`slice`、`audit`、`rules/AGENTS.md`、`skills/` 及可选 `read-guard` 全部在默认 Agent 下运行，保持 **1 倍原价**。
> - **自动清理旧版 `agents/`**：新版 `npx tokless@latest install` 已默认停装 `agents/`；老版本用户只需重新跑一次 `npx tokless@latest install`（全局安装用户先执行 `npm i -g tokless@latest`），即会自动清理遗留的 `~/.gemini/config/plugins/agy-tokless/agents/` 目录。
> - **1x 原价降 MCP 底座税做法**：坚持用默认 Agent，先运行 `tokless audit project` 揪出闲置 MCP，再执行 `agy mcp disable <name>` 直接关掉（要用时再 `agy mcp enable <name>`）。

---

## 真实工程 A/B 实测效果（Tauri + Rust + React 全仓找 Bug 与修复）

同一生产级工程（Commit `3908815`）切出两个独立 Worktree，同一模型执行完全相同的深层 Bug 排查、修复与编译验证任务：

| 对比维度 | 对照组 (原生默认模式) | 实验组 (启用 `tokless`) | 真实节省 / 提升 |
| :--- | :--- | :--- | :--- |
| **总 Token 吞吐 (`input + cache_read + output`)** | 21,410,381 (2,141 万) | **10,029,592 (1,003 万)** | **净省 53.2% (-1,138 万 Tokens)** |
| **累计 Cache Read（滚雪球缓存消耗）** | 20,858,589 (2,086 万) | **9,627,700 (963 万)** | **净省 53.8% (-1,123 万 Tokens)** |
| **模型调用轮数 / 总步数** | 64 轮 / 220 步 | **42 轮 / 150 步** | **少跑 34.4% 轮次** |
| **`read_file` 调用（无行号盲读）** | 79 次（3 次盲读） | **51 次（0 次盲读）** | **读取减少 35.4%** |
| **峰值上下文水位** | 439,830 Tokens | **323,344 Tokens** | **峰值降低 26.5%** |
| **检出并修复的真实硬核 Bug 数** | 7 个（全部编译通过） | **7 个（全部编译通过）** | **0 质量损耗** |

> *注：上表完成于早期 `v0.1.0` 基线（仅含基础骨架提取与盲读拦截），后续版本已新增按符号跨目录切片（`tokless slice`）、C/C++ 深度解析、显式行号直接放行，以及 MCP 底座与 4x 雷区审计。完整报告见 [真实 Bug 修复对照账单](./benchmarks/real-world-bugfix-case.md) 与 [静态骨架基准测试](./benchmarks/static-skeleton-benchmark.md)。*

---

## 一行命令极速启用

自动检测并挂载本机已安装的 Antigravity、Claude Code（`~/.claude`）与 Codex CLI（`~/.codex`），默认纯增益安装技能与省流规则（**默认不挂载 `PreToolUse` 子进程钩子，也不安装 Antigravity `agents/`**，零读文件延迟且严守 1x 原价计费；老用户重跑安装会自动清理遗留 `agents/`；`npx` 运行自动切换实体拷贝防软链悬空）：

```bash
npx tokless@latest install
```

按需启用超大文件盲读护栏、指定宿主或一键干净卸载（使用 `@latest` 可避免命中 `npx` 旧缓存；已全局安装过旧版请先运行 `npm i -g tokless@latest`）：

```bash
npx tokless@latest install --with-guard       # 可选启用 PreToolUse 护栏（仅对 >800 行无行号盲读返回骨架，传行号一律放行）
npx tokless@latest install --target agy       # 仅挂载 Google Antigravity（claude / codex / all 同理）
npx tokless@latest uninstall --target all     # 一键卸载并无损还原宿主原有配置
```

不想切终端？直接把下面这段提示词发给你的 AI 编程助手（自动识别当前宿主、适配非原生工具并处理网络降级，装完自动实跑验真）：

```text
请帮我安装启用 tokless 省流套件（要求 Node.js >= 18；若本地已有 tokless 副本直接复用，勿动我的项目业务源码）。
先做两项判断：
1. 宿主判断：确认你当前是否属于 tokless 原生支持的 Antigravity / Claude Code / Codex。属于则只针对当前宿主执行安装；不属于（如 Cursor / Windsurf / Cline / Trae / OpenCode 等）则安装全局 CLI（或保留到固定持久目录），并把 skills 与省流规则适配到本宿主的技能/规则机制（按本宿主工具名改写读取参数与 CLI 路径；优先写用户级全局配置，若只能写项目级规则文件则仅追加合并、严禁覆盖原有规则）。
2. 网络与安装降级：优先跑 npx -y tokless@latest install；若 npx/npm/默认源不可用或超时，按顺序降级：切换国内镜像源（https://registry.npmmirror.com）重试 npx 或 npm i -g tokless@latest → 下载 npm tarball 解压到固定目录后跑 node bin/tokless.js install → 拉取 GitHub 源码包（daoif/tokless）解压到固定目录安装。
安装完成后不要只跑完 install 就宣布生效，必须实跑验收并汇报：
- 在当前项目（无代码则用 tokless 自身目录）实跑一次 skeleton、slice、audit project 并贴出真实结果摘录；
- 明确列出写入/改动的文件路径、是否需要重载窗口生效，以及本宿主不支持的能力（如无 PreToolUse 钩子、无原生适配器或无会话账单审计）。
```

> **偏好手动配置 Cursor / Windsurf / Cline / Roo Code / Trae / OpenCode？**
> 运行 `npm i -g tokless@latest`，再将 [`rules/AGENTS.md`](./rules/AGENTS.md) 追加到对应编辑器的全局或项目规则文件即可。各宿主具体安装目录详见 [原理与各工具挂载说明](./docs/why-tokless.md)。

---

## 四大核心能力与常用命令

| 宿主工具 | 1. `tokless skeleton` / `slice` | 2. `PreToolUse` 盲读护栏（`--with-guard`） | 3. MCP 瘦身与 4x 排雷 | 4. `tokless audit` 账单体检 |
| :--- | :---: | :---: | :---: | :---: |
| **Google Antigravity** | 原生 Skill + CLI + `rules/AGENTS.md` | 可选 `hooks.json` (`>800` 行无行号导航) | 默认停装 `agents/` + `agy mcp disable`（1x 原价） | 全功能（`project` 含 4x 体检 + `list / session / compare`） |
| **Claude Code** | `~/.claude/skills` + CLI | 可选无损合并 `~/.claude/settings.json` | `audit project` 揪出闲置 MCP | 支持 `audit project` 规则与 MCP 账单 |
| **Codex CLI** | `~/.codex/skills` + CLI + `AGENTS.md` | — | `audit project` 排查常驻规则税 | 支持 `audit project` 规则账单 |
| **其他 AI 编程工具** | `npm i -g tokless` + 根 `AGENTS.md` | 欢迎参考 `targets/` 共创适配 | `audit project` 排查常驻规则税 | 支持 `audit project` 规则账单 |

### 日常高频 CLI 速查

```bash
# 1. 代码骨架提取与按符号切片（按需惰性加载 JS/TS、Vue/Svelte、Python、Go、Rust、Java、Kotlin、C/C++、C#、Markdown 解析器）
npx tokless skeleton . --map                                    # 全仓文件行数与字数鸟瞰图
npx tokless skeleton ./src --depth 3 --exclude third_party      # 目录级签名与 [L起-L止] 行号地图（默认遵守 .gitignore，加 --no-gitignore 可排查被忽略的生成代码）
npx tokless skeleton ./driver/hal_uart.c                        # 单文件或 C/C++ 大头文件函数/宏/typedef/结构体定位
npx tokless slice ./src/server.ts#Server.start --line-numbers   # 单文件按类方法/函数/章节名抗漂移切片（未命中返回候选建议）
npx tokless slice ./src#Server.start --line-numbers             # 跨目录按符号定位切片（支持 --depth / --exclude；多处命中默认切导航清单，加 --all 全展开）

# 2. 本地 0 Token 账单与底座透视
npx tokless audit project .                                     # [通用] 透视项目常驻规则、Skill、MCP 底座开销与 Antigravity 4x 雷区
agy mcp disable <name>                                          # [Antigravity] 1x 原价关掉闲置 MCP（需要时用 agy mcp enable <name> 恢复）
npx tokless audit list --source cli                             # [Antigravity] 列出最近会话（支持 cli / app / ide / all）
npx tokless audit session latest                                # [Antigravity] 解剖最新会话 Top 5 烧钱步与缓存断层/模型切换归因
npx tokless audit compare latest~1 latest                       # [Antigravity] 优化前后双会话 A/B 账单对比
```

---

## 深入文档与扩展开发

- **[为什么 `@Codebase` / `repomix` 挡不住掉额度？原理与各宿主目录详解](./docs/why-tokless.md)**
- **[Node.js 编程接口（Programmatic API）与新增宿主/语言贡献指南](./docs/contributing-and-api.md)**
- **[仓库工程规范与变更联动地图（AGENTS.md）](./AGENTS.md)**

---

## 开源致谢（Acknowledgments）

`tokless` 基于 Node.js 标准库从零独立实现，特此感谢以下社区贡献者与开源灵感项目：

- **社区贡献者**：感谢 [@PXY000](https://github.com/PXY000)（跨平台 PowerShell 技能模板、钩子 Node 绝对路径解析、路径安全防护与单测）、[@Mr-PolarBear](https://github.com/Mr-PolarBear)（Java 嵌套类/泛型返回类型/匿名字段过滤与 JS 顶层 IIFE 骨架提取修复）、[@Jefferyu](https://github.com/Jefferyu)（模块化 C/C++ 嵌入式语法解析与 typedef Tag 切片、`--no-gitignore`、跨目录 `snake_case` 预过滤修复、Antigravity 多源/全局自定义 Agent 审计、Pure-Lazy MCP 底座校准与双模型/短窗口缓存断层归因）。
- **灵感致敬**：[HoangP8/tokless](https://github.com/HoangP8/tokless)、[ILoveMyJay/repocontext](https://github.com/ILoveMyJay/repocontext)、[pdavis68/RepoMapper](https://github.com/pdavis68/RepoMapper) 与 [ooples/token-optimizer-mcp](https://github.com/ooples/token-optimizer-mcp)。

如果 `tokless` 切实帮你省下了周额度，欢迎点一颗 **Star** 支持，或关注作者技术手记公众号 **【织歌AI笔记】** 交流实战经验。

## License

[MIT](./LICENSE)
