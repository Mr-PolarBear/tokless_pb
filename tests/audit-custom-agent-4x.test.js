'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  auditProject,
  compareSemver,
  detectAgyCliVersion,
  analyzeSession,
  formatProjectMarkdown,
  formatSessionMarkdown,
  CUSTOM_AGENT_4X_THRESHOLD_VERSION,
  CUSTOM_AGENT_4X_ISSUE_URL
} = require('../lib/audit');

function createIsolatedDirs(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const homeDir = path.join(base, 'home');
  const projDir = path.join(base, 'project');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });
  return { base, homeDir, projDir };
}

test('compareSemver and detectAgyCliVersion handle boundaries and injected versions', () => {
  assert.equal(compareSemver('1.5.16', '1.5.17'), -1);
  assert.equal(compareSemver('1.5.17', '1.5.17'), 0);
  assert.equal(compareSemver('1.5.18', '1.5.17'), 1);
  assert.equal(compareSemver('1.6.0', '1.5.17'), 1);
  assert.equal(compareSemver('2.0.0', '1.5.17'), 1);
  assert.equal(compareSemver('1.10.0', '1.9.9'), 1);
  assert.equal(compareSemver('v1.5.17', '1.5.17'), 0);
  assert.equal(compareSemver('1.5.17-rc.1', '1.5.17'), -1);
  assert.equal(compareSemver('invalid', '1.5.17'), null);
  assert.equal(compareSemver(null, '1.5.17'), null);

  assert.equal(detectAgyCliVersion({ agyVersion: '1.5.17' }), '1.5.17');
  assert.equal(detectAgyCliVersion({ agyVersion: 'antigravity-cli v1.5.20\n' }), '1.5.20');
  assert.equal(detectAgyCliVersion({ agyVersion: null }), null);
});

