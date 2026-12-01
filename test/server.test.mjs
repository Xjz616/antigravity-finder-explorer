import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildBreadcrumbs,
  buildRevealAction,
  expandPath,
  getPlatformInfo,
  isHiddenEntry,
  normalizePathKey,
} from '../server/platform.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(REPO_ROOT, 'server', 'index.mjs');

test('expandPath handles Windows quotes, file:// URI, env vars, ~, and bare drive', () => {
  const winOpts = {
    platform: 'win32',
    homeDir: 'C:\\Users\\Alice',
    env: { USERPROFILE: 'C:\\Users\\Alice', CustomDir: 'D:\\Work' },
  };

  assert.equal(
    expandPath('file:///C:/Users/Test/%E4%B8%AD%E6%96%87.md', winOpts),
    'C:\\Users\\Test\\中文.md',
  );
  assert.equal(expandPath('"E:\\a b\\c.txt"', winOpts), 'E:\\a b\\c.txt');
  assert.equal(expandPath('~/Desktop', winOpts), 'C:\\Users\\Alice\\Desktop');
  assert.equal(expandPath('~\\Documents\\report.md', winOpts), 'C:\\Users\\Alice\\Documents\\report.md');
  assert.equal(expandPath('%USERPROFILE%\\Desktop', winOpts), 'C:\\Users\\Alice\\Desktop');
  assert.equal(expandPath('%customdir%\\repo', winOpts), 'D:\\Work\\repo');
  assert.equal(expandPath('E:', winOpts), 'E:\\');
});

test('buildBreadcrumbs handles Windows deep paths, drive roots, and POSIX paths', () => {
  assert.deepEqual(buildBreadcrumbs('C:\\Users\\Alice\\Projects', 'win32'), [
    { name: 'C:', path: 'C:\\' },
    { name: 'Users', path: 'C:\\Users' },
    { name: 'Alice', path: 'C:\\Users\\Alice' },
    { name: 'Projects', path: 'C:\\Users\\Alice\\Projects' },
  ]);

  assert.deepEqual(buildBreadcrumbs('E:\\', 'win32'), [
    { name: 'E:', path: 'E:\\' },
  ]);

  assert.deepEqual(buildBreadcrumbs('/Users/alice/work', 'darwin'), [
    { name: '/', path: '/' },
    { name: 'Users', path: '/Users' },
    { name: 'alice', path: '/Users/alice' },
    { name: 'work', path: '/Users/alice/work' },
  ]);
});

test('normalizePathKey normalizes case and trailing slashes', () => {
  assert.equal(normalizePathKey('C:\\Users\\Alice\\Work\\', 'win32'), 'c:\\users\\alice\\work');
  assert.equal(normalizePathKey('C:/Users/Alice/Work', 'win32'), 'c:\\users\\alice\\work');
  assert.equal(normalizePathKey('C:\\', 'win32'), 'c:\\');
  assert.equal(normalizePathKey('/Users/alice/work/', 'darwin'), '/Users/alice/work');
  assert.equal(normalizePathKey('/', 'darwin'), '/');
});

test('isHiddenEntry filters dotfiles and Windows system/lock files', () => {
  assert.equal(isHiddenEntry('.git', 'win32'), true);
  assert.equal(isHiddenEntry('desktop.ini', 'win32'), true);
  assert.equal(isHiddenEntry('Thumbs.db', 'win32'), true);
  assert.equal(isHiddenEntry('$RECYCLE.BIN', 'win32'), true);
  assert.equal(isHiddenEntry('~$report.docx', 'win32'), true);
  assert.equal(isHiddenEntry('NTUSER.DAT.LOG1', 'win32'), true);
  assert.equal(isHiddenEntry('README.md', 'win32'), false);
  assert.equal(isHiddenEntry('desktop.ini', 'darwin'), false);
});

test('buildRevealAction selects safe command per platform and path shape', () => {
  const normalWin = buildRevealAction('E:\\My Work\\中文 报告.md', { platform: 'win32' });
  assert.equal(normalWin.kind, 'spawn');
  assert.equal(normalWin.command, 'explorer.exe');
  assert.deepEqual(normalWin.args, ['/select,"E:\\My Work\\中文 报告.md"']);
  assert.equal(normalWin.options.windowsVerbatimArguments, true);
  assert.equal(normalWin.options.detached, true);

  const rootWin = buildRevealAction('C:\\', { platform: 'win32', isDirectory: true });
  assert.equal(rootWin.kind, 'spawn');
  assert.equal(rootWin.command, 'explorer.exe');
  assert.deepEqual(rootWin.args, ['C:\\']);

  const commaWin = buildRevealAction('D:\\Docs\\a,b\\file.txt', { platform: 'win32' });
  assert.equal(commaWin.kind, 'powershell-reveal');
  assert.equal(commaWin.command, 'powershell.exe');
  assert.equal(commaWin.envKey, 'AGY_EXPLORER_TARGET');
  assert.equal(commaWin.target, 'D:\\Docs\\a,b\\file.txt');
  assert.equal(commaWin.fallbackParent, 'D:\\Docs\\a,b');

  const macAction = buildRevealAction('/Users/alice/file.txt', { platform: 'darwin' });
  assert.equal(macAction.kind, 'execFile');
  assert.equal(macAction.command, 'open');
  assert.deepEqual(macAction.args, ['-R', '/Users/alice/file.txt']);

  const linuxAction = buildRevealAction('/home/alice/file.txt', { platform: 'linux', isDirectory: false });
  assert.equal(linuxAction.kind, 'execFile');
  assert.equal(linuxAction.command, 'xdg-open');
  assert.deepEqual(linuxAction.args, ['/home/alice']);
});

