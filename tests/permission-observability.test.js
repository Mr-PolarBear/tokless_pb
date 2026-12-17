'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const REPO_ROOT = path.resolve(__dirname, '..');
const { walkDirectory } = require('../tools/repo-skeleton/lib/core/dir-walker');
const {
  scanDirectorySkeleton,
  formatDirectorySkeleton,
  formatDirectoryMap,
  generateSkeleton,
  locateSymbol,
  sliceSymbol,
} = require('../tools/repo-skeleton/lib/skeleton');
const antigravityTarget = require('../targets/antigravity');

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

function makeFsError(code, target) {
  const err = new Error(`${code}: simulated permission error for ${target}`);
  err.code = code;
  return err;
}

function normPath(p) {
  return path.resolve(String(p));
}

function runCliWithFsMock(scriptPath, cliArgs, mockConfig) {
  return withTempDir('tokless-cli-perm-', (mockDir) => {
    const preloadPath = path.join(mockDir, 'fs-mock-preload.js');
    const preloadCode = `'use strict';
const fs = require('fs');
const path = require('path');
const cfg = JSON.parse(process.env.TOKLESS_TEST_FS_MOCK || '{}');
const norm = (p) => path.resolve(String(p));
const statDeny = new Set((cfg.statDeny || []).map(norm));
const readdirDeny = new Set((cfg.readdirDeny || []).map(norm));
const readFileDeny = new Set((cfg.readFileDeny || []).map(norm));
const code = cfg.code || 'EPERM';
const makeErr = (target) => {
  const err = new Error(code + ': mock denied ' + target);
  err.code = code;
  return err;
};
const origStatSync = fs.statSync;
fs.statSync = function patchedStatSync(p, ...rest) {
  if (statDeny.has(norm(p))) throw makeErr(p);
  return origStatSync.call(this, p, ...rest);
};
const origReaddirSync = fs.readdirSync;
fs.readdirSync = function patchedReaddirSync(p, ...rest) {
  if (readdirDeny.has(norm(p))) throw makeErr(p);
  return origReaddirSync.call(this, p, ...rest);
};
const origReadFileSync = fs.readFileSync;
fs.readFileSync = function patchedReadFileSync(p, ...rest) {
  if (readFileDeny.has(norm(p))) throw makeErr(p);
  return origReadFileSync.call(this, p, ...rest);
};
`;
    fs.writeFileSync(preloadPath, preloadCode, 'utf8');
    return spawnSync(process.execPath, ['-r', preloadPath, scriptPath, ...cliArgs], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        TOKLESS_TEST_FS_MOCK: JSON.stringify(mockConfig),
      },
    });
  });
}

test('walkDirectory reports rootDenied and caps skipped.dirs while tracking exact dirCount', () => {
  withTempDir('tokless-walk-perm-', (root) => {
    const files = { 'ok/good.js': 'function goodFn() { return 1; }\n' };
    const deniedDirs = [];
    for (let i = 1; i <= 12; i++) {
      const name = `locked-${String(i).padStart(2, '0')}`;
      files[`${name}/secret.js`] = 'function hidden() {}\n';
      deniedDirs.push(normPath(path.join(root, name)));
    }
    writeFiles(root, files);

    const origReaddirSync = fs.readdirSync;
    try {
      // 1) Root readdirSync denied
      fs.readdirSync = (p, ...rest) => {
        if (normPath(p) === normPath(root)) {
          throw makeFsError('EPERM', p);
        }
        return origReaddirSync.call(fs, p, ...rest);
      };

      const rootRes = walkDirectory(root);
      assert.equal(rootRes.files.length, 0);
      assert.deepEqual(rootRes.skipped, {
        dirs: ['.'],
        dirCount: 1,
        fileCount: 0,
        rootDenied: true,
      });

      // 2) Subdirectory readdirSync denied (12 dirs -> dirs list capped at 10, dirCount = 12)
      const denySet = new Set(deniedDirs);
      fs.readdirSync = (p, ...rest) => {
        if (denySet.has(normPath(p))) {
          throw makeFsError('EACCES', p);
        }
        return origReaddirSync.call(fs, p, ...rest);
      };

      const subRes = walkDirectory(root);
      assert.equal(subRes.files.length, 1);
      assert.equal(subRes.files[0].relPath, 'ok/good.js');
      assert.equal(subRes.skipped.rootDenied, false);
      assert.equal(subRes.skipped.dirCount, 12);
      assert.equal(subRes.skipped.dirs.length, 10);
      assert.equal(subRes.skipped.dirs[0], 'locked-01');
      assert.equal(subRes.skipped.dirs[9], 'locked-10');
      assert.equal(subRes.skipped.fileCount, 0);
    } finally {
      fs.readdirSync = origReaddirSync;
    }
  });
});

