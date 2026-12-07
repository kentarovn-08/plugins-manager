import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  detectInstalledAgents,
  getAutoDiscoveryCandidates,
  loadAgentsRegistry,
  syncSkillToAgent,
} from '../src/server/agents-registry.mjs';
import { resolveManagerPaths } from '../src/server/config.mjs';
import {
  detectEnvironment,
  isDirectEntrypoint,
  isPathInside,
  isPathInsideOrEqual,
  normalizeComparePath,
  normalizeUserPath,
  pathsEqual,
  resolveOsBaseDirs,
} from '../src/server/environment.mjs';
import { createAppServer, parseCliPort, resolveServerPort } from '../src/server/index.mjs';
import { isInsideAnyRoot, launchFileManager } from '../src/server/open-folder.mjs';
import { isAllowedManagedPath, isCopyableManagedSource } from '../src/server/routes/shared.mjs';

test('Windows D:\\ path normalization compares case-insensitively while preserving display casing', () => {
  const winEnv = detectEnvironment({ platform: 'win32', env: {} });

  assert.equal(normalizeUserPath('D:\\MyProjects\\DemoApp\\', winEnv), 'D:\\MyProjects\\DemoApp');
  assert.equal(normalizeUserPath('D:', winEnv), 'D:\\');
  assert.equal(normalizeComparePath('D:\\MyProjects\\DemoApp\\'), 'd:\\myprojects\\demoapp');
  assert.equal(normalizeComparePath('d:/myprojects/demoapp'), 'd:\\myprojects\\demoapp');
  assert.equal(pathsEqual('D:\\MyProjects\\DemoApp', 'd:\\myprojects\\demoapp\\'), true);

  assert.equal(isPathInside('D:\\MyProjects\\DemoApp', 'D:\\'), true);
  assert.equal(isPathInside('d:\\myprojects\\demoapp\\sub', 'D:\\MyProjects\\DemoApp'), true);
  assert.equal(isPathInside('D:\\MyProjects\\DemoApp2', 'D:\\MyProjects\\DemoApp'), false);
  assert.equal(isPathInside('C:\\MyProjects\\DemoApp', 'D:\\'), false);
  assert.equal(isPathInsideOrEqual('d:\\', 'D:\\'), true);

  assert.equal(
    isInsideAnyRoot('d:\\myprojects\\demoapp\\.agents\\rules', ['D:\\MyProjects\\DemoApp']),
    true
  );
  assert.equal(
    isInsideAnyRoot('c:\\outside\\secret', ['D:\\MyProjects\\DemoApp']),
    false
  );

  const winPaths = {
    pluginsDir: 'C:\\Users\\alice\\.gemini\\config\\plugins',
    globalSkillsDir: 'C:\\Users\\alice\\.gemini\\config\\skills',
  };
  assert.equal(
    isAllowedManagedPath(
      'd:\\myprojects\\demoapp\\.agents\\skills\\demo-skill',
      winPaths,
      'D:\\MyProjects\\DemoApp'
    ),
    true
  );
  assert.equal(
    isCopyableManagedSource(
      'd:\\myprojects\\demoapp\\.agents\\skills\\demo-skill',
      winPaths,
      'D:\\MyProjects\\DemoApp'
    ),
    true
  );
  assert.equal(
    isCopyableManagedSource('C:\\Outside\\secret-skill', winPaths, 'D:\\MyProjects\\DemoApp'),
    false
  );
});

test('isDirectEntrypoint matches Windows paths across drive-letter and folder casing differences', () => {
  assert.equal(
    isDirectEntrypoint(
      'd:\\plugins\\manager\\sidecars\\manager\\main.mjs',
      'file:///D:/Plugins/manager/sidecars/manager/main.mjs',
      { platform: 'win32', realpathImpl: (p) => p }
    ),
    true
  );
  assert.equal(
    isDirectEntrypoint(
      'd:\\plugins\\manager\\sidecars\\manager\\other.mjs',
      'file:///D:/Plugins/manager/sidecars/manager/main.mjs',
      { platform: 'win32', realpathImpl: (p) => p }
    ),
    false
  );
});

