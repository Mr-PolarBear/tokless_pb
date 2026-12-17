'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const audit = require('../lib/audit');
const {
  auditProject,
  analyzeSession,
  formatProjectMarkdown,
  formatSessionMarkdown
} = audit;

function withIsolatedDirs(prefix, fn) {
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

test('auditProject removes obsolete 4x risk exports/fields and scans global, nested, and workspace plugin agents', () => {
  assert.equal(audit.compareSemver, undefined);
  assert.equal(audit.detectAgyCliVersion, undefined);
  assert.equal(audit.CUSTOM_AGENT_4X_THRESHOLD_VERSION, undefined);
  assert.equal(audit.CUSTOM_AGENT_4X_ISSUE_URL, undefined);

  withIsolatedDirs('tokless-agents-ws-', ({ base, homeDir, projDir }) => {
    // 1. Personal global custom agents: flat <name>.md and nested <name>/agent.md
    const globalAgentsDir = path.join(homeDir, '.gemini', 'config', 'agents');
    fs.mkdirSync(path.join(globalAgentsDir, 'nested-global'), { recursive: true });
    fs.writeFileSync(
      path.join(globalAgentsDir, 'global-helper.md'),
      '---\nname: global-helper\ninheritMcp: false\n---\nGlobal flat agent.\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(globalAgentsDir, 'nested-global', 'agent.md'),
      '---\ninheritMcp: true\n---\nGlobal nested agent.\n',
      'utf8'
    );

    // 2. Workspace nested <name>/agent.md + global MCP server
    const wsNestedDir = path.join(projDir, '.agents', 'agents', 'ws-nested');
    fs.mkdirSync(wsNestedDir, { recursive: true });
    fs.writeFileSync(
      path.join(wsNestedDir, 'agent.md'),
      '---\nname: ws-nested-agent\ntools:\n  - read_file\n---\nWorkspace nested agent.\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] }
        }
      }),
      'utf8'
    );

    // 3. Disabled workspace plugin (must skip both agents/ and mcp_config.json)
    const disabledWsPlug = path.join(projDir, '.agents', 'plugins', 'disabled-ws-plug');
    fs.mkdirSync(path.join(disabledWsPlug, 'agents'), { recursive: true });
    fs.writeFileSync(
      path.join(disabledWsPlug, 'plugin.json'),
      JSON.stringify({ name: 'disabled-ws-plug', disabled: true }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(disabledWsPlug, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { 'disabled-ws-mcp': { command: 'node', args: ['srv.js'] } } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(disabledWsPlug, 'agents', 'should-skip.md'),
      '---\nname: should-skip\n---\nDisabled.\n',
      'utf8'
    );

    // 4. Symlinked / Junction workspace plugin (must be followed & scanned)
    const realPlugSrc = path.join(base, 'external-plug-src');
    fs.mkdirSync(path.join(realPlugSrc, 'agents', 'linked-nested'), { recursive: true });
    fs.writeFileSync(path.join(realPlugSrc, 'plugin.json'), JSON.stringify({ name: 'linked-ws-plug' }), 'utf8');
    fs.writeFileSync(
      path.join(realPlugSrc, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { 'linked-ws-mcp': { command: 'node', args: ['srv.js'] } } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(realPlugSrc, 'agents', 'linked-nested', 'agent.md'),
      '---\nname: linked-plug-agent\n---\nLinked plugin agent.\n',
      'utf8'
    );
    const linkedWsPlug = path.join(projDir, '.agents', 'plugins', 'linked-ws-plug');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(realPlugSrc, linkedWsPlug, process.platform === 'win32' ? 'junction' : 'dir');
      symlinkCreated = true;
    } catch (_) {
      symlinkCreated = false;
    }

    const report = auditProject(projDir, { homeDir });
    const tax = report.mcpAndToolTax;

    assert.equal(tax.customAgentBillingRisk, undefined);
    assert.equal(report.summary.customAgentRiskSeverity, undefined);
    assert.equal(report.summary.customAgentHasRisk, undefined);
    assert.equal(tax.hasLegacyPluginDir, false);
    assert.equal(tax.pluginAgents.length, 0);

    assert.deepEqual(
      tax.globalAgents.map(a => a.name).sort(),
      ['global-helper', 'nested-global']
    );
    assert.ok(tax.globalAgents.some(a => a.path === '~/.gemini/config/agents/nested-global/agent.md'));
    assert.equal(tax.globalAgents.find(a => a.name === 'global-helper').inheritMcp, false);

    const projectNames = tax.agents.map(a => a.name);
    assert.ok(projectNames.includes('ws-nested-agent'));
    assert.ok(!projectNames.includes('should-skip'));

    const mcpNames = tax.mcpServers.map(s => s.name);
    assert.ok(!mcpNames.includes('disabled-ws-mcp'));
    if (symlinkCreated) {
      assert.ok(projectNames.includes('linked-plug-agent'));
      assert.ok(mcpNames.includes('linked-ws-mcp'));
    }

    const md = formatProjectMarkdown(report);
    assert.match(md, /\| 默认会话 \|/);
    assert.match(md, /项目自定义 Agent 定义 \(`agents\/`\)/);
    assert.match(md, /全局与插件自定义 Agent 清单/);
    assert.match(md, /global-helper/);
    assert.match(md, /nested-global/);
    assert.match(md, /ws-nested-agent/);
    assert.match(md, /agy mcp disable chrome-devtools/);
    assert.doesNotMatch(md, /should-skip|disabled-ws-mcp/);
    assert.doesNotMatch(md, /4x|4 倍|#1890|issues\/1890|1\.5\.17|1 倍原价|1x 原价|扣额雷区/);
  });
});

test('auditProject scans global plugin agents, skips disabled plugins, and detects legacy agy-tokless dir', () => {
  withIsolatedDirs('tokless-agents-plugin-', ({ homeDir, projDir }) => {
    const pluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
    const legacyAgentsDir = path.join(pluginsDir, 'agy-tokless', 'agents');
    fs.mkdirSync(legacyAgentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyAgentsDir, 'tokless-coder.md'),
      '---\nname: tokless-coder\ninheritMcp: false\n---\nLegacy plugin agent.\n',
      'utf8'
    );

    // Disabled via plugin.json manifest
    const disabledManifestDir = path.join(pluginsDir, 'disabled-ext', 'agents');
    fs.mkdirSync(disabledManifestDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginsDir, 'disabled-ext', 'plugin.json'),
      JSON.stringify({ name: 'disabled-ext', disabled: true }),
      'utf8'
    );
    fs.writeFileSync(path.join(disabledManifestDir, 'ignored-a.md'), '---\nname: ignored-a\n---\n', 'utf8');

    // Disabled via global config.json override
    const disabledOverrideDir = path.join(pluginsDir, 'override-off', 'agents');
    fs.mkdirSync(disabledOverrideDir, { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.gemini', 'config', 'config.json'),
      JSON.stringify({ plugins: { 'override-off': { enabled: false } } }),
      'utf8'
    );
    fs.writeFileSync(path.join(disabledOverrideDir, 'ignored-b.md'), '---\nname: ignored-b\n---\n', 'utf8');

    const report = auditProject(projDir, { homeDir });
    const tax = report.mcpAndToolTax;

    assert.equal(tax.hasLegacyPluginDir, true);
    assert.equal(tax.pluginAgents.length, 1);
    assert.deepEqual(tax.pluginAgents[0], {
      name: 'tokless-coder',
      pluginName: 'agy-tokless',
      scope: 'plugin',
      path: '~/.gemini/config/plugins/agy-tokless/agents/tokless-coder.md',
      inheritMcp: false
    });
    assert.ok(tax.suggestions.some(s => s.includes('agy-tokless') && s.includes('npx tokless@latest install')));

    const md = formatProjectMarkdown(report);
    assert.match(md, /tokless-coder/);
    assert.match(md, /npx tokless@latest install/);
    assert.doesNotMatch(md, /ignored-a|ignored-b/);
    assert.doesNotMatch(md, /4x|4 倍|#1890|issues\/1890|1\.5\.17|1 倍原价|扣额雷区/);

    // Empty legacy agy-tokless dir (without agents/) must still be flagged
    fs.rmSync(legacyAgentsDir, { recursive: true, force: true });
    const emptyLegacyReport = auditProject(projDir, { homeDir });
    assert.equal(emptyLegacyReport.mcpAndToolTax.hasLegacyPluginDir, true);
    assert.equal(emptyLegacyReport.mcpAndToolTax.pluginAgents.length, 0);
    assert.ok(
      emptyLegacyReport.mcpAndToolTax.suggestions.some(s => s.includes('npx tokless@latest install'))
    );
  });
});

test('formatSessionMarkdown recommends agy mcp disable instead of inheritMcp: false without 4x wording', () => {
  const baseReport = {
    meta: {
      conversationId: '11111111-2222-3333-4444-555555555555',
      shortId: '11111111',
      title: 'Unused MCP Session',
      workspace: '',
      logType: 'transcript_full',
      logBytes: 1024
    },
    stats: {
      durationSec: 30,
      totalTurns: 1,
      totalSteps: 2,
      plannerSteps: 1,
      totalToolCalls: 0,
      readTotalCount: 0,
      blindReadCount: 0,
      rangedReadCount: 0,
      totalToolInputChars: 0,
      totalToolInputBytes: 0,
      totalToolInputEstTokens: 0,
      totalToolOutputChars: 0,
      totalToolOutputBytes: 0,
      totalToolOutputEstTokens: 0,
      hasUsageMetrics: false,
      compactionCount: 0
    },
    slowestSteps: [],
    turnDeltas: [],
    checkpoints: [],
    cacheCliffs: [],
    modelBreakdown: [],
    toolBreakdown: {},
    topBloats: []
  };

  const eagerMd = formatSessionMarkdown({
    ...baseReport,
    mcpAudit: {
      detectedFromSessionDb: true,
      mountedCount: 1,
      prefixes: ['mcp_chrome-devtools_'],
      unusedServerNames: ['chrome-devtools'],
      unusedLazyOnly: false,
      unusedEstTokensPerStep: 3000,
      unusedEstSessionTaxTokens: 3000,
      sharedOverheadEstTokensPerStep: 0,
      servers: [
        {
          name: 'chrome-devtools',
          prefix: 'mcp_chrome-devtools_',
          loadingMode: 'eager',
          eagerToolCount: 10,
          lazyToolCount: 0,
          callCount: 0,
          invokedTools: [],
          estTokensPerStep: 3000
        }
      ]
    }
  });
  assert.match(eagerMd, /agy mcp disable chrome-devtools/);
  assert.doesNotMatch(eagerMd, /inheritMcp:\s*false|4x|4 倍|1x 原价|#1890|issues\/1890/);

  const lazyMd = formatSessionMarkdown({
    ...baseReport,
    mcpAudit: {
      detectedFromSessionDb: true,
      mountedCount: 1,
      prefixes: ['mcp_docs-mcp_'],
      unusedServerNames: ['docs-mcp'],
      unusedLazyOnly: true,
      unusedEstTokensPerStep: 280,
      unusedServersEstTokensPerStep: 20,
      unusedSharedOverheadPerStep: 260,
      unusedEstSessionTaxTokens: 280,
      sharedOverheadEstTokensPerStep: 260,
      servers: [
        {
          name: 'docs-mcp',
          prefix: 'mcp_docs-mcp_',
          loadingMode: 'lazy',
          eagerToolCount: 0,
          lazyToolCount: 2,
          callCount: 0,
          invokedTools: [],
          estTokensPerStep: 20
        }
      ]
    }
  });
  assert.match(lazyMd, /agy mcp disable docs-mcp/);
  assert.doesNotMatch(lazyMd, /inheritMcp:\s*false|4x|4 倍|1x 原价|#1890|issues\/1890/);
});

test('analyzeSession retains meta.agentName without customAgentWarning or 4x markdown warning', () => {
  withIsolatedDirs('tokless-session-agent-', ({ base }) => {
    const defaultTranscript = path.join(base, 'default.jsonl');
    fs.writeFileSync(
      defaultTranscript,
      [
        { step_index: 0, type: 'USER_INPUT', created_at: '2026-06-01T10:00:00Z', agent: 'default', content: 'hi' },
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-06-01T10:00:05Z', input_tokens: 1000, output_tokens: 100 }
      ].map(s => JSON.stringify(s)).join('\n') + '\n',
      'utf8'
    );
    const defaultReport = analyzeSession(defaultTranscript, { homeDir: base });
    assert.equal(defaultReport.meta.agentName, undefined);
    assert.equal(defaultReport.customAgentWarning, undefined);

    const customTranscript = path.join(base, 'custom.jsonl');
    fs.writeFileSync(
      customTranscript,
      [
        { step_index: 0, type: 'USER_INPUT', created_at: '2026-06-01T10:00:00Z', agent_name: 'my-custom-coder', content: 'fix bug' },
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-06-01T10:00:05Z', input_tokens: 1000, output_tokens: 100 }
      ].map(s => JSON.stringify(s)).join('\n') + '\n',
      'utf8'
    );
    const customReport = analyzeSession(customTranscript, { homeDir: base });
    assert.equal(customReport.meta.agentName, 'my-custom-coder');
    assert.equal(customReport.customAgentWarning, undefined);

    const customMd = formatSessionMarkdown(customReport);
    assert.match(customMd, /^- \*\*会话 Agent\*\*: `my-custom-coder`$/m);
    assert.doesNotMatch(customMd, /4x|4 倍|1x 原价|1 倍原价|#1890|issues\/1890|扣额预警/);
  });
});
