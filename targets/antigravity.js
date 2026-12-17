'use strict';

const fs = require('fs');
const path = require('path');
const {
  resolveHomeDir,
  shouldForceCopy,
  removePathSafe,
  linkOrCopyDir,
  resolveNodeBinary,
  quoteCommandBinary,
  resolvePackageVersion,
} = require('./shared');

const PLUGIN_NAME = 'tokless';
const LEGACY_PLUGIN_NAME = 'agy-tokless';
const ROOT_FILES = ['plugin.json', 'hooks.json', 'package.json', 'index.js', 'README.md', 'LICENSE'];
// 默认不挂载 agents/，保持插件轻量无侵入，自定义角色按需自配
const LINK_DIRS = ['rules', 'skills', 'scripts', 'tools', 'lib', 'sidecars'];

/**
 * 将已安装 sidecars 目录下各 sidecar.json 中的 `"command": "node"` 替换为当前绝对 node 路径
 * — 为什么这么写 —
 * Antigravity 拉起 sidecar 子进程时在 Windows/GUI 环境下可能缺少用户 PATH 中的 node，
 * 写入绝对路径（不加 shell 引号，因 sidecar 使用 execFile/spawn 直接启动可执行文件）可确保 100% 拉起成功。
 */
function patchInstalledSidecarsNodeBinary(sidecarsDir) {
  if (!fs.existsSync(sidecarsDir)) return;
  const nodeBin = resolveNodeBinary();
  for (const entry of fs.readdirSync(sidecarsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const cfgPath = path.join(sidecarsDir, entry.name, 'sidecar.json');
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (cfg && cfg.command === 'node') {
        cfg.command = nodeBin;
        fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
      }
    } catch (_) {
      // 忽略异常，保留原文件
    }
  }
}

function pathExistsOrSymlink(targetPath) {
  if (fs.existsSync(targetPath)) return true;
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    throw err;
  }
}

function installHooksJson(srcFile, destFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(srcFile, 'utf8'));
    const quotedNode = quoteCommandBinary(resolveNodeBinary());
    for (const hookCfg of Object.values(parsed)) {
      if (!hookCfg || typeof hookCfg !== 'object') continue;
      for (const groups of Object.values(hookCfg)) {
        if (!Array.isArray(groups)) continue;
        for (const group of groups) {
          const handlers = Array.isArray(group && group.hooks) ? group.hooks : [group];
          for (const handler of handlers) {
            if (handler && typeof handler.command === 'string' && /^node\s+/.test(handler.command)) {
              handler.command = handler.command.replace(/^node(?=\s+)/, quotedNode);
            }
          }
        }
      }
    }
    fs.writeFileSync(destFile, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  } catch (_) {
    fs.copyFileSync(srcFile, destFile);
  }
}

function detect(options = {}) {
  const homeDir = resolveHomeDir(options);
  return (
    fs.existsSync(path.join(homeDir, '.gemini')) ||
    fs.existsSync(path.join(homeDir, '.gemini', 'config'))
  );
}