test('Linux XDG and macOS base directories & open-folder platform dispatch work cleanly', async () => {
  const linuxCustom = resolveOsBaseDirs({
    platform: 'linux',
    homeDir: '/home/alice',
    env: {
      XDG_CONFIG_HOME: '/home/alice/.custom-config',
      XDG_DATA_HOME: '/home/alice/.custom-data',
    },
  });
  assert.equal(linuxCustom.xdgConfigHome, '/home/alice/.custom-config');
  assert.equal(linuxCustom.xdgDataHome, '/home/alice/.custom-data');
  assert.equal(linuxCustom.trashDir, '/home/alice/.custom-data/Trash');
  assert.equal(linuxCustom.geminiDir, '/home/alice/.gemini');
  assert.equal(linuxCustom.agentsDir, '/home/alice/.agents');

  const linuxPaths = resolveManagerPaths({
    platform: 'linux',
    homeDir: '/home/alice',
    env: { XDG_DATA_HOME: '/home/alice/.custom-data' },
  });
  assert.equal(linuxPaths.trashDir, '/home/alice/.custom-data/Trash');

  const macDirs = resolveOsBaseDirs({
    platform: 'darwin',
    homeDir: '/Users/alice',
    env: {},
  });
  assert.equal(macDirs.appSupportDir, '/Users/alice/Library/Application Support');
  assert.equal(macDirs.geminiDir, '/Users/alice/.gemini');
  assert.equal(macDirs.agentsDir, '/Users/alice/.agents');

  const calls = [];
  const fakeSpawn = (cmd, args) => {
    calls.push({ cmd, args });
    return { on: () => {}, unref: () => {} };
  };

  await launchFileManager('/Users/alice/proj', { platform: 'darwin', env: {}, spawnImpl: fakeSpawn });
  await launchFileManager('/home/alice/proj', {
    platform: 'linux',
    env: { DISPLAY: ':0' },
    spawnImpl: fakeSpawn,
  });
  await launchFileManager('/home/alice/proj', {
    platform: 'linux',
    env: { WSL_DISTRO_NAME: 'Ubuntu' },
    spawnImpl: fakeSpawn,
    execFileSyncImpl: () => '\\\\wsl$\\Ubuntu\\home\\alice\\proj\n',
  });
  await launchFileManager('D:\\MyProjects\\DemoApp', { platform: 'win32', env: {}, spawnImpl: fakeSpawn });

  assert.deepEqual(calls, [
    { cmd: 'open', args: ['/Users/alice/proj'] },
    { cmd: 'xdg-open', args: ['/home/alice/proj'] },
    { cmd: 'explorer.exe', args: ['\\\\wsl$\\Ubuntu\\home\\alice\\proj'] },
    { cmd: 'explorer.exe', args: ['D:\\MyProjects\\DemoApp'] },
  ]);
});

