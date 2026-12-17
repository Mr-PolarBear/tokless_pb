'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { estimateTokens, estimateLazyServerIndexTokens } = require('./analyzer');
const { isSafeSingleDirName } = require('./paths');

const CONFIG_DIR_NAMES = ['.agents', '.agent', '_agents', '_agent'];

function parseFrontmatterTrigger(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;
  for (const line of match[1].split(/\r?\n/)) {
    const m = line.match(/^\s*trigger\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?\s*$/i);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

function canonicalDocKey(filePath) {
  try {
    const rp = fs.realpathSync(filePath);
    return process.platform === 'win32' ? rp.toLowerCase() : rp;
  } catch (_) {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }
}

// Baseline per-step schema token estimates
const DEFAULT_BUILTIN_TOOLS_EST_TOKENS = 4200;
const DEFAULT_SUBAGENT_READONLY_EST_TOKENS = 900;
const HEAVY_MCP_EST_TOKENS = 3000;
const STANDARD_MCP_EST_TOKENS = 1500;
const HEAVY_MCP_LAZY_EST_TOKENS = 110;
const STANDARD_MCP_LAZY_EST_TOKENS = 50;
const MCP_LAZY_SHARED_OVERHEAD_EST_TOKENS = 320; // <mcp_servers> preamble (~80) + 3 bridge tools (~240)
const MCP_CACHE_PRODUCT_DIRS = ['antigravity-cli', 'antigravity', 'antigravity-ide'];
const HEAVY_MCP_NAME_RE = /chrome|devtools|playwright|puppeteer|browser|github|gitlab|atlassian|jira|confluence|linear|figma|notion|supabase|postgres|mysql|sqlite|databricks|looker/i;

const KNOWN_TOOL_EST_TOKENS = {
  read_file: 220,
  view_file: 220,
  write_file: 260,
  edit_file: 280,
  run_command: 320,
  manage_task: 220,
  search_web: 160,
  ask_question: 220,
  swarm: 580,
  run_workflow: 360
};

function stripJsonCommentsAndTrailingCommas(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let out = '';
  let inStr = false;
  let quote = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (ch === '\\' && i + 1 < raw.length) {
        out += raw[++i];
      } else if (ch === quote) {
        inStr = false;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(stripJsonCommentsAndTrailingCommas(raw));
  } catch {
    return null;
  }
}

function parseAgentMarkdown(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const norm = raw.replace(/\r\n/g, '\n');
  let frontmatterText = '';
  let bodyText = norm;

  const fmMatch = norm.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fmMatch) {
    frontmatterText = fmMatch[1];
    bodyText = fmMatch[2];
  }

  const fm = {};
  if (frontmatterText) {
    const lines = frontmatterText.split('\n');
    let currentListKey = null;
    for (const line of lines) {
      const listItemMatch = line.match(/^\s*-\s+(.+?)\s*$/);
      if (listItemMatch && currentListKey) {
        if (!Array.isArray(fm[currentListKey])) fm[currentListKey] = [];
        fm[currentListKey].push(listItemMatch[1].replace(/^['"]|['"]$/g, '').trim());
        continue;
      }
      const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!kvMatch) continue;
      const key = kvMatch[1];
      const valRaw = kvMatch[2].trim();
      currentListKey = null;

      if (valRaw === '') {
        currentListKey = key;
        fm[key] = [];
      } else if (valRaw.startsWith('[') && valRaw.endsWith(']')) {
        const inner = valRaw.slice(1, -1).trim();
        fm[key] = inner
          ? inner.split(',').map(s => s.replace(/^['"]|['"]$/g, '').trim()).filter(Boolean)
          : [];
      } else if (valRaw === 'true') {
        fm[key] = true;
      } else if (valRaw === 'false') {
        fm[key] = false;
      } else {
        fm[key] = valRaw.replace(/^['"]|['"]$/g, '');
      }
    }
  }

  return { frontmatter: fm, bodyText };
}

function estimateToolsSchemaTokens(toolsField, isMainAgent) {
  if (Array.isArray(toolsField)) {
    if (toolsField.length === 0) return 0;
    return toolsField.reduce((sum, name) => sum + (KNOWN_TOOL_EST_TOKENS[name] || 240), 0);
  }
  return isMainAgent ? DEFAULT_BUILTIN_TOOLS_EST_TOKENS : DEFAULT_SUBAGENT_READONLY_EST_TOKENS;
}

function resolveMcpCacheRoots(homeDir, options = {}) {
  const roots = [];
  const seen = new Set();
  const pushRoot = (dir) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        roots.push(resolved);
      }
    } catch (_) {
      // Ignore inaccessible cache dirs
    }
  };

  if (options.dataDir) {
    pushRoot(path.join(String(options.dataDir), 'mcp'));
  } else if (!options.homeDir && process.env.AGY_DATA_DIR) {
    pushRoot(path.join(String(process.env.AGY_DATA_DIR), 'mcp'));
  }

  for (const dirName of MCP_CACHE_PRODUCT_DIRS) {
    pushRoot(path.join(homeDir, '.gemini', dirName, 'mcp'));
  }
  return roots;
}

function readCachedMcpSchemaDir(cacheDirPath, cacheDirName) {
  let entries;
  try {
    entries = fs.readdirSync(cacheDirPath, { withFileTypes: true });
  } catch (_) {
    return null;
  }

  const toolNames = [];
  let schemaBytes = 0;
  let schemaChars = 0;
  let hasInstructions = false;
  let instructionsBytes = 0;

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(cacheDirPath, entry.name);
    if (entry.name.toLowerCase().endsWith('.json')) {
      const toolName = entry.name.slice(0, -5);
      if (!toolName) continue;
      try {
        const content = fs.readFileSync(fullPath, 'utf8');
        schemaBytes += Buffer.byteLength(content, 'utf8');
        schemaChars += content.length;
        toolNames.push(toolName);
      } catch (_) {
        try {
          const sz = fs.statSync(fullPath).size;
          schemaBytes += sz;
          schemaChars += sz;
          toolNames.push(toolName);
        } catch (__) {
          // Skip unreadable schema file
        }
      }
    } else if (entry.name.toLowerCase() === 'instructions.md') {
      try {
        instructionsBytes = fs.statSync(fullPath).size;
        hasInstructions = true;
      } catch (_) {
        // Ignore stat error
      }
    }
  }

  if (toolNames.length === 0) {
    return null;
  }

  toolNames.sort((a, b) => a.localeCompare(b));
  return {
    cacheDirName,
    toolCount: toolNames.length,
    toolNames,
    schemaBytes,
    schemaChars,
    hasInstructions,
    instructionsBytes,
    lazyEstTokens: estimateLazyServerIndexTokens(toolNames),
    eagerEstTokens: Math.max(1, estimateTokens(schemaChars)),
  };
}

function lookupCachedMcpSchema(serverName, pluginPrefixes, cacheRoots) {
  if (!Array.isArray(cacheRoots) || cacheRoots.length === 0) return null;

  const candidates = [];
  const seenCandidates = new Set();
  const addCandidate = (dirName) => {
    if (!dirName || !isSafeSingleDirName(dirName) || seenCandidates.has(dirName)) return;
    seenCandidates.add(dirName);
    candidates.push(dirName);
  };

  if (Array.isArray(pluginPrefixes)) {
    for (const prefix of pluginPrefixes) {
      if (prefix && typeof prefix === 'string') {
        addCandidate(`${prefix}_${serverName}`);
      }
    }
  }
  addCandidate(serverName);

  for (const candidate of candidates) {
    for (const root of cacheRoots) {
      const targetDir = path.join(root, candidate);
      try {
        if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) continue;
      } catch (_) {
        continue;
      }
      const info = readCachedMcpSchemaDir(targetDir, candidate);
      if (info) return info;
    }
  }
  return null;
}

function collectMcpServersFromFile(filePath, scope, displaySource, outList, extra = {}) {
  const parsed = readJsonSafe(filePath);
  if (!parsed || typeof parsed !== 'object') return;
  const serversMap = parsed.mcpServers && typeof parsed.mcpServers === 'object'
    ? parsed.mcpServers
    : null;
  if (!serversMap) return;

  const pluginName = extra.pluginName || null;
  const pluginPrefixes = Array.isArray(extra.pluginPrefixes)
    ? extra.pluginPrefixes
    : (pluginName ? [pluginName] : []);
  const cacheRoots = Array.isArray(extra.cacheRoots) ? extra.cacheRoots : [];

  for (const [serverName, cfg] of Object.entries(serversMap)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const enabled = cfg.disabled !== true;
    const transport = cfg.url || cfg.serverUrl ? 'http' : 'stdio';
    const isHeavy = HEAVY_MCP_NAME_RE.test(serverName) ||
      (typeof cfg.command === 'string' && HEAVY_MCP_NAME_RE.test(cfg.command)) ||
      (Array.isArray(cfg.args) && cfg.args.some(a => HEAVY_MCP_NAME_RE.test(String(a))));
    const tier = isHeavy ? 'heavy' : 'standard';

    const cached = lookupCachedMcpSchema(serverName, pluginPrefixes, cacheRoots);
    const estimateBasis = cached ? 'cached_schema' : 'name_heuristic';
    const rawEagerTokens = cached
      ? cached.eagerEstTokens
      : (isHeavy ? HEAVY_MCP_EST_TOKENS : STANDARD_MCP_EST_TOKENS);
    const rawLazyTokens = cached
      ? cached.lazyEstTokens
      : (isHeavy ? HEAVY_MCP_LAZY_EST_TOKENS : STANDARD_MCP_LAZY_EST_TOKENS);

    const eagerEstTokensPerStep = enabled ? rawEagerTokens : 0;
    const lazyEstTokensPerStep = enabled ? rawLazyTokens : 0;

    outList.push({
      name: serverName,
      pluginName,
      cacheDirName: cached ? cached.cacheDirName : null,
      scope,
      source: displaySource,
      transport,
      enabled,
      tier,
      cachedToolCount: cached ? cached.toolCount : null,
      cachedSchemaBytes: cached ? cached.schemaBytes : null,
      estimateBasis,
      lazyEstTokensPerStep,
      eagerEstTokensPerStep,
      estTokensPerStep: eagerEstTokensPerStep
    });
  }
}

function collectAgentFilesInDir(agentsDir) {
  const results = [];
  if (!agentsDir) return results;
  try {
    if (!fs.existsSync(agentsDir) || !fs.statSync(agentsDir).isDirectory()) return results;
  } catch (_) {
    return results;
  }

  let entries;
  try {
    entries = fs.readdirSync(agentsDir, { withFileTypes: true });
  } catch (_) {
    return results;
  }

  const seenFullPaths = new Set();
  for (const entry of entries) {
    const entryPath = path.resolve(agentsDir, entry.name);
    let stat;
    try {
      stat = fs.statSync(entryPath);
    } catch (_) {
      continue;
    }

    if (stat.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      if (seenFullPaths.has(entryPath)) continue;
      seenFullPaths.add(entryPath);
      results.push({
        fullPath: entryPath,
        defaultName: path.basename(entry.name, path.extname(entry.name)),
        displayRel: entry.name
      });
    } else if (stat.isDirectory()) {
      // 官方支持两种自定义 Agent 布局: agents/<name>.md 与 agents/<name>/agent.md
      let subEntries;
      try {
        subEntries = fs.readdirSync(entryPath, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      for (const sub of subEntries) {
        if (sub.name.toLowerCase() !== 'agent.md') continue;
        const subFullPath = path.resolve(entryPath, sub.name);
        try {
          if (!fs.statSync(subFullPath).isFile()) continue;
        } catch (_) {
          continue;
        }
        if (seenFullPaths.has(subFullPath)) break;
        seenFullPaths.add(subFullPath);
        results.push({
          fullPath: subFullPath,
          defaultName: entry.name,
          displayRel: `${entry.name}/${sub.name}`
        });
        break;
      }
    }
  }

  return results;
}

function auditMcpAndTools(rootDir, options = {}) {
  const homeDir = options.homeDir ? path.resolve(options.homeDir) : os.homedir();
  const mcpCacheRoots = resolveMcpCacheRoots(homeDir, options);
  const mcpServers = [];

  // 1. Global ~/.gemini/config/mcp_config.json
  const globalMcpPath = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
  collectMcpServersFromFile(
    globalMcpPath,
    'global',
    '~/.gemini/config/mcp_config.json',
    mcpServers,
    { cacheRoots: mcpCacheRoots }
  );

  // 2. Global enabled plugins ~/.gemini/config/plugins/*/mcp_config.json & agents/
  const globalConfig = readJsonSafe(path.join(homeDir, '.gemini', 'config', 'config.json')) || {};
  const pluginStateMap = (globalConfig.plugins && typeof globalConfig.plugins === 'object')
    ? globalConfig.plugins
    : {};
  const pluginAgents = [];
  const pluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  let hasLegacyPluginDir = false;
  try {
    const legacyStat = fs.lstatSync(path.join(pluginsDir, 'agy-tokless'));
    hasLegacyPluginDir = legacyStat.isDirectory() || legacyStat.isSymbolicLink();
  } catch (_) {
    hasLegacyPluginDir = false;
  }
  if (fs.existsSync(pluginsDir) && fs.statSync(pluginsDir).isDirectory()) {
    for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const pDir = path.join(pluginsDir, entry.name);
      try {
        if (!fs.statSync(pDir).isDirectory()) continue;
      } catch (_) {
        continue;
      }
      const manifest = readJsonSafe(path.join(pDir, 'plugin.json'));
      const userOverride = pluginStateMap[entry.name];
      const isEnabled = userOverride && typeof userOverride.enabled === 'boolean'
        ? userOverride.enabled
        : !(manifest && manifest.disabled === true);
      if (!isEnabled) continue;

      const pluginPrefixes = [];
      if (manifest && typeof manifest.name === 'string' && manifest.name.trim()) {
        pluginPrefixes.push(manifest.name.trim());
      }
      if (!pluginPrefixes.includes(entry.name)) {
        pluginPrefixes.push(entry.name);
      }

      collectMcpServersFromFile(
        path.join(pDir, 'mcp_config.json'),
        'plugin',
        `~/.gemini/config/plugins/${entry.name}/mcp_config.json`,
        mcpServers,
        {
          pluginName: entry.name,
          pluginPrefixes,
          cacheRoots: mcpCacheRoots,
        }
      );

      const pAgentsDir = path.join(pDir, 'agents');
      for (const item of collectAgentFilesInDir(pAgentsDir)) {
        let frontmatter = {};
        try {
          ({ frontmatter } = parseAgentMarkdown(item.fullPath));
        } catch (_) {
          frontmatter = {};
        }
        const agentName = frontmatter.name || item.defaultName;
        pluginAgents.push({
          name: agentName,
          pluginName: entry.name,
          scope: 'plugin',
          path: `~/.gemini/config/plugins/${entry.name}/agents/${item.displayRel}`,
          inheritMcp: frontmatter.inheritMcp === false ? false : true
        });
      }
    }
  }

  // 2b. Personal global custom agents ~/.gemini/config/agents/<name>.md or <name>/agent.md
  const globalAgents = [];
  const globalAgentsDir = path.join(homeDir, '.gemini', 'config', 'agents');
  for (const item of collectAgentFilesInDir(globalAgentsDir)) {
    let frontmatter = {};
    try {
      ({ frontmatter } = parseAgentMarkdown(item.fullPath));
    } catch (_) {
      frontmatter = {};
    }
    const agentName = frontmatter.name || item.defaultName;
    globalAgents.push({
      name: agentName,
      scope: 'global',
      path: `~/.gemini/config/agents/${item.displayRel}`,
      inheritMcp: frontmatter.inheritMcp === false ? false : true
    });
  }

  // 3. Workspace MCP configs (.mcp.json, .agents/.agent/_agents/_agent mcp_config.json & workspace plugins, plugin root)
  const workspaceMcpCandidates = [{ p: path.join(rootDir, '.mcp.json'), label: '.mcp.json' }];
  const agentDirs = [];
  for (const cfgName of CONFIG_DIR_NAMES) {
    const cfgDir = path.join(rootDir, cfgName);
    if (!fs.existsSync(cfgDir) || !fs.statSync(cfgDir).isDirectory()) continue;
    workspaceMcpCandidates.push({
      p: path.join(cfgDir, 'mcp_config.json'),
      label: `${cfgName}/mcp_config.json`,
    });
    agentDirs.push(path.join(cfgDir, 'agents'));

    const wsPluginsDir = path.join(cfgDir, 'plugins');
    if (fs.existsSync(wsPluginsDir) && fs.statSync(wsPluginsDir).isDirectory()) {
      for (const pEntry of fs.readdirSync(wsPluginsDir, { withFileTypes: true })) {
        if (!pEntry.isDirectory() && !pEntry.isSymbolicLink()) continue;
        const pRoot = path.join(wsPluginsDir, pEntry.name);
        try {
          if (!fs.statSync(pRoot).isDirectory()) continue;
        } catch (_) {
          continue;
        }
        const manifest = readJsonSafe(path.join(pRoot, 'plugin.json'));
        const userOverride = pluginStateMap[pEntry.name];
        const isEnabled = userOverride && typeof userOverride.enabled === 'boolean'
          ? userOverride.enabled
          : !(manifest && manifest.disabled === true);
        if (!isEnabled) continue;

        const wsPluginPrefixes = [];
        if (manifest && typeof manifest.name === 'string' && manifest.name.trim()) {
          wsPluginPrefixes.push(manifest.name.trim());
        }
        if (!wsPluginPrefixes.includes(pEntry.name)) {
          wsPluginPrefixes.push(pEntry.name);
        }

        workspaceMcpCandidates.push({
          p: path.join(pRoot, 'mcp_config.json'),
          label: `${cfgName}/plugins/${pEntry.name}/mcp_config.json`,
          pluginName: pEntry.name,
          pluginPrefixes: wsPluginPrefixes,
        });
        agentDirs.push(path.join(pRoot, 'agents'));
      }
    }
  }
  const rootPluginManifestPath = path.join(rootDir, 'plugin.json');
  if (fs.existsSync(rootPluginManifestPath)) {
    const rootManifest = readJsonSafe(rootPluginManifestPath);
    const rootPluginName =
      rootManifest && typeof rootManifest.name === 'string' && rootManifest.name.trim()
        ? rootManifest.name.trim()
        : null;
    workspaceMcpCandidates.push({
      p: path.join(rootDir, 'mcp_config.json'),
      label: 'mcp_config.json',
      pluginName: rootPluginName,
      pluginPrefixes: rootPluginName ? [rootPluginName] : [],
    });
    agentDirs.push(path.join(rootDir, 'agents'));
  }
  for (const item of workspaceMcpCandidates) {
    collectMcpServersFromFile(item.p, 'workspace', item.label, mcpServers, {
      pluginName: item.pluginName || null,
      pluginPrefixes: item.pluginPrefixes || [],
      cacheRoots: mcpCacheRoots,
    });
  }

  const enabledMcpServers = mcpServers.filter(s => s.enabled);
  const cachedMcpCount = enabledMcpServers.filter(s => s.estimateBasis === 'cached_schema').length;
  const activeMcpEagerEstTokensPerStep = enabledMcpServers.reduce(
    (sum, s) => sum + s.eagerEstTokensPerStep,
    0
  );
  const activeMcpEstTokensPerStep = activeMcpEagerEstTokensPerStep;
  const activeMcpLazyIndexTokensPerStep = enabledMcpServers.reduce(
    (sum, s) => sum + s.lazyEstTokensPerStep,
    0
  );
  const lazySharedOverheadEstTokensPerStep =
    enabledMcpServers.length > 0 ? MCP_LAZY_SHARED_OVERHEAD_EST_TOKENS : 0;
  const activeMcpLazyEstTokensPerStep =
    activeMcpLazyIndexTokensPerStep + lazySharedOverheadEstTokensPerStep;

  const defaultToolAndMcpPerStep = DEFAULT_BUILTIN_TOOLS_EST_TOKENS + activeMcpEagerEstTokensPerStep;
  const defaultSessionLazyEstTokensPerStep =
    DEFAULT_BUILTIN_TOOLS_EST_TOKENS + activeMcpLazyEstTokensPerStep;
  const est30StepSnowballTokens = defaultToolAndMcpPerStep * 30;
  const est30StepLazySnowballTokens = defaultSessionLazyEstTokensPerStep * 30;

  // 4. Scan project agent definitions (.agents/.agent/_agents/_agent/agents/ and workspace plugin agents/)

  const agents = [];
  const seenAgentPaths = new Set();
  for (const aDir of agentDirs) {
    for (const item of collectAgentFilesInDir(aDir)) {
      if (seenAgentPaths.has(item.fullPath)) continue;
      seenAgentPaths.add(item.fullPath);

      const { frontmatter, bodyText } = parseAgentMarkdown(item.fullPath);
      const relPath = path.relative(rootDir, item.fullPath).replace(/\\/g, '/');
      const agentName = frontmatter.name || item.defaultName;
      const inheritMcp = frontmatter.inheritMcp === false ? false : true;
      const isMainAgent = frontmatter.mainAgent !== false;
      const hasExplicitTools = Array.isArray(frontmatter.tools);
      const toolsList = hasExplicitTools ? frontmatter.tools : null;
      const toolCount = hasExplicitTools ? toolsList.length : null;
      const toolsEstTokens = estimateToolsSchemaTokens(toolsList, isMainAgent);
      const mcpEstTokens = inheritMcp ? activeMcpEstTokensPerStep : 0;
      const promptEstTokens = estimateTokens(bodyText.trim().length);
      const toolAndMcpPerStep = toolsEstTokens + mcpEstTokens;
      const savedPerStepTokens = Math.max(0, defaultToolAndMcpPerStep - toolAndMcpPerStep);

      agents.push({
        name: agentName,
        relativePath: relPath,
        inheritMcp,
        mainAgent: Boolean(frontmatter.mainAgent),
        subagent: frontmatter.subagent !== false,
        hasExplicitTools,
        tools: toolsList,
        toolCount,
        toolsEstTokens,
        mcpEstTokens,
        promptEstTokens,
        toolAndMcpPerStep,
        totalPerStepEstTokens: toolAndMcpPerStep + promptEstTokens,
        savedPerStepTokens
      });
    }
  }

  const suggestions = [];

  if (hasLegacyPluginDir) {
    suggestions.push(
      '检测到旧版插件目录 `~/.gemini/config/plugins/agy-tokless`，建议重跑 `npx tokless@latest install` 自动清理并迁移至 `~/.gemini/config/plugins/tokless`。'
    );
  }

  if (enabledMcpServers.length > 0) {
    const sampleDisableCmd = enabledMcpServers
      .slice(0, 2)
      .map(s => `agy mcp disable ${s.name}`)
      .join('` / `');
    const cacheCoverageNote = cachedMcpCount > 0
      ? `（其中 ${cachedMcpCount}/${enabledMcpServers.length} 个已按本机缓存 schema 字节数实算）`
      : '';
    suggestions.push(
      `检测到 ${enabledMcpServers.length} 个已启用 MCP Server${cacheCoverageNote}：按默认 Lazy 列表挂载每步约 ${activeMcpLazyEstTokensPerStep.toLocaleString('en-US')} Token（列表 ${activeMcpLazyIndexTokensPerStep.toLocaleString('en-US')} + 一次性桥接共享 ${lazySharedOverheadEstTokensPerStep}，30 步约 ${(activeMcpLazyEstTokensPerStep * 30).toLocaleString('en-US')} Token）；若全部切入 Eager 模式，全量 Schema 上界每步约 ${activeMcpEagerEstTokensPerStep.toLocaleString('en-US')} Token（30 步约 ${(activeMcpEagerEstTokensPerStep * 30).toLocaleString('en-US')} Token）。针对当前任务用不上的 MCP，可运行 \`${sampleDisableCmd}\`（或 \`agy mcp disable <serverName>\`）临时关闭，并将常用指令写入 \`AGENTS.md\` / \`GEMINI.md\` 或 \`skills/\`。`
    );
  } else {
    suggestions.push(
      '当前未启用外部 MCP Server，可将项目规范写入 `AGENTS.md` / `GEMINI.md`、按需能力写入 `skills/`；后续如需临时关掉闲置 MCP，可运行 `agy mcp disable <serverName>`。'
    );
  }

  return {
    builtinDefaultToolsEstTokensPerStep: DEFAULT_BUILTIN_TOOLS_EST_TOKENS,
    totalMcpCount: mcpServers.length,
    enabledMcpCount: enabledMcpServers.length,
    cachedMcpCount,
    activeMcpLazyIndexTokensPerStep,
    lazySharedOverheadEstTokensPerStep,
    activeMcpLazyEstTokensPerStep,
    activeMcpEagerEstTokensPerStep,
    activeMcpEstTokensPerStep,
    defaultSessionLazyEstTokensPerStep,
    defaultSessionEstTokensPerStep: defaultToolAndMcpPerStep,
    est30StepLazySnowballTokens,
    est30StepSnowballTokens,
    mcpServers,
    agents,
    globalAgents,
    pluginAgents,
    hasLegacyPluginDir,
    suggestions
  };
}

function findFileCaseInsensitive(dir, targetName) {
  if (!fs.existsSync(dir)) return null;
  const exact = path.join(dir, targetName);
  if (fs.existsSync(exact) && fs.statSync(exact).isFile()) {
    return exact;
  }
  const lower = targetName.toLowerCase();
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const match = entries.find(e => e.isFile() && e.name.toLowerCase() === lower);
  return match ? path.join(dir, match.name) : null;
}

function inspectDocFile(filePath, rootDir, category, loadMode) {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
  const chars = content.length;
  const bytes = Buffer.byteLength(content, 'utf8');
  const estTokens = estimateTokens(chars);
  const relPath = path.relative(rootDir, filePath).replace(/\\/g, '/');

  let effectiveLoadMode = loadMode;
  let effectiveCategory = category;
  if (category === 'rule') {
    const trigger = parseFrontmatterTrigger(content);
    if (trigger === 'model_decision' || trigger === 'glob') {
      effectiveLoadMode = 'Progressive Disclosure';
      effectiveCategory = `rule (${trigger})`;
    }
  }

  const isAlwaysOn = effectiveLoadMode === 'Always-On';

  return {
    relativePath: relPath,
    absolutePath: filePath,
    category: effectiveCategory,
    loadMode: effectiveLoadMode,
    lines,
    chars,
    bytes,
    estTokens,
    est30StepTokens: isAlwaysOn ? estTokens * 30 : null
  };
}

function auditProject(dirPath, options = {}) {
  if (!dirPath) {
    throw new Error('Project directory path is required.');
  }
  const rootDir = path.resolve(dirPath);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new Error(`Project directory not found: ${rootDir}`);
  }

  const files = [];
  const seenDocPaths = new Set();
  const pushDoc = (filePath, category, loadMode) => {
    const resolved = path.resolve(filePath);
    const key = canonicalDocKey(resolved);
    if (seenDocPaths.has(key)) return;
    seenDocPaths.add(key);
    files.push(inspectDocFile(resolved, rootDir, category, loadMode));
  };

  // 1. Root AGENTS.md & GEMINI.md (Always-On)
  const agentsPath = findFileCaseInsensitive(rootDir, 'AGENTS.md');
  if (agentsPath) {
    pushDoc(agentsPath, 'AGENTS.md', 'Always-On');
  }

  const geminiPath = findFileCaseInsensitive(rootDir, 'GEMINI.md');
  if (geminiPath) {
    pushDoc(geminiPath, 'GEMINI.md', 'Always-On');
  }

  // 2 & 3. .agents / .agent / _agents / _agent rules, skills, and workspace plugins (plus root plugin layout)
  const rulesDirs = [];
  const skillsDirs = [];
  for (const cfgName of CONFIG_DIR_NAMES) {
    const cfgDir = path.join(rootDir, cfgName);
    if (!fs.existsSync(cfgDir) || !fs.statSync(cfgDir).isDirectory()) continue;
    rulesDirs.push(path.join(cfgDir, 'rules'));
    skillsDirs.push(path.join(cfgDir, 'skills'));

    const pluginsDir = path.join(cfgDir, 'plugins');
    if (fs.existsSync(pluginsDir) && fs.statSync(pluginsDir).isDirectory()) {
      for (const pEntry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!pEntry.isDirectory()) continue;
        const pRoot = path.join(pluginsDir, pEntry.name);
        rulesDirs.push(path.join(pRoot, 'rules'));
        skillsDirs.push(path.join(pRoot, 'skills'));
      }
    }
  }
  if (fs.existsSync(path.join(rootDir, 'plugin.json'))) {
    rulesDirs.push(path.join(rootDir, 'rules'));
    skillsDirs.push(path.join(rootDir, 'skills'));
  }

  for (const rulesDir of rulesDirs) {
    if (fs.existsSync(rulesDir) && fs.statSync(rulesDir).isDirectory()) {
      for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          pushDoc(path.join(rulesDir, entry.name), 'rule', 'Always-On');
        }
      }
    }
  }

  for (const skillsDir of skillsDirs) {
    if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
      for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const skillFile = findFileCaseInsensitive(path.join(skillsDir, entry.name), 'SKILL.md');
          if (skillFile) {
            pushDoc(skillFile, 'skill', 'Progressive Disclosure');
          }
        }
      }
    }
  }

  const alwaysOnFiles = files.filter(f => f.loadMode === 'Always-On');
  const skillFiles = files.filter(f => f.loadMode === 'Progressive Disclosure');

  const sum = arr => ({
    count: arr.length,
    lines: arr.reduce((s, f) => s + f.lines, 0),
    chars: arr.reduce((s, f) => s + f.chars, 0),
    bytes: arr.reduce((s, f) => s + f.bytes, 0),
    estTokens: arr.reduce((s, f) => s + f.estTokens, 0)
  });

  const mcpAndToolTax = auditMcpAndTools(rootDir, options);
  const alwaysOnSummary = sum(alwaysOnFiles);

  return {
    projectDir: rootDir,
    projectName: path.basename(rootDir),
    summary: {
      totalFiles: files.length,
      alwaysOn: {
        ...alwaysOnSummary,
        est30StepTokens: alwaysOnSummary.estTokens * 30
      },
      progressiveDisclosure: sum(skillFiles),
      enabledMcpCount: mcpAndToolTax.enabledMcpCount,
      defaultToolAndMcpLazyPerStepTokens: mcpAndToolTax.defaultSessionLazyEstTokensPerStep,
      defaultToolAndMcpPerStepTokens: mcpAndToolTax.defaultSessionEstTokensPerStep,
      agentRoleCount: mcpAndToolTax.agents.length
    },
    files,
    mcpAndToolTax
  };
}

module.exports = {
  auditProject,
  auditMcpAndTools,
  parseAgentMarkdown
};
