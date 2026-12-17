#!/usr/bin/env node
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
const pkg = require('../package.json');
const { parseCliArgs, runInstall, runUninstall } = require('../install');
const { parseSliceTarget, sliceSymbol } = require('../lib/slice');
const { isPermissionError } = require('../lib/skeleton');

const REPO_ROOT = path.resolve(__dirname, '..');

function printHelp() {
  console.log(`tokless v${pkg.version} - AST codebase skeletonizer, symbol slicer, optional blind-read guard & session token auditor

Usage:
  tokless install [--target agy|claude|codex|all] [--with-guard] [--copy]
  tokless uninstall [--target agy|claude|codex|all]
  tokless skeleton <file-or-dir> [--depth <N>] [--exclude <dirs>] [--no-gitignore] [--symbol <query>] [--line-numbers] [--all] [--map] [--json]
  tokless slice <file-or-dir#symbol | file-or-dir> [symbol] [--line-numbers] [--depth <N>] [--exclude <dirs>] [--no-gitignore] [--all] [--json]
  tokless audit <list|session|compare|project> [args...] [--json]
  tokless --version | -v
  tokless --help | -h

Install Options:
  --with-guard   Opt-in PreToolUse hook (>800-line unsliced blind-read skeleton navigator; disabled by default)
  --copy         Copy files instead of linking (auto-enabled in _npx / node_modules)

Targets:
  agy      Antigravity (~/.gemini/config/plugins/tokless)
  claude   Claude Code (~/.claude/tokless + skills; optional settings.json PreToolUse Read hook via --with-guard)
  codex    Codex CLI (~/.codex/skills/code-skeleton)
  all      Install/uninstall across all supported targets
  (omit)   Auto-install Antigravity + any detected ~/.claude or ~/.codex host`);
}

function printSliceHelp() {
  console.log(`tokless slice - Extract exact function/class/method/section source code by symbol name (single file or directory)

Usage:
  tokless slice <file-or-dir>#<symbol> [--line-numbers] [--depth <N>] [--exclude <dirs>] [--no-gitignore] [--all] [--json]
  tokless slice <file-or-dir> <symbol> [--line-numbers] [--depth <N>] [--exclude <dirs>] [--no-gitignore] [--all] [--json]

Options:
  --line-numbers, -n   Prefix each sliced source line with its 1-based line number
  --depth <N>          Max directory traversal depth when targeting a directory (default: unlimited)
  --exclude <dirs>     Extra directory names or relative paths to exclude (comma-separated, repeatable)
  --no-gitignore       Ignore .gitignore rules while keeping built-in ignores (node_modules, .git, etc.)
  --all                Expand all matched slices in directory mode (default lists matches if >3 or >200 lines)
  --json               Output structured JSON result
  -h, --help           Show this help message

Exit Codes:
  0 ok | 1 error | 2 symbol not found | 3 permission denied (EACCES/EPERM)

Examples:
  tokless slice src/server.js#Server.start
  tokless slice src Server.start --line-numbers
  tokless slice .#parseArgs --exclude fixtures,vendor --all
  tokless slice src/parser.cpp Foo::bar --line-numbers
  tokless slice README.md "Quick Start"`);
}