test('skeleton and map modes propagate skipped dirs/files and surface explicit warnings', () => {
  withTempDir('tokless-skel-perm-', (root) => {
    writeFiles(root, {
      'src/ok.js': 'function alpha() { return 1; }\n',
      'src/unreadable.js': 'function beta() { return 2; }\n',
      'restricted/hidden.js': 'function gamma() { return 3; }\n',
    });

    const restrictedDir = normPath(path.join(root, 'restricted'));
    const unreadableFile = normPath(path.join(root, 'src', 'unreadable.js'));
    const origReaddirSync = fs.readdirSync;
    const origReadFileSync = fs.readFileSync;
    const origStatSync = fs.statSync;

    try {
      fs.readdirSync = (p, ...rest) => {
        if (normPath(p) === restrictedDir) throw makeFsError('EPERM', p);
        return origReaddirSync.call(fs, p, ...rest);
      };
      fs.readFileSync = (p, ...rest) => {
        if (normPath(p) === unreadableFile) throw makeFsError('EACCES', p);
        return origReadFileSync.call(fs, p, ...rest);
      };

      const skelRes = scanDirectorySkeleton(root, { depth: 3 });
      assert.equal(skelRes.fileCount, 1);
      assert.deepEqual(skelRes.skipped, {
        dirs: ['restricted'],
        dirCount: 1,
        fileCount: 1,
        rootDenied: false,
      });
      const skelText = formatDirectorySkeleton(skelRes);
      assert.match(skelText, /警告:.*1 个目录 \(restricted\).*1 个文件/);

      const mapRes = scanDirectorySkeleton(root, { map: true, depth: 3 });
      assert.equal(mapRes.fileCount, 1);
      assert.deepEqual(mapRes.skipped, {
        dirs: ['restricted'],
        dirCount: 1,
        fileCount: 1,
        rootDenied: false,
      });
      const mapText = formatDirectoryMap(mapRes);
      assert.match(mapText, /警告:.*1 个目录 \(restricted\).*1 个文件/);

      // Root statSync denied in generateSkeleton should throw permission error with code
      fs.statSync = (p, ...rest) => {
        if (normPath(p) === normPath(root)) throw makeFsError('EPERM', p);
        return origStatSync.call(fs, p, ...rest);
      };
      assert.throws(
        () => generateSkeleton(root),
        (err) => err && err.code === 'EPERM' && /Permission denied/.test(err.message)
      );
    } finally {
      fs.readdirSync = origReaddirSync;
      fs.readFileSync = origReadFileSync;
      fs.statSync = origStatSync;
    }
  });
});

