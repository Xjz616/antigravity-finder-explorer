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
  buildClipboardAction,
  buildOpenAction,
  buildRevealAction,
  expandPath,
  getPlatformInfo,
  isHiddenEntry,
  normalizePathKey,
} from '../server/platform.mjs';
import {
  isIgnoredWorkspaceDir,
  isNoiseOutputPath,
  loadWorkspaceState,
  recordWorkspaces,
  resolveWorkspaceForFile,
} from '../server/workspace-store.mjs';
import { handleHookPayload } from '../server/hook.mjs';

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

test('buildOpenAction selects -FilePath and unquoted OpenAs_RunDLL fallback on Windows', () => {
  const winFile = buildOpenAction('E:\\My Work\\中文 报告.mjs', { platform: 'win32', isDirectory: false });
  assert.equal(winFile.kind, 'powershell-open');
  assert.equal(winFile.command, 'powershell.exe');
  assert.ok(winFile.args.includes('Start-Process -FilePath $env:AGY_OPEN_TARGET -ErrorAction Stop'));
  assert.equal(winFile.envKey, 'AGY_OPEN_TARGET');
  assert.equal(winFile.target, 'E:\\My Work\\中文 报告.mjs');
  assert.equal(winFile.fallback.command, 'rundll32.exe');
  assert.deepEqual(winFile.fallback.args, ['shell32.dll,OpenAs_RunDLL E:\\My Work\\中文 报告.mjs']);
  assert.equal(winFile.fallback.options.windowsVerbatimArguments, true);

  const winDir = buildOpenAction('E:\\My Work', { platform: 'win32', isDirectory: true });
  assert.equal(winDir.kind, 'spawn');
  assert.equal(winDir.command, 'explorer.exe');
  assert.deepEqual(winDir.args, ['E:\\My Work']);

  const macFile = buildOpenAction('/Users/alice/a.txt', { platform: 'darwin', isDirectory: false });
  assert.equal(macFile.command, 'open');

  const linuxFile = buildOpenAction('/home/alice/a.txt', { platform: 'linux', isDirectory: false });
  assert.equal(linuxFile.command, 'xdg-open');
});

