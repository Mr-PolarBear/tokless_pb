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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokless-ps-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('powershell: routes .ps1/.psm1/.psd1 to langs/powershell and registers in read-guard', () => {
  for (const ext of ['.ps1', '.psm1', '.psd1']) {
    assert.equal(getLanguageDir(ext), 'powershell');
    assert.equal(GUARDED_CODE_EXTS.has(ext), true, `missing ${ext} in GUARDED_CODE_EXTS`);
  }
});

test('powershell: extracts top-level param, functions, scope qualifiers, filter, workflow, class/methods, and enum', () => {
  const ps1 = [
    '[CmdletBinding()]',
    'param(',
    '    [string]$Env = "prod",',
    '    [switch]$DryRun',
    ')',
    '',
    'function Get-AppConfig {',
    '    [CmdletBinding()]',
    '    param([string]$Path)',
    '    return @{ Env = $Env; Path = $Path }',
    '}',
    '',
    'Function script:Invoke-Setup(',
    '    [string]$TargetDir,',
    '    [int]$Timeout = 30',
    ')',
    '{',
    '    function Write-StepLog($Message) {',
    '        Write-Host $Message',
    '    }',
    '    Write-StepLog "init $TargetDir"',
    '}',
    '',
    'filter Select-NonEmpty {',
    '    if ($_) { $_ }',
    '}',
    '',
    'enum DeployStage {',
    '    Build',
    '    Release',
    '}',
    '',
    'class TaskRunner : BaseRunner {',
    '    [string]$Name = "default"',
    '    TaskRunner([string]$name) {',
    '        $this.Name = $name',
    '    }',
    '    static [string[]] GetDefaultArgs() {',
    '        return @("--verbose")',
    '    }',
    '    hidden [void] Execute([int]$code) {',
    '        Write-Host $code',
    '    }',
    '}',
  ].join('\n');

  withTempDir((dir) => {
    const file = path.join(dir, 'deploy.ps1');
    fs.writeFileSync(file, ps1, 'utf8');
    const res = generateFileSkeleton(file);

    assert.deepEqual(
      res.items.map((it) => ({
        kind: it.kind,
        name: it.name,
        start: it.startLine,
        end: it.endLine,
        depth: it.depth,
      })),
      [
        { kind: 'param', name: 'param', start: 2, end: 5, depth: 0 },
        { kind: 'function', name: 'Get-AppConfig', start: 7, end: 11, depth: 0 },
        { kind: 'function', name: 'Invoke-Setup', start: 13, end: 22, depth: 0 },
        { kind: 'function', name: 'Write-StepLog', start: 18, end: 20, depth: 1 },
        { kind: 'filter', name: 'Select-NonEmpty', start: 24, end: 26, depth: 0 },
        { kind: 'enum', name: 'DeployStage', start: 28, end: 31, depth: 0 },
        { kind: 'class', name: 'TaskRunner', start: 33, end: 44, depth: 0 },
        { kind: 'method', name: 'TaskRunner', start: 35, end: 37, depth: 1 },
        { kind: 'method', name: 'GetDefaultArgs', start: 38, end: 40, depth: 1 },
        { kind: 'method', name: 'Execute', start: 41, end: 43, depth: 1 },
      ]
    );

    assert.equal(res.items[0].signature, 'param([string]$Env = "prod", [switch]$DryRun)');
    assert.deepEqual(res.items[2].extraAliases, ['script:Invoke-Setup']);
    assert.ok(res.items[2].signature.includes('script:Invoke-Setup'));
  });
});

test('powershell: resists trailing backslash paths, backtick escapes, here-strings, block comments, and subexpressions', () => {
  const ps1 = [
    '<#',
    '.SYNOPSIS',
    '  function Fake-InHelp {',
    '#>',
    'function Test-Escapes {',
    '    $winPath = "C:\\Program Files\\Demo\\"',
    '    $escaped = "Say `"hello {`""',
    '    $single = \'It\'\'s { unbalanced\'',
    '    $sub = "Status: $(if ($true) { "ok" } else { "fail" })"',
    '    $json = @"',
    '{',
    '  "note": "function Fake-InHereString {"',
    '"@ | ConvertFrom-Json',
    '    $raw = @\'',
    'function Fake-InSingleHere {',
    '\'@',
    '    return $winPath',
    '}',
    '',
    'if ($IsWindows) {',
    '    function Resolve-WinTool {',
    '        return "ok"',
    '    }',
    '}',
    '',
    'function After-Traps {',
    '    return $true',
    '}',
  ].join('\n');

  withTempDir((dir) => {
    const file = path.join(dir, 'escapes.psm1');
    fs.writeFileSync(file, ps1, 'utf8');
    const res = generateFileSkeleton(file);

    assert.deepEqual(
      res.items.map((it) => `${it.name}:${it.startLine}-${it.endLine}:d${it.depth}`),
      ['Test-Escapes:5-18:d0', 'Resolve-WinTool:21-23:d0', 'After-Traps:26-28:d0']
    );
  });
});

test('powershell: supports single-file and cross-directory symbol slicing (bare, scope-qualified, case-insensitive, Class.Method)', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'module.ps1');
    fs.writeFileSync(
      file,
      [
        'function script:Get-BuildInfo {',
        '    return "v1"',
        '}',
        '',
        'class AgentHost {',
        '    [void] Start([int]$port) {',
        '        Write-Host $port',
        '    }',
        '}',
      ].join('\n'),
      'utf8'
    );

    const byBare = sliceSymbol(`${file}#Get-BuildInfo`, undefined, { lineNumbers: true });
    assert.equal(byBare.found, true);
    assert.equal(byBare.matches[0].startLine, 1);
    assert.equal(byBare.matches[0].endLine, 3);

    const byScoped = sliceSymbol(`${file}#script:Get-BuildInfo`, undefined, { lineNumbers: true });
    assert.equal(byScoped.found, true);
    assert.equal(byScoped.matches[0].startLine, 1);

    const byLower = sliceSymbol(dir, 'get-buildinfo', { lineNumbers: true });
    assert.equal(byLower.found, true);
    assert.equal(byLower.matches[0].startLine, 1);

    const byMethod = sliceSymbol(dir, 'AgentHost.Start', { lineNumbers: true });
    assert.equal(byMethod.found, true);
    assert.equal(byMethod.matches[0].startLine, 6);
    assert.equal(byMethod.matches[0].endLine, 8);
  });
});

test('powershell: scanning .ps1 files lazily loads only langs/powershell', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'check.ps1');
    fs.writeFileSync(file, 'function Invoke-Check {\n  return $true\n}\n', 'utf8');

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
    assert.deepEqual(JSON.parse(res.stdout), ['powershell']);
  });
});

test('powershell: handles UTF-8 BOM and CRLF line endings cleanly', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'bom-crlf.ps1');
    const content =
      '\uFEFFparam([string]$Mode = "fast")\r\n\r\nfunction Start-Worker {\r\n    $doc = @"\r\nfunction Fake-InHere {\r\n"@\r\n    return $doc\r\n}\r\n';
    fs.writeFileSync(file, content, 'utf8');
    const res = generateFileSkeleton(file);
    assert.deepEqual(
      res.items.map((it) => `${it.kind}:${it.name}:${it.startLine}-${it.endLine}`),
      ['param:param:1-1', 'function:Start-Worker:3-8']
    );
  });
});