test('Codex Desktop & OpenClaw auto-discover across OS paths with zero manual path input', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-codex-openclaw-'));
  try {
    const paths = resolveManagerPaths();
    const registry = await loadAgentsRegistry({
      registryFile: paths.agentsRegistryFile,
      customAgentsFile: path.join(root, 'missing-custom.json'),
    });

    // 1. Linux XDG locations without ~/.codex or ~/.openclaw
    const linuxHome = path.join(root, 'linux-home');
    const xdgConfig = path.join(root, 'xdg-config');
    const xdgData = path.join(root, 'xdg-data');
    const linuxProject = path.join(root, 'linux-proj');
    const sourceSkill = path.join(root, 'source-skill');
    await fs.mkdir(path.join(xdgData, 'codex'), { recursive: true });
    await fs.mkdir(path.join(xdgConfig, 'openclaw'), { recursive: true });
    await fs.mkdir(linuxProject, { recursive: true });
    await fs.mkdir(sourceSkill, { recursive: true });
    await fs.writeFile(path.join(sourceSkill, 'SKILL.md'), '# Auto Sync Skill\n', 'utf8');

    const linuxEnv = { kind: 'linux' };
    const envVars = { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData };
    const detectedLinux = await detectInstalledAgents({
      registry,
      homeDir: linuxHome,
      projectDir: linuxProject,
      envInfo: linuxEnv,
      env: envVars,
    });
    const codexLinux = detectedLinux.detected.find((a) => a.id === 'codex');
    const openclawLinux = detectedLinux.detected.find((a) => a.id === 'openclaw');
    assert.ok(codexLinux, 'Codex should auto-discover via XDG_DATA_HOME');
    assert.ok(openclawLinux, 'OpenClaw should auto-discover via XDG_CONFIG_HOME');
    assert.equal(codexLinux.resolvedGlobalSkillsDir, path.join(xdgData, 'codex', 'skills'));
    assert.equal(openclawLinux.resolvedGlobalSkillsDir, path.join(xdgConfig, 'openclaw', 'skills'));

    const syncedOpenClaw = await syncSkillToAgent({
      sourcePath: sourceSkill,
      skillId: 'auto-sync-skill',
      targetAgentId: 'openclaw',
      targetScope: 'global',
      projectDir: linuxProject,
      registry,
      backupDir: path.join(root, 'backups'),
      homeDir: linuxHome,
      envInfo: linuxEnv,
      env: envVars,
    });
    assert.equal(syncedOpenClaw.ok, true);
    assert.equal(
      await fs.readFile(path.join(xdgConfig, 'openclaw', 'skills', 'auto-sync-skill', 'SKILL.md'), 'utf8'),
      '# Auto Sync Skill\n'
    );

    // 2. macOS ~/Library/Application Support/... auto-discovery
    const macHome = path.join(root, 'mac-home');
    await fs.mkdir(path.join(macHome, 'Library', 'Application Support', 'Codex'), { recursive: true });
    await fs.mkdir(path.join(macHome, 'Library', 'Application Support', 'OpenClaw'), { recursive: true });
    const detectedMac = await detectInstalledAgents({
      registry,
      homeDir: macHome,
      projectDir: linuxProject,
      envInfo: { kind: 'macos' },
      env: {},
    });
    const codexMac = detectedMac.detected.find((a) => a.id === 'codex');
    const openclawMac = detectedMac.detected.find((a) => a.id === 'openclaw');
    assert.ok(codexMac);
    assert.ok(openclawMac);
    assert.equal(
      codexMac.resolvedGlobalSkillsDir,
      path.join(macHome, 'Library', 'Application Support', 'Codex', 'skills')
    );
    assert.equal(
      openclawMac.resolvedGlobalSkillsDir,
      path.join(macHome, 'Library', 'Application Support', 'OpenClaw', 'skills')
    );

    // 3. Windows AppData candidate generation and silent handling when absent
    const winCandidatesCodex = getAutoDiscoveryCandidates('codex', {
      homeDir: 'C:\\Users\\alice',
      envInfo: { kind: 'windows-local' },
      env: {},
    });
    const winCandidatesOpenClaw = getAutoDiscoveryCandidates('openclaw', {
      homeDir: 'C:\\Users\\alice',
      envInfo: { kind: 'windows-local' },
      env: {},
    });
    assert.ok(winCandidatesCodex.includes('C:\\Users\\alice\\AppData\\Local\\Codex'));
    assert.ok(winCandidatesOpenClaw.includes('C:\\Users\\alice\\AppData\\Roaming\\OpenClaw'));

    const emptyHome = path.join(root, 'empty-home');
    await fs.mkdir(emptyHome, { recursive: true });
    const detectedNone = await detectInstalledAgents({
      registry,
      homeDir: emptyHome,
      projectDir: linuxProject,
      envInfo: linuxEnv,
      env: {},
    });
    assert.equal(detectedNone.detectedCount, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('resolveServerPort honors priority order (--port / Sidecar / PORT > fixedPort > default 4318)', () => {
  assert.equal(parseCliPort(['--port', '4455']), 4455);
  assert.equal(parseCliPort(['--port=4466']), 4466);

  assert.deepEqual(
    resolveServerPort({
      optionsPort: 5001,
      argv: ['--port', '5002'],
      env: { ANTIGRAVITY_SIDECAR_WEB_PORT: '5003', PORT: '5004' },
      savedFixedPort: 5005,
    }),
    { port: 5001, source: 'option', isSidecar: true }
  );

  assert.deepEqual(
    resolveServerPort({
      argv: ['--port', '5002'],
      env: { ANTIGRAVITY_SIDECAR_WEB_PORT: '5003', PORT: '5004' },
      savedFixedPort: 5005,
    }),
    { port: 5002, source: 'cli', isSidecar: true }
  );

  assert.deepEqual(
    resolveServerPort({
      env: { ANTIGRAVITY_SIDECAR_WEB_PORT: '5003', PORT: '5004' },
      savedFixedPort: 5005,
    }),
    { port: 5003, source: 'sidecar-env', isSidecar: true }
  );

  assert.deepEqual(
    resolveServerPort({
      env: { PORT: '5004' },
      savedFixedPort: 5005,
    }),
    { port: 5004, source: 'env', isSidecar: false }
  );

  assert.deepEqual(
    resolveServerPort({
      env: {},
      savedFixedPort: 5005,
    }),
    { port: 5005, source: 'config', isSidecar: false }
  );

  assert.deepEqual(
    resolveServerPort({
      env: {},
      savedFixedPort: null,
    }),
    { port: 4318, source: 'default', isSidecar: false }
  );
});

test('Server supports saved fixedPort, automatic free-port fallback on EADDRINUSE, and /api/preferences validation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-port-fallback-'));
  const geminiDir = path.join(root, '.gemini');
  const dataDir = path.join(root, 'data');
  const projectDir = path.join(root, 'project');
  await fs.mkdir(path.join(geminiDir, 'config'), { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(projectDir, { recursive: true });

  const blocker = http.createServer((_, res) => res.end('busy'));
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const busyPort = blocker.address().port;

  await fs.writeFile(
    path.join(dataDir, 'preferences.json'),
    JSON.stringify({ fixedPort: busyPort }, null, 2),
    'utf8'
  );

  const srv = createAppServer({
    geminiDir,
    dataDir,
    defaultProjectDir: projectDir,
    trashDir: path.join(root, 'trash'),
    agentsReposDir: path.join(root, 'repos'),
    env: {},
    argv: [],
  });

  try {
    const actualPort = await srv.start();
    assert.notEqual(actualPort, busyPort);
    assert.ok(actualPort > 0);
    assert.equal(srv.portInfo.fellBack, true);
    assert.equal(srv.portInfo.fellBackFromPort, busyPort);
    assert.equal(srv.portInfo.portSource, 'config');

    const base = `http://127.0.0.1:${actualPort}`;
    const envJson = await fetch(`${base}/api/env`).then((r) => r.json());
    assert.equal(envJson.port, actualPort);
    assert.equal(envJson.fellBack, true);
    assert.equal(envJson.fellBackFromPort, busyPort);
    assert.equal(envJson.fixedPort, busyPort);

    const badRes = await fetch(`${base}/api/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ fixedPort: 80 }),
    });
    assert.equal(badRes.status, 400);

    const saveRes = await fetch(`${base}/api/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ fixedPort: 4518 }),
    });
    assert.equal(saveRes.status, 200);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.preferences.fixedPort, 4518);

    const resetRes = await fetch(`${base}/api/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ fixedPort: null }),
    });
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.equal(resetJson.preferences.fixedPort, null);
  } finally {
    await srv.stop();
    await new Promise((resolve) => blocker.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
});
