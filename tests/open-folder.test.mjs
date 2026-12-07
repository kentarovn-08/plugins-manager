import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server/index.mjs';

async function setupFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'open-folder-test-'));
  const geminiDir = path.join(root, '.gemini');
  const dataDir = path.join(root, 'data');
  const trashDir = path.join(root, 'trash');
  const projectDir = path.join(root, 'my-project');
  const outsideDir = path.join(root, 'outside-secret');

  const globalPluginDir = path.join(geminiDir, 'config', 'plugins', 'demo-plugin');
  const projectRulesDir = path.join(projectDir, '.agents', 'rules');
  const ruleFilePath = path.join(projectRulesDir, 'coding-style.md');

  await fs.mkdir(globalPluginDir, { recursive: true });
  await fs.mkdir(projectRulesDir, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.writeFile(ruleFilePath, '---\ntrigger: always_on\n---\n# Rule\n', 'utf8');

  const opened = [];
  const app = createAppServer({
    port: 0,
    geminiDir,
    dataDir,
    defaultProjectDir: projectDir,
    trashDir,
    openFolderImpl: async (dirPath) => {
      opened.push(dirPath);
    },
  });
  const port = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    root,
    geminiDir,
    projectDir,
    outsideDir,
    globalPluginDir,
    projectRulesDir,
    ruleFilePath,
    opened,
    baseUrl,
    cleanup: async () => {
      await app.stop();
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

async function postOpenFolder(baseUrl, payload) {
  const res = await fetch(`${baseUrl}/api/open-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('POST /api/open-folder rejects paths outside registered Global/Project folders with 403', async () => {
  const fx = await setupFixture();
  try {
    const res1 = await postOpenFolder(fx.baseUrl, {
      targetPath: fx.outsideDir,
      projectDir: fx.projectDir,
    });
    assert.equal(res1.status, 403);
    assert.ok(res1.data.error);

    const res2 = await postOpenFolder(fx.baseUrl, {
      targetPath: path.join(fx.outsideDir, 'missing.md'),
      projectDir: fx.projectDir,
    });
    assert.equal(res2.status, 403);
    assert.equal(fx.opened.length, 0);
  } finally {
    await fx.cleanup();
  }
});

test('POST /api/open-folder resolves .md rule file paths to their parent folder', async () => {
  const fx = await setupFixture();
  try {
    const res = await postOpenFolder(fx.baseUrl, {
      targetPath: fx.ruleFilePath,
      projectDir: fx.projectDir,
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.openedPath, await fs.realpath(fx.projectRulesDir));
    assert.deepEqual(fx.opened, [await fs.realpath(fx.projectRulesDir)]);
  } finally {
    await fx.cleanup();
  }
});

test('POST /api/open-folder opens registered plugin folders and scope fallbacks', async () => {
  const fx = await setupFixture();
  try {
    const resPlugin = await postOpenFolder(fx.baseUrl, {
      targetPath: fx.globalPluginDir,
      projectDir: fx.projectDir,
    });
    assert.equal(resPlugin.status, 200);
    assert.equal(resPlugin.data.openedPath, await fs.realpath(fx.globalPluginDir));

    const resGlobal = await postOpenFolder(fx.baseUrl, {
      scope: 'global',
      projectDir: fx.projectDir,
    });
    assert.equal(resGlobal.status, 200);
    assert.equal(resGlobal.data.openedPath, await fs.realpath(fx.geminiDir));

    const resProject = await postOpenFolder(fx.baseUrl, {
      scope: 'project',
      projectDir: fx.projectDir,
    });
    assert.equal(resProject.status, 200);
    assert.equal(resProject.data.openedPath, await fs.realpath(fx.projectDir));
  } finally {
    await fx.cleanup();
  }
});

test('POST /api/open-folder returns 404 for missing path inside registered folder', async () => {
  const fx = await setupFixture();
  try {
    const res = await postOpenFolder(fx.baseUrl, {
      targetPath: path.join(fx.projectDir, '.agents', 'rules', 'does-not-exist.md'),
      projectDir: fx.projectDir,
    });
    assert.equal(res.status, 404);
    assert.equal(fx.opened.length, 0);
  } finally {
    await fx.cleanup();
  }
});
