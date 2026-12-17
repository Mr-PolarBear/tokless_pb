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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokless-batch-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('batch: routes .bat/.cmd to langs/batch and registers in read-guard', () => {
  for (const ext of ['.bat', '.cmd']) {
    assert.equal(getLanguageDir(ext), 'batch');
    assert.equal(GUARDED_CODE_EXTS.has(ext), true, `missing ${ext} in GUARDED_CODE_EXTS`);
  }
});

test('batch: extracts subroutine labels, ignores :: / REM / :eof and parenthesized blocks', () => {
  const bat = [
    '@echo off',
    'setlocal enabledelayedexpansion',
    ':: This is a double-colon comment, not a label',
    'REM Regular comment line',
    'echo Note (unclosed paren in message does not stick',
    'if exist foo.txt (',
    '  echo inside block',
    '  :ignored_inside_paren',
    ')',
    'call :check_env',
    'call :build-all',
    'exit /b 0',
    '',
    ':check_env',
    'where node >nul 2>&1 || exit /b 1',
    'exit /b 0',
    '',
    ':build-all',
    'echo Building project...',
    'goto :eof',
    '',
    ':eof',
  ].join('\n');

  withTempDir((dir) => {
    const file = path.join(dir, 'build.cmd');
    fs.writeFileSync(file, bat, 'utf8');
    const res = generateFileSkeleton(file);

    assert.deepEqual(
      res.items.map((it) => ({
        kind: it.kind,
        name: it.name,
        signature: it.signature,
        start: it.startLine,
        end: it.endLine,
      })),
      [
        { kind: 'label', name: 'check_env', signature: ':check_env', start: 14, end: 16 },
        { kind: 'label', name: 'build-all', signature: ':build-all', start: 18, end: 22 },
      ]
    );

    const byBare = sliceSymbol(`${file}#check_env`, undefined, { lineNumbers: true });
    assert.equal(byBare.found, true);
    assert.equal(byBare.matches[0].startLine, 14);
    assert.equal(byBare.matches[0].endLine, 16);

    const byColon = sliceSymbol(dir, ':build-all', { lineNumbers: true });
    assert.equal(byColon.found, true);
    assert.equal(byColon.matches[0].startLine, 18);
  });
});

test('batch: returns empty items cleanly for shim scripts without labels and lazily loads only langs/batch', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'shim.bat');
    fs.writeFileSync(file, '@echo off\nnode "%~dp0\\cli.js" %*\n', 'utf8');

    const res = generateFileSkeleton(file);
    assert.deepEqual(res.items, []);

    const probe = `
      const skel = require(${JSON.stringify(SKELETON_LIB)});
      skel.generateFileSkeleton(${JSON.stringify(file)});
      const loaded = Object.keys(require.cache)
        .map((p) => p.replace(/\\\\/g, '/'))
        .filter((p) => p.includes('/tools/repo-skeleton/lib/langs/'))
        .map((p) => p.match(/\\/tools\\/repo-skeleton\\/lib\\/langs\\/([^/]+)\\//)[1]);
      process.stdout.write(JSON.stringify([...new Set(loaded)].sort()));
    `;
    const proc = spawnSync(process.execPath, ['-e', probe], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(proc.status, 0, proc.stderr);
    assert.deepEqual(JSON.parse(proc.stdout), ['batch']);
  });
});
