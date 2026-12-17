'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { generateFileSkeleton, sliceSymbol } = require('../../tools/repo-skeleton/lib/skeleton');
const { getLanguageDir } = require('../../tools/repo-skeleton/lib/core/registry');
const { GUARDED_CODE_EXTS } = require('../../scripts/read-guard-hook');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SKELETON_LIB = path.join(REPO_ROOT, 'tools', 'repo-skeleton', 'lib', 'skeleton.js');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokless-shell-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('shell: routes .sh/.bash/.zsh/.ksh/.dash to langs/shell and registers in read-guard', () => {
  for (const ext of ['.sh', '.bash', '.zsh', '.ksh', '.dash']) {
    assert.equal(getLanguageDir(ext), 'shell');
    assert.equal(GUARDED_CODE_EXTS.has(ext), true, `missing ${ext} in GUARDED_CODE_EXTS`);
  }
});

test('shell: extracts POSIX, function-keyword, next-line brace, one-line, subshell, conditional, and nested functions', () => {
  const script = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    'die() { echo "[ERR] $*" >&2; exit 1; }',
    '',
    'function deploy-prod {',
    '  echo "deploying $1"',
    '}',
    '',
    'function log::info()',
    '{',
    '  printf "[INFO] %s\\n" "$*"',
    '}',
    '',
    'isolated_run() (',
    '  cd /tmp',
    '  echo "subshell"',
    ')',
    '',
    'if [[ "$(uname -s)" == "Darwin" ]]; then',
    '  open_browser() {',
    '    open "$1"',
    '  }',
    'fi',
    '',
    'main() {',
    '  helper_step() {',
    '    echo "nested"',
    '  }',
    '  helper_step',
    '}',
    '',
    'export -f deploy-prod',
  ].join('\n');

  withTempDir((dir) => {
    const file = path.join(dir, 'deploy.sh');
    fs.writeFileSync(file, script, 'utf8');
    const res = generateFileSkeleton(file);

    assert.deepEqual(
      res.items.map((it) => ({
        kind: it.kind,
        name: it.name,
        signature: it.signature,
        start: it.startLine,
        end: it.endLine,
        depth: it.depth,
      })),
      [
        { kind: 'function', name: 'die', signature: 'die()', start: 4, end: 4, depth: 0 },
        { kind: 'function', name: 'deploy-prod', signature: 'function deploy-prod', start: 6, end: 8, depth: 0 },
        { kind: 'function', name: 'log::info', signature: 'function log::info()', start: 10, end: 13, depth: 0 },
        { kind: 'function', name: 'isolated_run', signature: 'isolated_run()', start: 15, end: 18, depth: 0 },
        { kind: 'function', name: 'open_browser', signature: 'open_browser()', start: 21, end: 23, depth: 0 },
        { kind: 'function', name: 'main', signature: 'main()', start: 26, end: 31, depth: 0 },
        { kind: 'function', name: 'helper_step', signature: 'helper_step()', start: 27, end: 29, depth: 1 },
      ]
    );
  });
});

test('shell: resists heredocs, here-strings, parameter expansions, arithmetic bitshifts, quotes, and brace expansions', () => {
  const script = [
    '#!/usr/bin/env bash',
    'setup_config() {',
    '  local count=${#ARGS[@]}',
    '  local trimmed=${VALUE#prefix}',
    '  local fallback="${MISSING:-"{"}"',
    '  local nested="$(echo "unbalanced } inside cmdsub")"',
    '  local single=\'function fake_single() {\'',
    '  local ansi=$\'escaped\\\'{\'',
    '  (( shifted = 1 << 4 ))',
    '  grep -q "ok" <<< "ok"',
    '  echo {a,b,c}',
    '  find . -name "*.tmp" -exec rm -f {} +',
    '  cat <<\'EOF\' > config.json',
    '{',
    '  "note": "function fake_in_heredoc() {"',
    'EOF',
    '  cat <<-INDENT_EOF',
    '	function fake_tab_heredoc() {',
    '	INDENT_EOF',
    '  case "$1" in',
    '    -h|--help)',
    '      echo "help"',
    '      ;;',
    '  esac',
    '}',
    '',
    'after_traps() {',
    '  echo "clean"',
    '}',
  ].join('\n');

  withTempDir((dir) => {
    const file = path.join(dir, 'tricky.bash');
    fs.writeFileSync(file, script, 'utf8');
    const res = generateFileSkeleton(file);

    assert.deepEqual(
      res.items.map((it) => `${it.name}:${it.startLine}-${it.endLine}`),
      ['setup_config:2-25', 'after_traps:27-29']
    );
  });
});

test('shell: supports single-file and cross-directory symbol slicing including hyphen and :: names', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'ops.zsh');
    fs.writeFileSync(
      file,
      [
        '#!/usr/bin/env zsh',
        'log::warn() {',
        '  echo "warn: $1"',
        '}',
        '',
        'deploy-service() {',
        '  inner_check() {',
        '    return 0',
        '  }',
        '  inner_check',
        '}',
      ].join('\n'),
      'utf8'
    );

    const s1 = sliceSymbol(`${file}#log::warn`, undefined, { lineNumbers: true });
    assert.equal(s1.found, true);
    assert.equal(s1.matches[0].startLine, 2);
    assert.equal(s1.matches[0].endLine, 4);

    const s2 = sliceSymbol(dir, 'deploy-service.inner_check', { lineNumbers: true });
    assert.equal(s2.found, true);
    assert.equal(s2.matches[0].startLine, 7);
    assert.equal(s2.matches[0].endLine, 9);
  });
});

test('shell: scanning .sh files lazily loads only langs/shell', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'run.sh');
    fs.writeFileSync(file, 'run_job() {\n  echo ok\n}\n', 'utf8');

    const probe = `
      const skel = require(${JSON.stringify(SKELETON_LIB)});
      skel.generateFileSkeleton(${JSON.stringify(file)});
      const loaded = Object.keys(require.cache)
        .map((p) => p.replace(/\\\\/g, '/'))
        .filter((p) => p.includes('/tools/repo-skeleton/lib/langs/'))
        .map((p) => p.match(/\\/tools\\/repo-skeleton\\/lib\\/langs\\/([^/]+)\\//)[1]);
      process.stdout.write(JSON.stringify([...new Set(loaded)].sort()));
    `;
    const res = spawnSync(process.execPath, ['-e', probe], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), ['shell']);
  });
});