test('auditProject flags high 4x risk for agy >= 1.5.17 with project custom agent and drops legacy slim-agent advice', () => {
  const { base, homeDir, projDir } = createIsolatedDirs('tokless-4x-proj-');
  try {
    fs.mkdirSync(path.join(projDir, '.agents', 'agents'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, '.agents', 'agents', 'my-coder.md'),
      [
        '---',
        'name: my-coder',
        'inheritMcp: false',
        'tools: [read_file, edit_file]',
        '---',
        'Custom coder instructions.'
      ].join('\n'),
      'utf8'
    );
    fs.mkdirSync(path.join(homeDir, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] }
        }
      }),
      'utf8'
    );

    const report = auditProject(projDir, { homeDir, agyVersion: '1.5.17' });
    const risk = report.mcpAndToolTax.customAgentBillingRisk;

    assert.equal(risk.thresholdVersion, CUSTOM_AGENT_4X_THRESHOLD_VERSION);
    assert.equal(risk.issueUrl, CUSTOM_AGENT_4X_ISSUE_URL);
    assert.equal(risk.agyVersion, '1.5.17');
    assert.equal(risk.isAffectedVersion, true);
    assert.equal(risk.hasRisk, true);
    assert.equal(risk.severity, 'high');
    assert.equal(risk.totalDetected, 1);
    assert.equal(risk.projectAgents.length, 1);
    assert.equal(risk.projectAgents[0].name, 'my-coder');
    assert.equal(risk.projectAgents[0].relPath, '.agents/agents/my-coder.md');
    assert.equal(risk.projectAgents[0].inheritMcp, false);
    assert.equal(risk.pluginAgents.length, 0);

    // Preserve backward-compatible agents array shape
    assert.equal(report.mcpAndToolTax.agents.length, 1);
    assert.equal(report.mcpAndToolTax.agents[0].inheritMcp, false);

    // 4x warning must appear first in suggestions
    assert.ok(report.mcpAndToolTax.suggestions.length >= 1);
    assert.match(report.mcpAndToolTax.suggestions[0], /4x|4 倍/);
    assert.match(report.mcpAndToolTax.suggestions[0], /issues\/1890/);

    const md = formatProjectMarkdown(report);
    assert.match(md, /4x/);
    assert.match(md, /4 倍/);
    assert.match(md, /#1890/);
    assert.match(md, /agy mcp disable/);
    assert.match(md, /my-coder/);
    assert.doesNotMatch(md, /tokless-coder/);
    assert.doesNotMatch(md, /tokless-reviewer/);
    assert.doesNotMatch(md, /inheritMcp:\s*false/);
    assert.doesNotMatch(md, /净身/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('auditProject scans global plugin agents, detects legacy agy-tokless leftovers, and skips disabled plugins', () => {
  const { base, homeDir, projDir } = createIsolatedDirs('tokless-4x-plugin-');
  try {
    const legacyAgentsDir = path.join(homeDir, '.gemini', 'config', 'plugins', 'agy-tokless', 'agents');
    fs.mkdirSync(legacyAgentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyAgentsDir, 'tokless-coder.md'),
      '---\nname: tokless-coder\ninheritMcp: false\n---\nLegacy plugin agent.\n',
      'utf8'
    );

    const disabledPluginAgentsDir = path.join(homeDir, '.gemini', 'config', 'plugins', 'disabled-ext', 'agents');
    fs.mkdirSync(disabledPluginAgentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.gemini', 'config', 'plugins', 'disabled-ext', 'plugin.json'),
      JSON.stringify({ name: 'disabled-ext', disabled: true }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(disabledPluginAgentsDir, 'ignored-agent.md'),
      '---\nname: ignored-agent\n---\nDisabled.\n',
      'utf8'
    );

    const report = auditProject(projDir, { homeDir, agyVersion: '1.5.20' });
    const risk = report.mcpAndToolTax.customAgentBillingRisk;

    assert.equal(report.mcpAndToolTax.agents.length, 0);
    assert.equal(risk.agyVersion, '1.5.20');
    assert.equal(risk.isAffectedVersion, true);
    assert.equal(risk.hasRisk, true);
    assert.equal(risk.severity, 'high');
    assert.equal(risk.projectAgents.length, 0);
    assert.equal(risk.pluginAgents.length, 1);
    assert.equal(risk.pluginAgents[0].name, 'tokless-coder');
    assert.equal(risk.pluginAgents[0].pluginName, 'agy-tokless');
    assert.equal(risk.pluginAgents[0].scope, 'plugin');
    assert.equal(risk.pluginAgents[0].path, '~/.gemini/config/plugins/agy-tokless/agents/tokless-coder.md');
    assert.equal(risk.totalDetected, 1);

    const md = formatProjectMarkdown(report);
    assert.match(md, /npx tokless@latest install/);
    assert.match(md, /agy-tokless/);
    assert.match(md, /#1890/);
    assert.doesNotMatch(md, /ignored-agent/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('auditProject does not false-alarm high risk when agyVersion < 1.5.17', () => {
  const { base, homeDir, projDir } = createIsolatedDirs('tokless-4x-old-');
  try {
    fs.mkdirSync(path.join(projDir, '.agents', 'agents'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, '.agents', 'agents', 'my-coder.md'),
      '---\nname: my-coder\n---\nHelper.\n',
      'utf8'
    );

    const report = auditProject(projDir, { homeDir, agyVersion: '1.5.16' });
    const risk = report.mcpAndToolTax.customAgentBillingRisk;

    assert.equal(risk.agyVersion, '1.5.16');
    assert.equal(risk.isAffectedVersion, false);
    assert.equal(risk.hasRisk, false);
    assert.equal(risk.severity, 'info');
    assert.equal(risk.totalDetected, 1);

    const md = formatProjectMarkdown(report);
    assert.doesNotMatch(md, /高危结论/);
    assert.match(md, /暂低于 `1\.5\.17`/);
    assert.match(md, /#1890/);
    assert.doesNotMatch(md, /inheritMcp:\s*false/);
    assert.doesNotMatch(md, /净身/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('auditProject raises general high-risk warning when agyVersion is null and custom agent exists', () => {
  const { base, homeDir, projDir } = createIsolatedDirs('tokless-4x-null-');
  try {
    fs.mkdirSync(path.join(projDir, '.agents', 'agents'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, '.agents', 'agents', 'my-reviewer.md'),
      '---\nname: my-reviewer\n---\nReviewer.\n',
      'utf8'
    );

    const report = auditProject(projDir, { homeDir, agyVersion: null });
    const risk = report.mcpAndToolTax.customAgentBillingRisk;

    assert.equal(risk.agyVersion, null);
    assert.equal(risk.isAffectedVersion, null);
    assert.equal(risk.hasRisk, true);
    assert.equal(risk.severity, 'high');
    assert.equal(risk.totalDetected, 1);

    const md = formatProjectMarkdown(report);
    assert.match(md, /Antigravity 自定义 Agent 4x 扣额雷区体检/);
    assert.match(md, /未探测到本机版本/);
    assert.match(md, /#1890/);
    assert.match(md, /agy mcp disable/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('auditProject returns info severity reminder when agyVersion >= 1.5.17 and no custom agents exist', () => {
  const { base, homeDir, projDir } = createIsolatedDirs('tokless-4x-info-');
  try {
    const report = auditProject(projDir, { homeDir, agyVersion: '1.5.17' });
    const risk = report.mcpAndToolTax.customAgentBillingRisk;

    assert.equal(risk.agyVersion, '1.5.17');
    assert.equal(risk.isAffectedVersion, true);
    assert.equal(risk.hasRisk, false);
    assert.equal(risk.severity, 'info');
    assert.equal(risk.totalDetected, 0);

    const md = formatProjectMarkdown(report);
    assert.match(md, /Antigravity 自定义 Agent 4x 扣额雷区体检/);
    assert.match(md, /v1\.5\.17/);
    assert.match(md, /--agent/);
    assert.match(md, /#1890/);
    assert.match(md, /agy mcp disable/);
    assert.doesNotMatch(md, /inheritMcp:\s*false/);
    assert.doesNotMatch(md, /净身/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('formatSessionMarkdown recommends agy mcp disable instead of inheritMcp: false for unused MCP', () => {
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

  // Heavy / Eager unused MCP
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
  assert.match(eagerMd, /issues\/1890/);
  assert.doesNotMatch(eagerMd, /inheritMcp:\s*false/);
  assert.doesNotMatch(eagerMd, /净身/);

  // Mild Lazy unused MCP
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
  assert.match(lazyMd, /#1890/);
  assert.doesNotMatch(lazyMd, /inheritMcp:\s*false/);
  assert.doesNotMatch(lazyMd, /净身/);

  // Zero mounted MCP
  const zeroMd = formatSessionMarkdown({
    ...baseReport,
    mcpAudit: {
      detectedFromSessionDb: true,
      mountedCount: 0,
      prefixes: [],
      unusedServerNames: [],
      servers: []
    }
  });
  assert.doesNotMatch(zeroMd, /inheritMcp:\s*false/);
  assert.doesNotMatch(zeroMd, /净身/);
});

test('analyzeSession attaches customAgentWarning only for non-default custom agents and renders warning in markdown', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokless-4x-session-'));
  try {
    const defaultTranscript = path.join(tmpDir, 'default.jsonl');
    fs.writeFileSync(
      defaultTranscript,
      [
        { step_index: 0, type: 'USER_INPUT', created_at: '2026-06-01T10:00:00Z', agent: 'default', content: 'hi' },
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-06-01T10:00:05Z', input_tokens: 1000, output_tokens: 100 }
      ].map(s => JSON.stringify(s)).join('\n') + '\n',
      'utf8'
    );
    const defaultReport = analyzeSession(defaultTranscript, { homeDir: tmpDir });
    assert.equal(defaultReport.customAgentWarning, undefined);
    const defaultMd = formatSessionMarkdown(defaultReport);
    assert.doesNotMatch(defaultMd, /自定义 Agent 4x 扣额预警/);

    const customTranscript = path.join(tmpDir, 'custom.jsonl');
    fs.writeFileSync(
      customTranscript,
      [
        { step_index: 0, type: 'USER_INPUT', created_at: '2026-06-01T10:00:00Z', agent_name: 'my-custom-coder', content: 'fix bug' },
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-06-01T10:00:05Z', input_tokens: 1000, output_tokens: 100 }
      ].map(s => JSON.stringify(s)).join('\n') + '\n',
      'utf8'
    );
    const customReport = analyzeSession(customTranscript, { homeDir: tmpDir });
    assert.ok(customReport.customAgentWarning);
    assert.equal(customReport.customAgentWarning.agentName, 'my-custom-coder');
    assert.equal(customReport.customAgentWarning.multiplier, 4);
    assert.equal(customReport.customAgentWarning.issueUrl, CUSTOM_AGENT_4X_ISSUE_URL);
    assert.equal(customReport.meta.agentName, 'my-custom-coder');

    const customMd = formatSessionMarkdown(customReport);
    assert.match(customMd, /Antigravity 自定义 Agent 4x 扣额预警/);
    assert.match(customMd, /my-custom-coder/);
    assert.match(customMd, /#1890/);
    assert.match(customMd, /agy mcp disable/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auditProject scans global ~/.gemini/config/agents, nested <name>/agent.md & workspace plugin symlinks/disabled state', () => {
  const { base, homeDir, projDir } = createIsolatedDirs('tokless-4x-global-ws-');
  try {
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

    // 2. Workspace nested <name>/agent.md
    const wsNestedAgentDir = path.join(projDir, '.agents', 'agents', 'ws-nested');
    fs.mkdirSync(wsNestedAgentDir, { recursive: true });
    fs.writeFileSync(
      path.join(wsNestedAgentDir, 'agent.md'),
      '---\nname: ws-nested-agent\ntools:\n  - read_file\n---\nWorkspace nested agent.\n',
      'utf8'
    );

    // 3. Disabled workspace plugin (must skip both its agents/ and mcp_config.json)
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
      '---\nname: should-skip\n---\nShould not be scanned.\n',
      'utf8'
    );

    // 4. Symlinked / Junction workspace plugin (must be followed & scanned)
    const realPlugSrc = path.join(base, 'external-plug-src');
    fs.mkdirSync(path.join(realPlugSrc, 'agents', 'linked-nested'), { recursive: true });
    fs.writeFileSync(
      path.join(realPlugSrc, 'plugin.json'),
      JSON.stringify({ name: 'linked-ws-plug' }),
      'utf8'
    );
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

    const report = auditProject(projDir, { homeDir, agyVersion: '1.5.21' });
    const risk = report.mcpAndToolTax.customAgentBillingRisk;

    assert.equal(risk.hasRisk, true);
    assert.equal(risk.severity, 'high');
    assert.equal(risk.globalAgents.length, 2);
    assert.deepEqual(
      risk.globalAgents.map((a) => a.name).sort(),
      ['global-helper', 'nested-global']
    );
    assert.ok(
      risk.globalAgents.some((a) => a.path === '~/.gemini/config/agents/nested-global/agent.md')
    );

    const projectNames = risk.projectAgents.map((a) => a.name).sort();
    assert.ok(projectNames.includes('ws-nested-agent'));
    assert.ok(!projectNames.includes('should-skip'));

    const mcpNames = report.mcpAndToolTax.mcpServers.map((s) => s.name);
    assert.ok(!mcpNames.includes('disabled-ws-mcp'));

    if (symlinkCreated) {
      assert.ok(projectNames.includes('linked-plug-agent'));
      assert.ok(mcpNames.includes('linked-ws-mcp'));
      assert.equal(risk.totalDetected, 4);
    } else {
      assert.equal(risk.totalDetected, 3);
    }

    const md = formatProjectMarkdown(report);
    assert.match(md, /全局自定义/);
    assert.match(md, /global-helper/);
    assert.match(md, /nested-global/);
    assert.match(md, /ws-nested-agent/);
    assert.match(md, /项目自定义 Agent 定义 \(`agents\/`\)/);
    assert.doesNotMatch(md, /should-skip/);
    assert.doesNotMatch(md, /disabled-ws-mcp/);

    // 5. Third-party global plugin agent warning must not be suppressed when project/global agents coexist
    const thirdPartyPlugAgents = path.join(homeDir, '.gemini', 'config', 'plugins', 'third-party-plug', 'agents');
    fs.mkdirSync(thirdPartyPlugAgents, { recursive: true });
    fs.writeFileSync(
      path.join(thirdPartyPlugAgents, 'ext-agent.md'),
      '---\nname: ext-agent\n---\nThird-party plugin agent.\n',
      'utf8'
    );
    const coexistReport = auditProject(projDir, { homeDir, agyVersion: '1.5.21' });
    const coexistAlert = coexistReport.mcpAndToolTax.suggestions.find((s) => s.includes('[4x 扣额雷区告警]'));
    assert.ok(coexistAlert, 'Expected 4x alert when project, global, and third-party plugin agents coexist');
    assert.match(coexistAlert, /第三方插件自定义 Agent 请停用/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