function install(options = {}) {
  const sourceDir = options.sourceDir || path.resolve(__dirname, '..');
  const homeDir = resolveHomeDir(options);
  const forceCopy = shouldForceCopy(sourceDir, options.copy);
  const withGuard = Boolean(options.withGuard);
  const manifestPath = path.join(sourceDir, 'plugin.json');

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`[${PLUGIN_NAME}] 未在源目录找到 plugin.json：${sourceDir}`);
  }

  const pluginsBaseDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  const targetDir = path.join(pluginsBaseDir, PLUGIN_NAME);
  const legacyDir = path.join(pluginsBaseDir, LEGACY_PLUGIN_NAME);
  fs.mkdirSync(pluginsBaseDir, { recursive: true });

  const cleanedStaleAgents =
    pathExistsOrSymlink(path.join(targetDir, 'agents')) ||
    pathExistsOrSymlink(path.join(legacyDir, 'agents'));
  const cleanedLegacyDir = pathExistsOrSymlink(legacyDir);

  // 陷阱: Windows 下正在运行的 sidecar 进程会锁定 sidecars/<id> 目录导致 rmdir 报 EBUSY；
  // 遇到占用时自动降级：旧目录优先卸除清单与规则避免重复加载，新目录走就地覆写并清理残留 agents/。
  let legacyDirLocked = false;
  if (cleanedLegacyDir) {
    try {
      removePathSafe(legacyDir);
    } catch (err) {
      if (!err || (err.code !== 'EBUSY' && err.code !== 'EPERM')) {
        throw err;
      }
      legacyDirLocked = true;
      for (const staleItem of ['plugin.json', 'hooks.json', 'rules', 'skills', 'agents']) {
        try {
          removePathSafe(path.join(legacyDir, staleItem));
        } catch (_) {
          // 忽略单项清理异常
        }
      }
    }
  }
  try {
    removePathSafe(targetDir);
  } catch (err) {
    if (!err || (err.code !== 'EBUSY' && err.code !== 'EPERM')) {
      throw err;
    }
    const targetStaleAgents = path.join(targetDir, 'agents');
    if (pathExistsOrSymlink(targetStaleAgents)) {
      removePathSafe(targetStaleAgents);
    }
  }
  // 陷阱: Antigravity Go 插件扫描器 os.ReadDir 会跳过根目录软链/Junction，根级必须用真实目录
  fs.mkdirSync(targetDir, { recursive: true });

  const copiedFiles = [];
  for (const fileName of ROOT_FILES) {
    if (fileName === 'hooks.json' && !withGuard) {
      // 为什么这么写：Windows 下若 sidecar 占用导致目录走就地覆写分支，需显式清理旧版残留 hooks.json
      removePathSafe(path.join(targetDir, fileName));
      continue;
    }
    const srcFile = path.join(sourceDir, fileName);
    if (fs.existsSync(srcFile)) {
      const destFile = path.join(targetDir, fileName);
      if (fileName === 'hooks.json') {
        installHooksJson(srcFile, destFile);
      } else {
        fs.copyFileSync(srcFile, destFile);
      }
      copiedFiles.push(fileName);
    }
  }

  const dirModes = {};
  for (const dirName of LINK_DIRS) {
    // sidecars 目录需就地改写 sidecar.json 中的绝对 node 路径，强制走拷贝模式避免污染源仓
    const dirForceCopy = forceCopy || dirName === 'sidecars';
    const mode = linkOrCopyDir(
      path.join(sourceDir, dirName),
      path.join(targetDir, dirName),
      dirForceCopy
    );
    if (mode !== 'skipped') {
      dirModes[dirName] = mode;
    }
  }
  patchInstalledSidecarsNodeBinary(path.join(targetDir, 'sidecars'));

  const version = resolvePackageVersion(sourceDir);

  if (!options.silent) {
    console.log('');
    console.log(`[tokless:antigravity] 已安装 v${version} 至 ${targetDir}`);
    console.log(`   插件源目录 : ${sourceDir}`);
    console.log(`   清单文件   : ${copiedFiles.join(', ')}`);
    console.log(
      `   读前护栏   : ${withGuard ? '已启用 (--with-guard, >800 行无行号导航)' : '默认关闭 (需启用请加 --with-guard)'}`
    );
    console.log(
      `   模块挂载   : ${Object.entries(dirModes)
        .map(([k, v]) => `${k}[${v}]`)
        .join(', ')}`
    );
    if (cleanedLegacyDir) {
      console.log(
        legacyDirLocked
          ? `   旧目录迁移 : 已停用旧版目录 ${legacyDir}（因运行中 Sidecar 占用，请重启 Antigravity 后手动删除残余目录）`
          : `   旧目录迁移 : 已自动清理旧版目录 ${legacyDir}（已统一迁移至 ${targetDir}，避免重复加载规则）`
      );
    }
    if (cleanedStaleAgents) {
      console.log(
        '   自定义角色 : 已自动清理旧版内置 agents/ 目录（保持轻量无侵入，按需自配）'
      );
    } else {
      console.log(
        '   自定义角色 : 默认不挂载 agents/（保持轻量无侵入，按需自配）'
      );
    }
    if (process.platform === 'win32') {
      console.log(
        '   Windows提示: 若 PowerShell 拦截 tokless.ps1，可改用 tokless.cmd 或执行 Set-ExecutionPolicy -Scope CurrentUser RemoteSigned'
      );
    }
  }

  return {
    target: 'antigravity',
    version,
    targetDir,
    copiedFiles,
    withGuard,
    dirModes,
    cleanedStaleAgents,
    cleanedLegacyDir,
  };
}

function uninstall(options = {}) {
  const homeDir = resolveHomeDir(options);
  const pluginsBaseDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  const targetDir = path.join(pluginsBaseDir, PLUGIN_NAME);
  const legacyDir = path.join(pluginsBaseDir, LEGACY_PLUGIN_NAME);
  const existed = pathExistsOrSymlink(targetDir);
  const legacyExisted = pathExistsOrSymlink(legacyDir);

  if (!existed && !legacyExisted) {
    if (!options.silent) {
      console.log(`[tokless:antigravity] 未检测到已安装的 ${PLUGIN_NAME}（${targetDir} 不存在）。`);
    }
    return { target: 'antigravity', targetDir, removed: false, cleanedLegacyDir: false };
  }

  if (existed) removePathSafe(targetDir);
  if (legacyExisted) removePathSafe(legacyDir);
  if (!options.silent) {
    if (existed && legacyExisted) {
      console.log(`[tokless:antigravity] 已卸载 ${PLUGIN_NAME}（已清理 ${targetDir} 及旧版目录 ${legacyDir}）。`);
    } else if (existed) {
      console.log(`[tokless:antigravity] 已卸载 ${PLUGIN_NAME}（已清理 ${targetDir}）。`);
    } else {
      console.log(`[tokless:antigravity] 已卸载旧版 ${LEGACY_PLUGIN_NAME}（已清理 ${legacyDir}）。`);
    }
  }
  return { target: 'antigravity', targetDir, removed: true, cleanedLegacyDir: legacyExisted };
}

module.exports = {
  id: 'antigravity',
  aliases: ['agy', 'antigravity'],
  label: 'Antigravity (~/.gemini/config/plugins/tokless)',
  PLUGIN_NAME,
  LEGACY_PLUGIN_NAME,
  installHooksJson,
  detect,
  install,
  uninstall,
};