test('buildClipboardAction selects STA Set-Clipboard on Windows and stdin tools on POSIX', () => {
  const winClip = buildClipboardAction('E:\\My Work\\中文.txt', { platform: 'win32' });
  assert.equal(winClip.kind, 'powershell-clipboard');
  assert.equal(winClip.command, 'powershell.exe');
  assert.equal(winClip.args[0], '-STA');
  assert.ok(winClip.args.includes('Set-Clipboard -Value $env:AGY_CLIPBOARD_TEXT -ErrorAction Stop'));
  assert.equal(winClip.envKey, 'AGY_CLIPBOARD_TEXT');
  assert.equal(winClip.text, 'E:\\My Work\\中文.txt');

  const macClip = buildClipboardAction('/tmp/a.txt', { platform: 'darwin' });
  assert.equal(macClip.candidates[0].command, 'pbcopy');

  const linuxClip = buildClipboardAction('/tmp/a.txt', { platform: 'linux' });
  assert.deepEqual(linuxClip.candidates.map((c) => c.command), ['wl-copy', 'xclip', 'xsel']);

  assert.throws(() => buildClipboardAction('', { platform: 'win32' }));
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
    assert.equal(toolsRes.tools.length, 8);
    const openTool = toolsRes.tools.find((t) => t.name === 'open_finder_browser');
    assert.equal(openTool._meta.ui.resourceUri, 'ui://finder-explorer/app.html');
    assert.equal(openTool._meta['com.google.antigravity/ui'].entrypoints.length, 2);
    const clipTool = toolsRes.tools.find((t) => t.name === 'copy_to_clipboard');
    assert.deepEqual(clipTool._meta.ui.visibility, ['app']);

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
      arguments: { scope: 'brain' },
    });
    assert.ok(artifactsRes.structuredContent.artifacts.items.some((i) => i.name === 'summary.md'));

    const wsArtifactsRes = await rpc('tools/call', {
      name: 'get_recent_artifacts',
      arguments: { scope: 'workspace' },
    });
    assert.ok(wsArtifactsRes.structuredContent.artifacts.items.some((i) => i.name === 'hello.md'));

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

    const missingOpen = await rpc('tools/call', {
      name: 'open_in_system',
      arguments: { path: path.join(workDir, 'does-not-exist.txt') },
    });
    assert.equal(missingOpen.isError, true);

    const emptyClip = await rpc('tools/call', {
      name: 'copy_to_clipboard',
      arguments: { text: '' },
    });
    assert.equal(emptyClip.isError, true);

    child.stdin.end();
    const exitCode = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(exitCode, 0);
  } finally {
    rl.close();
    if (!child.killed) child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('workspace-store deduplicates workspaces, ignores brain/system dirs, and resolves file workspace', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ws-store-'));
  const dataDir = path.join(tmpDir, 'data');
  const wsA = path.join(tmpDir, 'proj-a');
  const wsB = path.join(tmpDir, 'proj-b');
  fs.mkdirSync(path.join(wsA, 'src'), { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });
  const fileInA = path.join(wsA, 'src', 'app.js');
  fs.writeFileSync(fileInA, 'console.log(1);\n', 'utf8');

  try {
    const state = recordWorkspaces(dataDir, [wsA, wsB, wsA.toUpperCase()], { pluginRoot: REPO_ROOT });
    assert.equal(state.workspaces.length, 2);
    assert.equal(normalizePathKey(state.activeWorkspace), normalizePathKey(wsA));

    assert.equal(resolveWorkspaceForFile(fileInA, state.workspaces, wsB), wsA);
    assert.equal(isIgnoredWorkspaceDir(os.homedir(), REPO_ROOT), true);
    assert.equal(isIgnoredWorkspaceDir(path.join(os.homedir(), '.gemini', 'antigravity', 'brain'), REPO_ROOT), true);

    assert.equal(isNoiseOutputPath(path.join(wsA, 'node_modules', 'pkg', 'index.js')), true);
    assert.equal(isNoiseOutputPath(path.join(wsA, '.system_generated', 'out.txt')), true);
    assert.equal(isNoiseOutputPath(fileInA), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hook.mjs tracks workspaces, injects PostInvocation user_markdown once, and keeps Stop non-blocking', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hook-test-'));
  const dataDir = path.join(tmpDir, 'data');
  const wsA = path.join(tmpDir, 'ws-a');
  const wsB = path.join(tmpDir, 'my workspace');
  const subDir = path.join(wsB, 'sub dir');
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(subDir, { recursive: true });
  const outB = path.join(subDir, 'my report.md');
  fs.writeFileSync(outB, '# Report\n', 'utf8');
  const convId = 'conv-hook-1';

  try {
    assert.deepEqual(
      handleHookPayload({ hookEventName: 'SessionStart', workspacePaths: [wsA], conversationId: convId }, { dataDir, pluginRoot: REPO_ROOT }),
      {},
    );
    assert.deepEqual(
      handleHookPayload({
        hookEventName: 'PreInvocation',
        workspacePaths: [wsB],
        conversationId: convId,
        invocationNum: 1,
        lastUserInput: 'generate report',
      }, { dataDir, pluginRoot: REPO_ROOT }),
      {},
    );
    assert.deepEqual(
      handleHookPayload({
        hookEventName: 'PostToolUse',
        workspacePaths: [wsB],
        conversationId: convId,
        toolCall: { name: 'write_file', args: { Path: outB } },
      }, { dataDir, pluginRoot: REPO_ROOT }),
      {},
    );

    const post1 = handleHookPayload({
      hookEventName: 'PostInvocation',
      conversationId: convId,
    }, { dataDir, pluginRoot: REPO_ROOT });
    assert.equal(Array.isArray(post1.injectSteps), true);
    assert.equal(post1.injectSteps.length, 1);
    assert.equal(post1.injectSteps[0].systemMessage.systemMessage, '');
    const md = post1.injectSteps[0].systemMessage.metadata.user_markdown;
    assert.ok(md.startsWith('📄 本轮产物文件\n'));
    assert.ok(md.includes('[my report.md](file:///'));
    assert.ok(md.includes('my%20workspace/sub%20dir/my%20report.md'));
    assert.ok(md.endsWith(' sub dir'));

    // Second PostInvocation must not duplicate already-shown files
    assert.deepEqual(
      handleHookPayload({
        hookEventName: 'PostInvocation',
        conversationId: convId,
      }, { dataDir, pluginRoot: REPO_ROOT }),
      {},
    );

    // Stop must never block termination with continue
    assert.deepEqual(
      handleHookPayload({
        hookEventName: 'Stop',
        conversationId: convId,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: false,
      }, { dataDir, pluginRoot: REPO_ROOT }),
      {},
    );

    // Backward compatibility with legacy workspace-state.json missing inlineShownPaths
    const statePath = path.join(dataDir, 'workspace-state.json');
    const rawState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    delete rawState.turns[convId].inlineShownPaths;
    fs.writeFileSync(statePath, JSON.stringify(rawState, null, 2), 'utf8');
    const compatState = loadWorkspaceState(dataDir);
    assert.deepEqual(compatState.turns[convId].inlineShownPaths, []);

    // New turn resets producedPaths & inlineShownPaths, and show_files_inline still marks cardShown
    handleHookPayload({
      hookEventName: 'PreInvocation',
      workspacePaths: [wsB],
      conversationId: convId,
      invocationNum: 2,
      lastUserInput: 'second turn',
    }, { dataDir, pluginRoot: REPO_ROOT });
    const resetState = loadWorkspaceState(dataDir);
    assert.deepEqual(resetState.turns[convId].inlineShownPaths, []);

    handleHookPayload({
      hookEventName: 'PostToolUse',
      workspacePaths: [wsB],
      conversationId: convId,
      toolCall: { name: 'mcp_finder-explorer_finder_show_files_inline', args: { paths: [outB] } },
    }, { dataDir, pluginRoot: REPO_ROOT });

    const wsState = loadWorkspaceState(dataDir);
    assert.equal(wsState.turns[convId].cardShown, true);
    assert.equal(normalizePathKey(wsState.activeWorkspace), normalizePathKey(wsB));
    assert.ok(wsState.outputs.some((o) => normalizePathKey(o.path) === normalizePathKey(outB)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP server prioritizes activeWorkspace and separates outputs across workspaces', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-multi-ws-'));
  const dataDir = path.join(tmpDir, 'data');
  const wsA = path.join(tmpDir, 'ws-alpha');
  const wsB = path.join(tmpDir, 'ws-beta');
  const brainDir = path.join(tmpDir, 'brain');
  const convDir = path.join(brainDir, 'conv-99');
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });
  fs.mkdirSync(convDir, { recursive: true });
  const fileA = path.join(wsA, 'alpha.md');
  const fileB = path.join(wsB, 'beta.md');
  fs.writeFileSync(fileA, 'alpha', 'utf8');
  fs.writeFileSync(fileB, 'beta', 'utf8');
  fs.writeFileSync(path.join(convDir, 'artifact.md'), 'art', 'utf8');

  // Seed workspace state via hook
  handleHookPayload({ hookEventName: 'SessionStart', workspacePaths: [wsA], conversationId: 'c1' }, { dataDir, pluginRoot: REPO_ROOT });
  handleHookPayload({ hookEventName: 'SessionStart', workspacePaths: [wsB], conversationId: 'c2' }, { dataDir, pluginRoot: REPO_ROOT });

  const child = spawn(process.execPath, [SERVER_PATH, `--data_dir=${dataDir}`], {
    cwd: tmpDir,
    env: { ...process.env, ANTIGRAVITY_APP_DATA_DIR: tmpDir },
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
    await rpc('initialize', { protocolVersion: '2025-03-26' });
    const browserRes = await rpc('tools/call', { name: 'open_finder_browser', arguments: {} });
    assert.equal(normalizePathKey(browserRes.structuredContent.listing.currentPath), normalizePathKey(wsB));
    assert.equal(browserRes.structuredContent.roots[0].category, 'workspace');
    assert.equal(browserRes.structuredContent.roots[browserRes.structuredContent.roots.length - 1].category, 'artifacts');

    const wsBOut = await rpc('tools/call', { name: 'get_recent_artifacts', arguments: { scope: 'workspace' } });
    assert.ok(wsBOut.structuredContent.artifacts.items.some((i) => i.name === 'beta.md' && i.workspaceName === 'ws-beta'));
    assert.equal(wsBOut.structuredContent.artifacts.items.some((i) => i.name === 'alpha.md'), false);

    const allOut = await rpc('tools/call', { name: 'get_recent_artifacts', arguments: { scope: 'all_workspaces' } });
    assert.ok(allOut.structuredContent.artifacts.items.some((i) => i.name === 'alpha.md'));
    assert.ok(allOut.structuredContent.artifacts.items.some((i) => i.name === 'beta.md'));

    await rpc('tools/call', { name: 'show_files_inline', arguments: { paths: [fileA] } });
    const wsStateAfter = loadWorkspaceState(dataDir);
    assert.ok(wsStateAfter.outputs.some((o) => normalizePathKey(o.path) === normalizePathKey(fileA) && o.source === 'inline_card'));

    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
  } finally {
    rl.close();
    if (!child.killed) child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