test('sliceSymbol and locateSymbol surface skipped warnings on hit/miss and throw EPERM instead of ENOENT', () => {
  withTempDir('tokless-slice-perm-', (root) => {
    writeFiles(root, {
      'src/ok.js': 'function findMe() { return 42; }\n',
      'src/fail-stat.js': 'function unseenStat() { return 1; }\n',
      'src/fail-read.js': 'function unseenRead() { return 2; }\n',
      'locked/inside.js': 'function secretSym() { return 3; }\n',
    });

    const lockedDir = normPath(path.join(root, 'locked'));
    const failStatFile = normPath(path.join(root, 'src', 'fail-stat.js'));
    const failReadFile = normPath(path.join(root, 'src', 'fail-read.js'));
    const origReaddirSync = fs.readdirSync;
    const origStatSync = fs.statSync;
    const origReadFileSync = fs.readFileSync;

    try {
      fs.readdirSync = (p, ...rest) => {
        if (normPath(p) === lockedDir) throw makeFsError('EPERM', p);
        return origReaddirSync.call(fs, p, ...rest);
      };
      fs.statSync = (p, ...rest) => {
        if (normPath(p) === failStatFile) throw makeFsError('EPERM', p);
        return origStatSync.call(fs, p, ...rest);
      };
      fs.readFileSync = (p, ...rest) => {
        if (normPath(p) === failReadFile) throw makeFsError('EACCES', p);
        return origReadFileSync.call(fs, p, ...rest);
      };

      // 1) Directory miss includes skipped dirs + files warning
      const missRes = sliceSymbol(root, 'secretSym');
      assert.equal(missRes.found, false);
      assert.deepEqual(missRes.skipped, {
        dirs: ['locked'],
        dirCount: 1,
        fileCount: 2,
        rootDenied: false,
      });
      assert.match(missRes.formatted, /警告:.*1 个目录 \(locked\).*2 个文件/);

      // 2) Directory hit also carries skipped warning so caller knows scan was partial
      const hitRes = sliceSymbol(root, 'findMe');
      assert.equal(hitRes.found, true);
      assert.equal(hitRes.skipped.dirCount, 1);
      assert.equal(hitRes.skipped.fileCount, 2);
      assert.match(hitRes.formatted, /警告:.*1 个目录 \(locked\).*2 个文件/);

      // 3) locateSymbol also attaches skipped metadata
      const locRes = locateSymbol(root, 'findMe');
      assert.equal(locRes.found, true);
      assert.equal(locRes.skipped.dirCount, 1);
      assert.equal(locRes.skipped.fileCount, 2);

      // 4) Pass 2 readFileSync failure (file succeeds in Pass 1 prefilter, fails on Pass 2 retry)
      let pass2ReadCount = 0;
      const pass2File = normPath(path.join(root, 'src', 'ok.js'));
      fs.statSync = origStatSync;
      fs.readFileSync = (p, ...rest) => {
        if (normPath(p) === pass2File) {
          pass2ReadCount++;
          if (pass2ReadCount === 2) throw makeFsError('EACCES', p);
        }
        return origReadFileSync.call(fs, p, ...rest);
      };
      const pass2Miss = sliceSymbol(root, 'nonExistentSymbolName');
      assert.equal(pass2Miss.found, false);
      assert.equal(pass2Miss.skipped.dirCount, 1);
      assert.equal(pass2Miss.skipped.fileCount, 1);

      // 5) Root statSync denied must throw EPERM (not misreport "does not exist")
      fs.statSync = (p, ...rest) => {
        if (normPath(p) === normPath(root)) throw makeFsError('EPERM', p);
        return origStatSync.call(fs, p, ...rest);
      };
      assert.throws(
        () => sliceSymbol(root, 'findMe'),
        (err) => err && err.code === 'EPERM' && /Permission denied/.test(err.message)
      );
      assert.throws(
        () => locateSymbol(root, 'findMe'),
        (err) => err && err.code === 'EPERM' && /Permission denied/.test(err.message)
      );
    } finally {
      fs.readdirSync = origReaddirSync;
      fs.statSync = origStatSync;
      fs.readFileSync = origReadFileSync;
    }
  });
});