function runSliceSubcommand(args) {
  let help = false;
  let json = false;
  let lineNumbers = false;
  let all = false;
  let depth = null;
  let respectGitignore = true;
  const exclude = [];
  const positionals = [];
  let explicitSymbol = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--line-numbers' || arg === '-n') {
      lineNumbers = true;
    } else if (arg === '--all') {
      all = true;
    } else if (arg === '--no-gitignore') {
      respectGitignore = false;
    } else if (arg === '--symbol' || arg === '-s') {
      if (args[i + 1] !== undefined) {
        explicitSymbol = args[i + 1];
        i++;
      }
    } else if (arg.startsWith('--symbol=')) {
      explicitSymbol = arg.slice('--symbol='.length);
    } else if (arg === '--depth') {
      const next = args[i + 1];
      if (next !== undefined && /^\d+$/.test(next)) {
        depth = parseInt(next, 10);
        i++;
      }
    } else if (arg.startsWith('--depth=')) {
      const val = arg.slice('--depth='.length);
      if (/^\d+$/.test(val)) {
        depth = parseInt(val, 10);
      }
    } else if (arg === '--exclude') {
      const next = args[i + 1];
      if (next !== undefined) {
        for (const p of next.split(',')) {
          if (p.trim()) exclude.push(p.trim());
        }
        i++;
      }
    } else if (arg.startsWith('--exclude=')) {
      const val = arg.slice('--exclude='.length);
      for (const p of val.split(',')) {
        if (p.trim()) exclude.push(p.trim());
      }
    } else if (!arg.startsWith('-')) {
      positionals.push(arg);
    }
  }

  if (help || positionals.length === 0) {
    printSliceHelp();
    process.exit(help ? 0 : 1);
  }

  const targetArg = positionals[0];
  const secondArg = explicitSymbol !== null ? explicitSymbol : positionals[1];
  const parsed = parseSliceTarget(targetArg, secondArg);

  if (!parsed.filePath || !parsed.symbol) {
    console.error(
      '[tokless] Missing symbol query. Usage: tokless slice <file-or-dir#symbol> or tokless slice <file-or-dir> <symbol>'
    );
    process.exit(1);
  }

  try {
    const sliceOpts = {
      lineNumbers,
      all,
      exclude,
      respectGitignore,
    };
    if (depth !== null) {
      sliceOpts.depth = depth;
    }
    const res = sliceSymbol(parsed.filePath, parsed.symbol, sliceOpts);
    if (json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(res.formatted);
    }
    if (res.skipped && res.skipped.rootDenied) {
      console.error(
        `[tokless] Permission denied reading directory (EACCES/EPERM): ${res.root || parsed.filePath}`
      );
      process.exit(3);
    }
    if (!res.found) {
      process.exit(2);
    }
  } catch (err) {
    console.error(`[tokless] ${err.message}`);
    process.exit(isPermissionError(err) ? 3 : 1);
  }
}

function forwardSubtool(relScriptPath, subArgs) {
  const scriptPath = path.join(REPO_ROOT, relScriptPath);
  const res = spawnSync(process.execPath, [scriptPath, ...subArgs], {
    stdio: 'inherit',
    env: process.env,
  });
  process.exit(res.status !== null ? res.status : 1);
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    printHelp();
    return;
  }

  if (argv[0] === '--version' || argv[0] === '-v' || argv[0] === 'version') {
    console.log(pkg.version);
    return;
  }

  const subcmd = argv[0];
  const rest = argv.slice(1);

  if (subcmd === 'install') {
    const parsed = parseCliArgs(rest);
    if (parsed.help) {
      printHelp();
      return;
    }
    try {
      runInstall({
        sourceDir: REPO_ROOT,
        target: parsed.target,
        copy: parsed.copy,
        withGuard: parsed.withGuard,
        mode: 'auto',
      });
    } catch (err) {
      console.error(`[tokless] ${err.message}`);
      process.exit(1);
    }
    return;
  }

  if (subcmd === 'uninstall') {
    const parsed = parseCliArgs(rest);
    if (parsed.help) {
      printHelp();
      return;
    }
    try {
      runUninstall({
        target: parsed.target || 'all',
        mode: 'auto',
      });
    } catch (err) {
      console.error(`[tokless] ${err.message}`);
      process.exit(1);
    }
    return;
  }

  if (subcmd === 'skeleton' || subcmd === 'skel') {
    forwardSubtool('tools/repo-skeleton/cli.js', rest);
    return;
  }

  if (subcmd === 'slice') {
    runSliceSubcommand(rest);
    return;
  }

  if (subcmd === 'audit') {
    forwardSubtool('tools/agy-audit/cli.js', rest);
    return;
  }

  console.error(`[tokless] Unknown command: "${subcmd}". Run "tokless --help" for usage.`);
  process.exit(1);
}

main();
