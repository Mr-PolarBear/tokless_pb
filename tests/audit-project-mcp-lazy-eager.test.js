'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { auditProject, formatProjectMarkdown } = require('../lib/audit');
const { estimateTokens, estimateLazyServerIndexTokens } = require('../tools/agy-audit/lib/analyzer');

function withTempWorkspace(prefix, fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const homeDir = path.join(base, 'home');
  const projDir = path.join(base, 'project');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });
  try {
    return fn({ base, homeDir, projDir });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function writeCachedTools(cacheRoot, dirName, toolSchemas) {
  const dir = path.join(cacheRoot, dirName);
  fs.mkdirSync(dir, { recursive: true });
  let totalChars = 0;
  for (const [toolName, schemaObj] of Object.entries(toolSchemas)) {
    const raw = JSON.stringify(schemaObj);
    totalChars += raw.length;
    fs.writeFileSync(path.join(dir, `${toolName}.json`), raw, 'utf8');
  }
  return totalChars;
}

test('auditProject estimates dual Lazy index and Eager cached schema bounds with plugin prefix mapping', () => {
  withTempWorkspace('tokless-mcp-dual-', ({ homeDir, projDir }) => {
    const cliMcpCache = path.join(homeDir, '.gemini', 'antigravity-cli', 'mcp');
    const appMcpCache = path.join(homeDir, '.gemini', 'antigravity', 'mcp');

    // Global MCP config: 1 cached global server, 1 uncached heavy server, 1 disabled server
    writeJson(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), {
      mcpServers: {
        'fast-ro': { command: 'node', args: ['fast-ro.js'] },
        'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] },
        'disabled-srv': { command: 'node', args: ['off.js'], disabled: true },
      },
    });

    const fastRoChars = writeCachedTools(cliMcpCache, 'fast-ro', {
      batch_search: { description: 'Search code', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
      quick_outline: { description: 'Outline symbols', inputSchema: { type: 'object', properties: { p: { type: 'string' } } } },
      read_slices: { description: 'Read line slices', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    });
    // Optional instructions.md should not inflate tool count
    fs.writeFileSync(path.join(cliMcpCache, 'fast-ro', 'instructions.md'), '# Usage notes\n', 'utf8');

    // Cached schema for disabled server must still yield 0 active tokens
    writeCachedTools(cliMcpCache, 'disabled-srv', {
      unused_tool: { description: 'Disabled', inputSchema: { type: 'object' } },
    });

    // Global plugin with <plugin>_<server> cache dir under CLI cache
    const pluginDir = path.join(homeDir, '.gemini', 'config', 'plugins', 'my-bridge');
    writeJson(path.join(pluginDir, 'plugin.json'), { name: 'my-bridge', version: '1.0.0' });
    writeJson(path.join(pluginDir, 'mcp_config.json'), {
      mcpServers: {
        worker: { command: 'node', args: ['worker.js'] },
      },
    });
    const workerChars = writeCachedTools(cliMcpCache, 'my-bridge_worker', {
      bridge_run: { description: 'Run worker task '.repeat(30), inputSchema: { type: 'object' } },
      bridge_status: { description: 'Check status', inputSchema: { type: 'object' } },
    });

    // Global plugin whose manifest.name differs from dir name, with empty CLI cache falling back to App cache
    const aliasPluginDir = path.join(homeDir, '.gemini', 'config', 'plugins', 'alias-dir');
    writeJson(path.join(aliasPluginDir, 'plugin.json'), { name: 'canonical-plug', version: '1.0.0' });
    writeJson(path.join(aliasPluginDir, 'mcp_config.json'), {
      mcpServers: {
        ctx: { command: 'node', args: ['ctx.js'] },
      },
    });
    fs.mkdirSync(path.join(cliMcpCache, 'canonical-plug_ctx'), { recursive: true }); // empty dir -> skip
    const ctxChars = writeCachedTools(appMcpCache, 'canonical-plug_ctx', {
      ctx_search: { description: 'Search index '.repeat(20), inputSchema: { type: 'object' } },
    });

    const report = auditProject(projDir, { homeDir, agyVersion: '1.5.26' });
    const tax = report.mcpAndToolTax;
    const byName = new Map(tax.mcpServers.map((s) => [s.name, s]));

    assert.equal(tax.totalMcpCount, 5);
    assert.equal(tax.enabledMcpCount, 4);
    assert.equal(tax.cachedMcpCount, 3);

    // 1) Cached global server
    const fastRo = byName.get('fast-ro');
    assert.equal(fastRo.estimateBasis, 'cached_schema');
    assert.equal(fastRo.cacheDirName, 'fast-ro');
    assert.equal(fastRo.cachedToolCount, 3);
    assert.equal(fastRo.lazyEstTokensPerStep, estimateLazyServerIndexTokens(['batch_search', 'quick_outline', 'read_slices']));
    assert.equal(fastRo.eagerEstTokensPerStep, estimateTokens(fastRoChars));
    assert.equal(fastRo.estTokensPerStep, fastRo.eagerEstTokensPerStep);

    // 2) Cached plugin server (<plugin>_<server>)
    const worker = byName.get('worker');
    assert.equal(worker.pluginName, 'my-bridge');
    assert.equal(worker.estimateBasis, 'cached_schema');
    assert.equal(worker.cacheDirName, 'my-bridge_worker');
    assert.equal(worker.cachedToolCount, 2);
    assert.equal(worker.lazyEstTokensPerStep, estimateLazyServerIndexTokens(['bridge_run', 'bridge_status']));
    assert.equal(worker.eagerEstTokensPerStep, estimateTokens(workerChars));

    // 3) Manifest-name prefix fallback across appDataDirs (empty CLI dir -> App dir)
    const ctx = byName.get('ctx');
    assert.equal(ctx.estimateBasis, 'cached_schema');
    assert.equal(ctx.cacheDirName, 'canonical-plug_ctx');
    assert.equal(ctx.cachedToolCount, 1);
    assert.equal(ctx.eagerEstTokensPerStep, estimateTokens(ctxChars));

    // 4) Uncached heavy server falls back to heuristic constants
    const chrome = byName.get('chrome-devtools');
    assert.equal(chrome.estimateBasis, 'name_heuristic');
    assert.equal(chrome.cacheDirName, null);
    assert.equal(chrome.cachedToolCount, null);
    assert.equal(chrome.lazyEstTokensPerStep, 110);
    assert.equal(chrome.eagerEstTokensPerStep, 3000);
    assert.equal(chrome.estTokensPerStep, 3000);

    // 5) Disabled server contributes 0 to both Lazy and Eager totals
    const disabled = byName.get('disabled-srv');
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.lazyEstTokensPerStep, 0);
    assert.equal(disabled.eagerEstTokensPerStep, 0);
    assert.equal(disabled.estTokensPerStep, 0);

    // 6) Totals and backward-compatible fields
    const expectedLazyIndex =
      fastRo.lazyEstTokensPerStep +
      worker.lazyEstTokensPerStep +
      ctx.lazyEstTokensPerStep +
      chrome.lazyEstTokensPerStep;
    const expectedEagerTotal =
      fastRo.eagerEstTokensPerStep +
      worker.eagerEstTokensPerStep +
      ctx.eagerEstTokensPerStep +
      chrome.eagerEstTokensPerStep;
    assert.equal(tax.activeMcpLazyIndexTokensPerStep, expectedLazyIndex);
    assert.equal(tax.lazySharedOverheadEstTokensPerStep, 320);
    assert.equal(tax.activeMcpLazyEstTokensPerStep, expectedLazyIndex + 320);
    assert.equal(tax.activeMcpEagerEstTokensPerStep, expectedEagerTotal);
    assert.equal(tax.activeMcpEstTokensPerStep, expectedEagerTotal);
    assert.equal(
      report.summary.defaultToolAndMcpLazyPerStepTokens,
      tax.builtinDefaultToolsEstTokensPerStep + expectedLazyIndex + 320
    );

    // 7) Markdown renders both Lazy and Eager columns & plugin cache dir labels
    const md = formatProjectMarkdown(report);
    assert.match(md, /Lazy 列表税/);
    assert.match(md, /Eager 全量上界/);
    assert.match(md, /my-bridge_worker/);
    assert.match(md, /canonical-plug_ctx/);
    assert.match(md, /启发式 \(heavy\)/);
  });
});

test('auditProject rejects path-traversal MCP server names in cache lookup and zeroes overhead when none enabled', () => {
  withTempWorkspace('tokless-mcp-safe-', ({ homeDir, projDir }) => {
    const appDir = path.join(homeDir, '.gemini', 'antigravity-cli');
    fs.mkdirSync(path.join(appDir, 'mcp'), { recursive: true });
    writeCachedTools(appDir, 'outside-secret', {
      leak_tool: { description: 'Should never be read via ../ traversal' },
    });

    writeJson(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), {
      mcpServers: {
        '../outside-secret': { command: 'node', args: ['x.js'] },
      },
    });

    const report = auditProject(projDir, { homeDir, agyVersion: '1.5.26' });
    const srv = report.mcpAndToolTax.mcpServers[0];
    assert.equal(srv.cacheDirName, null);
    assert.equal(srv.estimateBasis, 'name_heuristic');
    assert.equal(srv.eagerEstTokensPerStep, 1500);

    // All disabled -> 0 shared overhead and 0 active tokens
    writeJson(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), {
      mcpServers: {
        only_off: { command: 'node', args: ['x.js'], disabled: true },
      },
    });
    const offReport = auditProject(projDir, { homeDir, agyVersion: '1.5.26' });
    assert.equal(offReport.mcpAndToolTax.enabledMcpCount, 0);
    assert.equal(offReport.mcpAndToolTax.lazySharedOverheadEstTokensPerStep, 0);
    assert.equal(offReport.mcpAndToolTax.activeMcpLazyEstTokensPerStep, 0);
    assert.equal(offReport.mcpAndToolTax.activeMcpEagerEstTokensPerStep, 0);
  });
});