test('CLI exits with code 3 on EPERM/EACCES across stat, readdir, map, slice, and --json modes', () => {
  withTempDir('tokless-cli-exit3-', (root) => {
    const filePath = path.join(root, 'demo.js');
    fs.writeFileSync(filePath, 'function hello() { return 1; }\n', 'utf8');
    const missingPath = path.join(root, 'does-not-exist');

    const repoSkeletonCli = path.join(REPO_ROOT, 'tools', 'repo-skeleton', 'cli.js');
    const toklessBin = path.join(REPO_ROOT, 'bin', 'tokless.js');

    // 1) ENOENT stays exit code 1 with "目标路径不存在"
    const enoentRes = runCliWithFsMock(repoSkeletonCli, [missingPath], {});
    assert.equal(enoentRes.status, 1);
    assert.match(enoentRes.stderr, /目标路径不存在/);

    // 2) statSync EPERM exits 3 (does NOT misreport "目标路径不存在")
    const statDeniedRes = runCliWithFsMock(repoSkeletonCli, [root], {
      statDeny: [root],
      code: 'EPERM',
    });
    assert.equal(statDeniedRes.status, 3);
    assert.match(statDeniedRes.stderr, /无权限访问目标路径 \(EPERM\)/);
    assert.doesNotMatch(statDeniedRes.stderr, /目标路径不存在/);

    // 3) statSync EPERM in --json mode also exits 3
    const statDeniedJsonRes = runCliWithFsMock(repoSkeletonCli, [root, '--json'], {
      statDeny: [root],
      code: 'EACCES',
    });
    assert.equal(statDeniedJsonRes.status, 3);
    assert.match(statDeniedJsonRes.stderr, /EACCES/);

    // 4) Root readdirSync EPERM in directory skeleton mode (--json and text) exits 3
    const readdirDeniedJsonRes = runCliWithFsMock(repoSkeletonCli, [root, '--json'], {
      readdirDeny: [root],
      code: 'EPERM',
    });
    assert.equal(readdirDeniedJsonRes.status, 3);
    const parsedSkel = JSON.parse(readdirDeniedJsonRes.stdout);
    assert.equal(parsedSkel.skipped.rootDenied, true);
    assert.equal(parsedSkel.skipped.dirCount, 1);

    const readdirDeniedTextRes = runCliWithFsMock(repoSkeletonCli, [root], {
      readdirDeny: [root],
      code: 'EPERM',
    });
    assert.equal(readdirDeniedTextRes.status, 3);
    assert.match(readdirDeniedTextRes.stdout, /目标目录无读取权限/);

    // 5) Root readdirSync EPERM in --map mode exits 3
    const mapDeniedRes = runCliWithFsMock(repoSkeletonCli, [root, '--map', '--json'], {
      readdirDeny: [root],
      code: 'EPERM',
    });
    assert.equal(mapDeniedRes.status, 3);
    assert.equal(JSON.parse(mapDeniedRes.stdout).skipped.rootDenied, true);

    // 6) Root readdirSync EPERM in slice mode exits 3 (takes precedence over exit code 2 miss)
    const sliceCliDeniedRes = runCliWithFsMock(repoSkeletonCli, [`${root}#hello`, '--json'], {
      readdirDeny: [root],
      code: 'EPERM',
    });
    assert.equal(sliceCliDeniedRes.status, 3);
    assert.equal(JSON.parse(sliceCliDeniedRes.stdout).skipped.rootDenied, true);

    const toklessSliceDeniedRes = runCliWithFsMock(toklessBin, ['slice', `${root}#hello`, '--json'], {
      readdirDeny: [root],
      code: 'EPERM',
    });
    assert.equal(toklessSliceDeniedRes.status, 3);
    assert.equal(JSON.parse(toklessSliceDeniedRes.stdout).skipped.rootDenied, true);

    // 7) Single-file readFileSync EPERM exits 3 in both repo-skeleton cli and tokless slice
    const fileDeniedSkelRes = runCliWithFsMock(repoSkeletonCli, [filePath], {
      readFileDeny: [filePath],
      code: 'EACCES',
    });
    assert.equal(fileDeniedSkelRes.status, 3);
    assert.match(fileDeniedSkelRes.stderr, /EACCES/);

    const fileDeniedSliceRes = runCliWithFsMock(toklessBin, ['slice', `${filePath}#hello`], {
      readFileDeny: [filePath],
      code: 'EACCES',
    });
    assert.equal(fileDeniedSliceRes.status, 3);
    assert.match(fileDeniedSliceRes.stderr, /EACCES/);
  });
});

test('Windows PowerShell .ps1 guidance is documented in skills and antigravity install prints static win32 hint', () => {
  const skeletonSkill = fs.readFileSync(
    path.join(REPO_ROOT, 'skills', 'code-skeleton', 'SKILL.md'),
    'utf8'
  );
  const auditSkill = fs.readFileSync(
    path.join(REPO_ROOT, 'skills', 'token-audit', 'SKILL.md'),
    'utf8'
  );
  assert.match(skeletonSkill, /tokless\.cmd/);
  assert.match(skeletonSkill, /tokless\.ps1/);
  assert.match(auditSkill, /tokless\.cmd/);
  assert.match(auditSkill, /tokless\.ps1/);

  withTempDir('tokless-win32-hint-', (tempHome) => {
    const logs = [];
    const origLog = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    try {
      antigravityTarget.install({
        sourceDir: REPO_ROOT,
        homeDir: tempHome,
        copy: true,
        silent: false,
      });
    } finally {
      console.log = origLog;
    }
    const output = logs.join('\n');
    if (process.platform === 'win32') {
      assert.match(output, /tokless\.cmd/);
      assert.match(output, /Set-ExecutionPolicy -Scope CurrentUser RemoteSigned/);
    } else {
      assert.doesNotMatch(output, /Set-ExecutionPolicy/);
    }
  });
});
