# Programmatic Node.js API & Contributing Guide

[Back to README](../README.en.md) | [简体中文](./contributing-and-api.md)

---

## 1. Programmatic Node.js API

`tokless` exports zero-dependency CommonJS modules (`tokless`, `tokless/skeleton`, `tokless/read-guard`, `tokless/audit`) for in-process agent harnesses and evaluation scripts with zero child-process overhead:

```js
const {
  generateSkeleton,        // File or directory [Lstart-Lend] map (supports depth / exclude / map / symbol / respectGitignore)
  sliceSymbol,             // Drift-proof source slice by symbol/method/section across a file or directory (lineNumbers / depth / exclude / all / respectGitignore)
  locateSymbol,            // Resolve live [startLine, endLine] metadata across a file or directory without body text (depth / exclude / respectGitignore)
  walkDirectory,           // Shared directory walker with layered .gitignore rules and explicit ignored-dir penetration (depth / exclude / extensions / respectGitignore)
  evaluateReadGuard,       // Pure validator for Antigravity / Claude Code PreToolUse payloads
  listSessions,            // List recent Antigravity sessions (source: 'cli' | 'app' | 'ide' | 'all')
  analyzeSession,          // Dissect session billing, model-switch cache cliffs & peak context ('latest')
  compareSessions,         // A/B compare two sessions ('latest~1', 'latest')
  auditProject,            // Inspect project rules, skills & Lazy/Eager MCP tool base token costs
} = require('tokless');

// 1. Extract [Lstart-Lend] map for a directory with .gitignore support and custom excludes
const skel = generateSkeleton('./src', { depth: 2, exclude: ['third_party', 'vendor'] });
console.log(skel.formatted);

// 2. Slice or locate symbols in a single file or across a directory ("<file-or-dir>#<symbol>" or separate symbol arg)
const fileSlice = sliceSymbol('./src/server.ts#Server.start', undefined, { lineNumbers: true });
const dirSlice = sliceSymbol('./src#Server.start', undefined, { depth: 4, exclude: ['fixtures'], all: false, lineNumbers: true });
const located = locateSymbol('./src', 'Server.start', { depth: 4, exclude: ['fixtures'] });
console.log(fileSlice.formatted, dirSlice.formatted, located.matches);

// 3. Reuse the shared directory walker (layered .gitignore rules + auto-penetration on explicit ignored targets)
const walked = walkDirectory('./src', { depth: 3, exclude: ['fixtures'], respectGitignore: true });
// => { root, maxDepth, gitRoot, penetrated, files }

// 4. Evaluate PreToolUse payloads in memory
const verdict = evaluateReadGuard({
  tool_name: 'Read',
  tool_input: { file_path: './src/large-module.ts' },
});
// => { decision: 'deny' | 'allow', reason?: string, host: 'claude' | 'antigravity' }
```

---

## 2. Contributing Host Targets & Language Parsers

### Host Agent Installers (`targets/<agent>.js`)

Host integrations live as self-contained adapters under [`targets/`](../targets/):

- [`targets/antigravity.js`](../targets/antigravity.js) — Google Antigravity plugin, skills/rules, and opt-in hook installer (omits & auto-cleans legacy `agents/` by default to stay lightweight and non-intrusive; use `agy mcp disable <name>` to trim idle MCP overhead)
- [`targets/claude-code.js`](../targets/claude-code.js) — Claude Code `~/.claude/settings.json` non-destructive hook merge + skill (**recommended template for new adapters**)
- [`targets/codex.js`](../targets/codex.js) — OpenAI Codex CLI skill installer

To add a new host target (e.g. Cursor, Windsurf, Cline, Roo Code, Trae, OpenCode, GitHub Copilot):
1. Export `{ id, aliases, label, detect(options), install(options), uninstall(options) }` using `resolveHomeDir(options)` from [`targets/shared.js`](../targets/shared.js) (never hardcode `os.homedir()`);
2. Register the adapter in [`targets/index.js`](../targets/index.js) and add isolated-home install/reinstall/uninstall tests in [`tests/verify-tokless.js`](../tests/verify-tokless.js).

### Language Skeleton Parsers (`tools/repo-skeleton/lib/langs/<lang>/`)

Every language lives under [`tools/repo-skeleton/lib/langs/<lang>/index.js`](../tools/repo-skeleton/lib/langs/) backed by [`tools/repo-skeleton/lib/core/`](../tools/repo-skeleton/lib/core/), lazy-loaded on demand by [`core/registry.js`](../tools/repo-skeleton/lib/core/registry.js) only when matching file extensions are scanned.

1. Update or add `tools/repo-skeleton/lib/langs/<lang>/index.js` (and register new extensions in `LANG_DIR_TO_EXTS` inside `core/registry.js`);
2. Add regression tests in `tests/langs/<lang>.test.js` (auto-discovered by [`tests/run-all.js`](../tests/run-all.js));
3. Verify locally before opening a PR:

```bash
npm test
npm pack --dry-run
```

See [`AGENTS.md`](../AGENTS.md) at the repository root for the full change-impact sync map and engineering invariants.
