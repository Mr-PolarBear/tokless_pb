---
name: token-audit
description: 审计与对比 Antigravity 会话的真实 Token 账单（Input / Output / Cache Read）、检测 Prefix Cache 断层与自动压缩节点（CHECKPOINT）、揪出单次会话最烧额度的 Top 5 步骤，或诊断项目的 AGENTS.md / SKILL.md 肥胖度、MCP 空载底座税与 Antigravity >= 1.5.17 自定义 Agent 4x 扣额雷区。
---

# Antigravity 账单透视、缓存断层与底座税审计指南 (token-audit)

无需消耗任何模型 Token，直接通过本地脚本解析 Antigravity 底层会话日志（`transcript_full.jsonl` / `transcript.jsonl`）、项目/全局 MCP 配置与本地自定义 Agent 定义，自动区分不同代际模型的上下文自动压缩水位（三代模型常见约 256K，四代模型推测约 512K），并自动检测 Antigravity CLI `>= 1.5.17` 自定义 Agent 4 倍扣额雷区。

## 常用命令

> 注：若已全局安装 `tokless` 包，可直接运行 `tokless audit <session|compare|project> ...`（兼容 `agy-audit`）。Antigravity 仅向 Hook / MCP 进程注入 `PLUGIN_ROOT`，不会注入到常规 `run_command` 终端中，未全局安装 CLI 时请直接使用下方插件路径：

### macOS / Linux (bash / zsh)

```bash
# 0. 列出最近会话（兼容 antigravity / antigravity-cli / antigravity-ide，支持 --source cli|app|ide|all）
node "$HOME/.gemini/config/plugins/agy-tokless/tools/agy-audit/cli.js" list --source cli

# 1. 解剖单个会话（支持 latest、latest~1、短 ID 前缀或日志路径），查看缓存断层、模型切换型缓存断层归因、最慢步骤 Top 3、MCP 空载继承与 Top 5 烧钱步骤
node "$HOME/.gemini/config/plugins/agy-tokless/tools/agy-audit/cli.js" session latest

# 2. 优化前后双会话 A/B 对比（对比总 Token、Cache Read 滚雪球、缓存命中率、盲读次数与节省比例）
node "$HOME/.gemini/config/plugins/agy-tokless/tools/agy-audit/cli.js" compare latest~1 latest

# 3. 诊断指定项目的常驻规则/Skill 肥胖度、全局/工作区 MCP 底座税，以及本机 agy 版本与自定义 Agent 4x 扣额雷区
node "$HOME/.gemini/config/plugins/agy-tokless/tools/agy-audit/cli.js" project <项目目录路径>
```

### Windows (PowerShell)

```powershell
# 0. 列出最近 agy CLI 会话
node "$env:USERPROFILE\.gemini\config\plugins\agy-tokless\tools\agy-audit\cli.js" list --source cli

# 1. 解剖单个会话（支持 latest、latest~1、短 ID 前缀或日志路径），查看缓存断层、模型切换型缓存断层归因、最慢步骤 Top 3、MCP 空载继承与 Top 5 烧钱步骤
node "$env:USERPROFILE\.gemini\config\plugins\agy-tokless\tools\agy-audit\cli.js" session latest

# 2. 优化前后双会话 A/B 对比（对比总 Token、Cache Read 滚雪球、缓存命中率、盲读次数与节省比例）
node "$env:USERPROFILE\.gemini\config\plugins\agy-tokless\tools\agy-audit\cli.js" compare latest~1 latest

# 3. 诊断指定项目的常驻规则/Skill 肥胖度、全局/工作区 MCP 底座税，以及本机 agy 版本与自定义 Agent 4x 扣额雷区
node "$env:USERPROFILE\.gemini\config\plugins\agy-tokless\tools\agy-audit\cli.js" project <项目目录路径>
```

## 降 MCP 底座税与 4x 排雷建议

- **保持默认 Agent（1x 原价）**：自 Antigravity CLI `1.5.17` 起，自定义 Agent（`--agent`、`.agents/agents/*`、插件内置 `agents/*` 及派生子智能体）会触发 `custom_agent` **4 倍扣额**（见 [antigravity-cli#1890](https://github.com/google-antigravity/antigravity-cli/issues/1890)）。**不要再通过切换自定义 Agent 来省 MCP 税**，改将规范留在 `AGENTS.md` / `GEMINI.md` 或 `skills/` 中。
- **用 `agy mcp disable` 直接关掉闲置 MCP**：先跑 `tokless audit project <项目目录>` 定位闲置或高开销的外部 MCP，再直接执行 `agy mcp disable <name>` 关闭它（需要时再 `agy mcp enable <name>` 恢复），全程维持 1x 原价。
- **清理旧版 `agents/` 残留**：若体检提示插件目录下仍残留 `~/.gemini/config/plugins/agy-tokless/agents/`，重跑一次 `npx tokless@latest install`（全局安装用户先跑 `npm i -g tokless@latest`）即可自动清理。