test('getPlatformInfo returns expected metadata', () => {
  const win = getPlatformInfo('win32');
  assert.equal(win.isWindows, true);
  assert.equal(win.fileManagerName, '资源管理器');
  assert.equal(win.shortcutPathEdit, 'Ctrl+L');
});

test('MCP server end-to-end stdio protocol test', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-finder-test-'));
  const dataDir = path.join(tmpDir, 'data');
  const workDir = path.join(tmpDir, 'work');
  const brainDir = path.join(tmpDir, 'brain');
  const convDir = path.join(brainDir, 'conv-12345678');

  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(convDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'hello.md'), '# Hello\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'desktop.ini'), '[.ShellClassInfo]\n', 'utf8');
  fs.writeFileSync(path.join(convDir, 'summary.md'), 'summary', 'utf8');

  const child = spawn(process.execPath, [SERVER_PATH, `--data_dir=${dataDir}`], {
    cwd: workDir,
    env: {
      ...process.env,
      ANTIGRAVITY_APP_DATA_DIR: tmpDir,
      ANTIGRAVITY_CONVERSATION_ID: 'conv-12345678',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 1;

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });

  function rpc(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC timeout: ${method}`));
      }, 5000);
      pending.set(id, {
        resolve: (res) => { clearTimeout(timer); resolve(res); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  try {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26' });
    assert.equal(init.serverInfo.name, 'finder-explorer');
    assert.ok(init.capabilities.tools);
    assert.ok(init.capabilities.resources);

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
    await rpc('ping');

    const toolsRes = await rpc('tools/list');
    assert.equal(toolsRes.tools.length, 7);
    const openTool = toolsRes.tools.find((t) => t.name === 'open_finder_browser');
    assert.equal(openTool._meta.ui.resourceUri, 'ui://finder-explorer/app.html');
    assert.equal(openTool._meta['com.google.antigravity/ui'].entrypoints.length, 2);

    const resourcesRes = await rpc('resources/list');
    assert.equal(resourcesRes.resources.length, 2);

    const appHtmlRes = await rpc('resources/read', { uri: 'ui://finder-explorer/app.html' });
    assert.equal(appHtmlRes.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(appHtmlRes.contents[0].text.includes('split(/[\\\\/]/)'));

    const inlineHtmlRes = await rpc('resources/read', { uri: 'ui://finder-explorer/inline.html' });
    assert.equal(inlineHtmlRes.contents[0]._meta.ui.prefersBorder, true);
    assert.ok(inlineHtmlRes.contents[0].text.includes('open_in_system'));

    const browserRes = await rpc('tools/call', {
      name: 'open_finder_browser',
      arguments: { path: workDir },
    });
    assert.equal(browserRes.structuredContent.listing.currentPath, path.resolve(workDir));
    const namesDefault = browserRes.structuredContent.listing.entries.map((e) => e.name);
    assert.ok(namesDefault.includes('hello.md'));
    if (process.platform === 'win32') {
      assert.equal(namesDefault.includes('desktop.ini'), false);
    }

    const inlineRes = await rpc('tools/call', {
      name: 'show_files_inline',
      arguments: { paths: [path.join(workDir, 'hello.md')], title: '测试卡片' },
    });
    assert.equal(inlineRes.structuredContent.items.length, 1);
    assert.equal(inlineRes.structuredContent.items[0].exists, true);

    const listRes = await rpc('tools/call', {
      name: 'list_directory',
      arguments: { path: workDir, showHidden: true },
    });
    assert.ok(listRes.structuredContent.listing.entries.some((e) => e.name === 'desktop.ini'));

    const artifactsRes = await rpc('tools/call', {
      name: 'get_recent_artifacts',
      arguments: {},
    });
    assert.ok(artifactsRes.structuredContent.artifacts.items.some((i) => i.name === 'summary.md'));

    const prefsRes = await rpc('tools/call', {
      name: 'update_browser_prefs',
      arguments: { pinPath: workDir, showHidden: true, folderDoubleClick: 'reveal' },
    });
    assert.equal(prefsRes.structuredContent.prefs.showHidden, true);
    assert.equal(prefsRes.structuredContent.prefs.folderDoubleClick, 'reveal');
    assert.equal(prefsRes.structuredContent.prefs.pinnedPaths.length, 1);

    const stateJson = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    assert.equal(stateJson.showHidden, true);
    assert.equal(stateJson.folderDoubleClick, 'reveal');

    const missingReveal = await rpc('tools/call', {
      name: 'reveal_in_finder',
      arguments: { path: path.join(workDir, 'does-not-exist.txt') },
    });
    assert.equal(missingReveal.isError, true);

    child.stdin.end();
    const exitCode = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(exitCode, 0);
  } finally {
    rl.close();
    if (!child.killed) child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
