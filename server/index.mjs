#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  buildBreadcrumbs,
  copyToClipboard,
  expandPath,
  getPlatformInfo,
  getWindowsDrives,
  isFilesystemRoot,
  isHiddenEntry,
  normalizePathKey,
  openInSystem,
  revealInFileManager,
} from './platform.mjs';
import {
  isIgnoredWorkspaceDir,
  isNoiseOutputPath,
  loadWorkspaceState,
  recordOutputFiles,
  resolvePluginDataDir,
} from './workspace-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

export const APP_URI = 'ui://finder-explorer/app.html';
export const INLINE_URI = 'ui://finder-explorer/inline.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const SERVER_INFO = { name: 'finder-explorer', version: '1.3.1' };

const SKIP_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.next',
  '.cache',
  '.idea',
  '.vscode',
  '.gradle',
  'dist-cache',
]);

export function parseArgs(argv) {
  let dataDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data_dir=')) {
      dataDir = arg.slice('--data_dir='.length);
    } else if (arg === '--data_dir' && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    }
  }
  if (!dataDir && process.env.PLUGIN_DATA_DIR) {
    dataDir = process.env.PLUGIN_DATA_DIR;
  }
  return { dataDir };
}

const { dataDir: DATA_DIR } = parseArgs(process.argv.slice(2));
const EFFECTIVE_DATA_DIR = resolvePluginDataDir(DATA_DIR);
const STATE_FILE = path.join(EFFECTIVE_DATA_DIR, 'state.json');

function loadState() {
  const defaults = {
    pinnedPaths: [],
    lastPath: null,
    showHidden: false,
    folderDoubleClick: 'enter', // 'enter' | 'reveal'
  };
  if (!STATE_FILE) return defaults;
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      return {
        ...defaults,
        ...parsed,
        pinnedPaths: Array.isArray(parsed.pinnedPaths) ? parsed.pinnedPaths : [],
      };
    }
  } catch {
    // Ignore corrupt state file and fall back to defaults.
  }
  return defaults;
}

function saveState(nextState) {
  if (!STATE_FILE) return;
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(nextState, null, 2), 'utf8');
  } catch {
    // Non-fatal if persistence directory is not writable.
  }
}

let appState = loadState();

function getAppDataDir() {
  return process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
}

function getBrainDir() {
  return path.join(getAppDataDir(), 'brain');
}

function pathExists(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isDirectoryPath(targetPath) {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function isUsefulWorkspaceCwd(cwd, home) {
  if (!cwd) return false;
  if (isFilesystemRoot(cwd)) return false;
  if (isIgnoredWorkspaceDir(cwd, PLUGIN_ROOT)) return false;
  const cwdKey = normalizePathKey(cwd);
  if (cwdKey === normalizePathKey(PLUGIN_ROOT) || cwdKey === normalizePathKey(home)) {
    return false;
  }
  return isDirectoryPath(cwd);
}

export function getQuickRoots() {
  const home = os.homedir();
  const wsState = loadWorkspaceState(EFFECTIVE_DATA_DIR);
  const roots = [];
  const seen = new Set();

  const pushRoot = (label, rawPath, category, badge) => {
    if (!rawPath) return;
    const resolved = expandPath(rawPath);
    const key = normalizePathKey(resolved);
    if (!key || seen.has(key) || !isDirectoryPath(resolved)) return;
    seen.add(key);
    roots.push({ label, path: resolved, category, badge: badge || null });
  };

  const cwd = process.cwd();
  const activeWs = wsState.activeWorkspace && isDirectoryPath(wsState.activeWorkspace)
    ? wsState.activeWorkspace
    : (isUsefulWorkspaceCwd(cwd, home) ? cwd : null);

  if (activeWs) {
    pushRoot(path.basename(activeWs) || '当前工作区', activeWs, 'workspace', '当前工作区');
  }

  for (const ws of wsState.workspaces) {
    if (ws?.path) {
      pushRoot(ws.name || path.basename(ws.path) || ws.path, ws.path, 'workspace', '工作区');
    }
  }

  if (isUsefulWorkspaceCwd(cwd, home)) {
    pushRoot(path.basename(cwd) || '当前工作区', cwd, 'workspace', '工作区');
  }

  for (const p of appState.pinnedPaths) {
    pushRoot(path.basename(p) || p, p, 'pinned', '收藏');
  }

  const desktopCandidates = [
    path.join(home, 'Desktop'),
    path.join(home, 'OneDrive', 'Desktop'),
  ];
  for (const d of desktopCandidates) {
    if (isDirectoryPath(d)) {
      pushRoot('桌面 (Desktop)', d, 'system');
      break;
    }
  }

  pushRoot('下载 (Downloads)', path.join(home, 'Downloads'), 'system');

  const docsCandidates = [
    path.join(home, 'Documents'),
    path.join(home, 'OneDrive', 'Documents'),
  ];
  for (const d of docsCandidates) {
    if (isDirectoryPath(d)) {
      pushRoot('文档 (Documents)', d, 'system');
      break;
    }
  }

  pushRoot('主目录 (~)', home, 'system');

  if (process.platform === 'win32') {
    for (const drive of getWindowsDrives()) {
      pushRoot(drive.label, drive.path, 'drive', '磁盘');
    }
  }

  pushRoot('对话 Artifact (brain)', getBrainDir(), 'artifacts', 'Artifact');

  return roots;
}

function resolveDefaultPath(requestedPath) {
  if (requestedPath) {
    const resolved = expandPath(requestedPath);
    if (isDirectoryPath(resolved)) return resolved;
    if (pathExists(resolved)) return path.dirname(resolved);
  }

  const wsState = loadWorkspaceState(EFFECTIVE_DATA_DIR);
  if (wsState.activeWorkspace && isDirectoryPath(wsState.activeWorkspace)) {
    return wsState.activeWorkspace;
  }

  const brainKey = normalizePathKey(getBrainDir());
  if (
    appState.lastPath &&
    isDirectoryPath(appState.lastPath) &&
    normalizePathKey(appState.lastPath) !== brainKey
  ) {
    return appState.lastPath;
  }

  const cwd = process.cwd();
  if (isUsefulWorkspaceCwd(cwd, os.homedir())) {
    return cwd;
  }

  for (const ws of wsState.workspaces) {
    if (ws?.path && isDirectoryPath(ws.path)) {
      return ws.path;
    }
  }

  return os.homedir();
}

export function readDirectoryEntries(dirPath, options = {}) {
  const {
    showHidden = false,
    sortBy = 'name',
    sortDir = 'asc',
    query = '',
    limit = 800,
  } = options;

  const resolvedDir = path.resolve(dirPath);
  let dirents;
  try {
    dirents = fs.readdirSync(resolvedDir, { withFileTypes: true });
  } catch (err) {
    if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
      throw new Error(`无权限访问目录：${resolvedDir}`);
    }
    throw new Error(`无法读取目录 ${resolvedDir}：${err instanceof Error ? err.message : String(err)}`);
  }

  const normalizedQuery = query.trim().toLowerCase();
  const entries = [];

  for (const dirent of dirents) {
    if (!showHidden && isHiddenEntry(dirent.name)) {
      continue;
    }
    if (normalizedQuery && !dirent.name.toLowerCase().includes(normalizedQuery)) {
      continue;
    }

    const fullPath = path.join(resolvedDir, dirent.name);
    let isDirectory = dirent.isDirectory();
    const isSymlink = dirent.isSymbolicLink();
    let size = 0;
    let mtimeMs = 0;

    try {
      const lstat = fs.lstatSync(fullPath);
      size = lstat.size;
      mtimeMs = lstat.mtimeMs;
      if (isSymlink) {
        try {
          const targetStat = fs.statSync(fullPath);
          isDirectory = targetStat.isDirectory();
          if (!isDirectory) size = targetStat.size;
        } catch {
          // Broken symlink stays non-directory.
        }
      }
    } catch {
      // Unreadable entry; keep minimal info.
    }

    const ext = isDirectory ? '' : path.extname(dirent.name).toLowerCase();
    entries.push({
      name: dirent.name,
      path: fullPath,
      isDirectory,
      isSymlink,
      size,
      mtimeMs,
      ext,
    });
  }

  const direction = sortDir === 'desc' ? -1 : 1;
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    if (sortBy === 'mtime') {
      if (a.mtimeMs !== b.mtimeMs) return (a.mtimeMs - b.mtimeMs) * direction;
    } else if (sortBy === 'size') {
      if (a.size !== b.size) return (a.size - b.size) * direction;
    } else if (sortBy === 'ext') {
      const extCmp = a.ext.localeCompare(b.ext);
      if (extCmp !== 0) return extCmp * direction;
    }
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }) * direction;
  });

  const totalCount = entries.length;
  const truncated = totalCount > limit;
  const sliced = truncated ? entries.slice(0, limit) : entries;
  const parentPath = path.dirname(resolvedDir) !== resolvedDir ? path.dirname(resolvedDir) : null;

  return {
    currentPath: resolvedDir,
    parentPath,
    breadcrumbs: buildBreadcrumbs(resolvedDir),
    entries: sliced,
    totalCount,
    truncated,
  };
}

function collectBrainArtifacts({ includeInternal = false, query = '', limit = 150 } = {}) {
  const brainDir = getBrainDir();
  if (!isDirectoryPath(brainDir)) {
    return { brainDir, items: [], totalConversations: 0 };
  }

  const normalizedQuery = query.trim().toLowerCase();
  const convDirs = fs
    .readdirSync(brainDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => {
      const full = path.join(brainDir, d.name);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(full).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      return { id: d.name, full, mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 20);

  const items = [];

  const walk = (dir, convId, convRoot, depth) => {
    if (depth > 3) return;
    let children;
    try {
      children = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of children) {
      if (!includeInternal && entry.name.startsWith('.')) continue;
      if (!includeInternal && entry.name.endsWith('.resolved') && entry.name.includes('.metadata.json')) continue;
      if (!includeInternal && entry.name.endsWith('.metadata.json')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, convId, convRoot, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;

      const rel = path.relative(convRoot, fullPath);
      if (normalizedQuery) {
        const hay = `${entry.name} ${rel} ${convId}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) continue;
      }

      try {
        const stat = fs.statSync(fullPath);
        items.push({
          name: entry.name,
          path: fullPath,
          relativePath: rel,
          conversationId: convId,
          isCurrentConversation: convId === process.env.ANTIGRAVITY_CONVERSATION_ID,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          ext: path.extname(entry.name).toLowerCase(),
        });
      } catch {
        // Ignore unreadable file.
      }
    }
  };

  for (const conv of convDirs) {
    walk(conv.full, conv.id, conv.full, 0);
  }

  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return {
    brainDir,
    totalConversations: convDirs.length,
    items: items.slice(0, limit),
  };
}

export function collectWorkspaceOutputs({
  scope = 'workspace',
  workspacePath = null,
  includeInternal = false,
  query = '',
  limit = 150,
} = {}) {
  const wsState = loadWorkspaceState(EFFECTIVE_DATA_DIR);
  const validWorkspaces = wsState.workspaces.filter((w) => w?.path && isDirectoryPath(w.path));
  const activeWorkspace = wsState.activeWorkspace && isDirectoryPath(wsState.activeWorkspace)
    ? wsState.activeWorkspace
    : (isUsefulWorkspaceCwd(process.cwd(), os.homedir()) ? process.cwd() : (validWorkspaces[0]?.path || null));

  if (scope === 'brain') {
    const brain = collectBrainArtifacts({ includeInternal, query, limit });
    return {
      scope: 'brain',
      brainDir: brain.brainDir,
      activeWorkspace,
      selectedWorkspace: null,
      workspaces: validWorkspaces,
      totalConversations: brain.totalConversations,
      items: brain.items,
    };
  }

  const normalizedQuery = query.trim().toLowerCase();
  const targetWorkspaces = [];
  const targetKeys = new Set();

  const addTargetWs = (rawPath) => {
    if (!rawPath) return;
    const resolved = expandPath(rawPath);
    const key = normalizePathKey(resolved);
    if (!key || targetKeys.has(key) || !isDirectoryPath(resolved)) return;
    targetKeys.add(key);
    targetWorkspaces.push(resolved);
  };

  if (scope === 'all_workspaces') {
    for (const w of validWorkspaces.slice(0, 10)) {
      addTargetWs(w.path);
    }
    if (targetWorkspaces.length === 0 && activeWorkspace) {
      addTargetWs(activeWorkspace);
    }
  } else {
    if (workspacePath) {
      addTargetWs(workspacePath);
    } else if (activeWorkspace) {
      addTargetWs(activeWorkspace);
    }
  }

  const selectedWorkspace = scope === 'workspace' ? (targetWorkspaces[0] || null) : null;
  const itemByKey = new Map();

  // 1. Merge tracked outputs recorded by hooks / inline cards
  for (const out of wsState.outputs) {
    if (!out?.path || !out?.workspacePath) continue;
    const wsKey = normalizePathKey(out.workspacePath);
    if (targetKeys.size > 0 && !targetKeys.has(wsKey)) continue;
    if (!includeInternal && isNoiseOutputPath(out.path)) continue;

    try {
      const st = fs.statSync(out.path);
      if (!st.isFile()) continue;
      const rel = path.relative(out.workspacePath, out.path) || out.name;
      const wsName = out.workspaceName || path.basename(out.workspacePath) || out.workspacePath;
      if (normalizedQuery) {
        const hay = `${out.name} ${rel} ${wsName}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) continue;
      }
      itemByKey.set(normalizePathKey(out.path), {
        name: out.name || path.basename(out.path),
        path: out.path,
        relativePath: rel,
        workspacePath: out.workspacePath,
        workspaceName: wsName,
        size: st.size,
        mtimeMs: Math.max(st.mtimeMs, out.updatedAt || 0),
        ext: path.extname(out.path).toLowerCase(),
        isTrackedOutput: true,
        source: out.source || 'hook',
      });
    } catch {
      // Ignore deleted or unreadable tracked file.
    }
  }

  // 2. Scan target workspace directory trees
  for (const wsRoot of targetWorkspaces) {
    const wsName = path.basename(wsRoot) || wsRoot;
    let visited = 0;

    const walkWs = (dir, depth) => {
      if (depth > 4 || visited >= 1500) return;
      let children;
      try {
        children = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of children) {
        if (visited >= 1500) break;
        visited += 1;

        if (entry.isDirectory()) {
          if (SKIP_SCAN_DIRS.has(entry.name)) continue;
          if (!includeInternal && isHiddenEntry(entry.name)) continue;
          walkWs(path.join(dir, entry.name), depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;

        const fullPath = path.join(dir, entry.name);
        if (!includeInternal && (isHiddenEntry(entry.name) || isNoiseOutputPath(fullPath))) {
          continue;
        }

        const rel = path.relative(wsRoot, fullPath) || entry.name;
        if (normalizedQuery) {
          const hay = `${entry.name} ${rel} ${wsName}`.toLowerCase();
          if (!hay.includes(normalizedQuery)) continue;
        }

        const key = normalizePathKey(fullPath);
        if (itemByKey.has(key)) continue;

        try {
          const st = fs.statSync(fullPath);
          itemByKey.set(key, {
            name: entry.name,
            path: fullPath,
            relativePath: rel,
            workspacePath: wsRoot,
            workspaceName: wsName,
            size: st.size,
            mtimeMs: st.mtimeMs,
            ext: path.extname(entry.name).toLowerCase(),
            isTrackedOutput: false,
            source: 'workspace_scan',
          });
        } catch {
          // Ignore unreadable file.
        }
      }
    };

    walkWs(wsRoot, 0);
  }

  const items = Array.from(itemByKey.values())
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit);

  return {
    scope,
    brainDir: getBrainDir(),
    activeWorkspace,
    selectedWorkspace,
    workspaces: validWorkspaces,
    items,
  };
}

function readAppHtml() {
  const htmlPath = process.env.FINDER_EXPLORER_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');
  return fs.readFileSync(htmlPath, 'utf8');
}

function readInlineHtml() {
  const htmlPath = process.env.FINDER_EXPLORER_INLINE_HTML || path.join(PLUGIN_ROOT, 'dist', 'inline.html');
  return fs.readFileSync(htmlPath, 'utf8');
}

export function buildInlineItems(args = {}) {
  const rawPaths = Array.isArray(args.paths) ? args.paths.filter((p) => typeof p === 'string' && p.trim()) : [];
  if (rawPaths.length > 0) {
    const items = [];
    const existingFiles = [];
    for (const raw of rawPaths.slice(0, 50)) {
      const resolved = expandPath(raw);
      if (!resolved) continue;
      let exists = false;
      let isDirectory = false;
      let isSymlink = false;
      let size = 0;
      let mtimeMs = 0;
      try {
        const lstat = fs.lstatSync(resolved);
        exists = true;
        isSymlink = lstat.isSymbolicLink();
        size = lstat.size;
        mtimeMs = lstat.mtimeMs;
        isDirectory = lstat.isDirectory();
        if (isSymlink) {
          try {
            const st = fs.statSync(resolved);
            isDirectory = st.isDirectory();
            if (!isDirectory) size = st.size;
          } catch {
            // Broken symlink
          }
        }
        if (!isDirectory) {
          existingFiles.push(resolved);
        }
      } catch {
        exists = false;
      }
      items.push({
        name: path.basename(resolved) || resolved,
        path: resolved,
        parentDir: path.dirname(resolved),
        exists,
        isDirectory,
        isSymlink,
        size,
        mtimeMs,
        ext: isDirectory ? '' : path.extname(resolved).toLowerCase(),
      });
    }

    if (existingFiles.length > 0) {
      recordOutputFiles(EFFECTIVE_DATA_DIR, existingFiles, {
        source: 'inline_card',
        markTurnProduced: false,
      });
    }

    return {
      title: args.title || '产出文件列表',
      sourceDir: items[0]?.parentDir || null,
      items,
      platform: getPlatformInfo(),
    };
  }

  if (args.directory) {
    const targetDir = resolveDefaultPath(args.directory);
    const listing = readDirectoryEntries(targetDir, {
      showHidden: appState.showHidden,
      sortBy: 'mtime',
      sortDir: 'desc',
      limit: 30,
    });
    return {
      title: args.title || `目录：${path.basename(listing.currentPath) || listing.currentPath}`,
      sourceDir: listing.currentPath,
      items: listing.entries.map((e) => ({
        ...e,
        parentDir: listing.currentPath,
        exists: true,
      })),
      platform: getPlatformInfo(),
    };
  }

  const wsRecent = collectWorkspaceOutputs({ scope: 'workspace', limit: 15 });
  if (wsRecent.items.length > 0) {
    return {
      title: args.title || `工作区最近产出（${path.basename(wsRecent.selectedWorkspace || '') || '当前工作区'}）`,
      sourceDir: wsRecent.selectedWorkspace || wsRecent.activeWorkspace,
      items: wsRecent.items.map((item) => ({
        name: item.name,
        path: item.path,
        parentDir: path.dirname(item.path),
        exists: true,
        isDirectory: false,
        isSymlink: false,
        size: item.size,
        mtimeMs: item.mtimeMs,
        ext: item.ext,
        subLabel: item.relativePath,
      })),
      platform: getPlatformInfo(),
    };
  }

  const recent = collectBrainArtifacts({ limit: 15 });
  return {
    title: args.title || '最近对话 Artifact 文件',
    sourceDir: recent.brainDir,
    items: recent.items.map((item) => ({
      name: item.name,
      path: item.path,
      parentDir: path.dirname(item.path),
      exists: true,
      isDirectory: false,
      isSymlink: false,
      size: item.size,
      mtimeMs: item.mtimeMs,
      ext: item.ext,
      subLabel: item.relativePath,
    })),
    platform: getPlatformInfo(),
  };
}

const platformMeta = getPlatformInfo();
const browserEntryTitle = platformMeta.isWindows ? '文件资源管理器' : 'Finder 浏览器';

export const TOOLS = [
  {
    name: 'open_finder_browser',
    title: browserEntryTitle,
    description:
      `打开${browserEntryTitle}面板（侧边栏或全局视图），默认浏览当前活跃工作区并按各自工作区归档产物，双击任意文件即可弹出系统${platformMeta.fileManagerName}并高亮定位该文件。`,
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '可选：初始浏览的目录或文件路径',
        },
        mode: {
          type: 'string',
          enum: ['directory', 'artifacts'],
          description: '可选：初始视图模式（directory 目录浏览，artifacts 工作区产出）',
        },
        scope: {
          type: 'string',
          enum: ['workspace', 'all_workspaces', 'brain'],
          description: '可选：产出视图范围（workspace 当前工作区，all_workspaces 全部工作区，brain 对话 Artifact）',
        },
        workspacePath: {
          type: 'string',
          description: '可选：指定要查看产出的工作区目录绝对路径',
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: browserEntryTitle },
          { type: 'global', title: browserEntryTitle },
        ],
      },
    },
  },
  {
    name: 'show_files_inline',
    title: '消息内嵌文件卡片',
    description:
      `直接在对话消息列表内渲染可交互的文件列表卡片，用户在聊天中双击任意文件即可弹出系统${platformMeta.fileManagerName}（${platformMeta.openHint}）并高亮选中该文件。`,
    inputSchema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: '要在消息卡片中展示的文件或目录绝对路径列表',
        },
        directory: {
          type: 'string',
          description: '可选：未传 paths 时列出指定目录下的文件',
        },
        title: {
          type: 'string',
          description: '可选：卡片标题，例如“已生成文件”',
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: INLINE_URI,
      },
    },
  },
  {
    name: 'list_directory',
    title: '列出目录内容',
    description: `列出指定目录下的文件与子文件夹，供${browserEntryTitle}面板使用。`,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        showHidden: { type: 'boolean' },
        sortBy: { type: 'string', enum: ['name', 'mtime', 'size', 'ext'] },
        sortDir: { type: 'string', enum: ['asc', 'desc'] },
        query: { type: 'string' },
      },
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'get_recent_artifacts',
    title: '按工作区获取最近产出',
    description: '按工作区获取最近产出文件（支持当前工作区、全部工作区或对话 Artifact）。',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['workspace', 'all_workspaces', 'brain'] },
        workspacePath: { type: 'string' },
        includeInternal: { type: 'boolean' },
        query: { type: 'string' },
      },
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'reveal_in_finder',
    title: `在${platformMeta.fileManagerName}中定位显示`,
    description: `调用系统${platformMeta.fileManagerName}（${platformMeta.openHint}）弹出并高亮选中指定文件或目录。`,
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: `要在${platformMeta.fileManagerName}中定位显示的文件或目录绝对路径`,
        },
      },
      required: ['path'],
    },
    _meta: {
      ui: {
        visibility: ['model', 'app'],
      },
    },
  },
  {
    name: 'open_in_system',
    title: '用系统默认程序打开',
    description: '调用系统默认应用程序打开文件或直接打开目录窗口。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      required: ['path'],
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'update_browser_prefs',
    title: '保存面板偏好',
    description: '保存收藏路径、隐藏文件显示开关与双击文件夹行为。',
    inputSchema: {
      type: 'object',
      properties: {
        pinPath: { type: 'string' },
        unpinPath: { type: 'string' },
        showHidden: { type: 'boolean' },
        folderDoubleClick: { type: 'string', enum: ['enter', 'reveal'] },
      },
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'copy_to_clipboard',
    title: '复制文本到系统剪贴板',
    description: '将文件路径等文本写入操作系统原生剪贴板，绕过浏览器 iframe 剪贴板权限限制。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
      },
      required: ['text'],
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
];

export async function handleToolCall(name, args = {}) {
  const currentPlatform = getPlatformInfo();

  if (name === 'show_files_inline') {
    const inlineData = buildInlineItems(args);
    return {
      content: [
        {
          type: 'text',
          text: `已在消息中展示 ${inlineData.items.length} 个文件（${inlineData.title}），双击任意文件即可在${currentPlatform.fileManagerName}中定位显示。`,
        },
      ],
      structuredContent: inlineData,
    };
  }

  if (name === 'open_finder_browser') {
    const mode = args.mode === 'artifacts' ? 'artifacts' : 'directory';
    const scope = args.scope || 'workspace';
    const targetPath = resolveDefaultPath(args.path);
    const listing = readDirectoryEntries(targetPath, {
      showHidden: appState.showHidden,
      limit: 300,
    });
    const artifacts = mode === 'artifacts'
      ? collectWorkspaceOutputs({
          scope,
          workspacePath: args.workspacePath || null,
        })
      : null;
    const roots = getQuickRoots();
    const wsState = loadWorkspaceState(EFFECTIVE_DATA_DIR);

    if (args.path && isDirectoryPath(targetPath)) {
      appState.lastPath = targetPath;
      saveState(appState);
    }

    return {
      content: [
        {
          type: 'text',
          text: `已打开${browserEntryTitle}，当前目录：${listing.currentPath}（共 ${listing.totalCount} 项）。在面板中双击任意文件即可在${currentPlatform.fileManagerName}中弹出并定位。`,
        },
      ],
      structuredContent: {
        mode,
        listing,
        artifacts,
        roots,
        workspaces: wsState.workspaces,
        activeWorkspace: wsState.activeWorkspace,
        platform: currentPlatform,
        prefs: {
          showHidden: appState.showHidden,
          folderDoubleClick: appState.folderDoubleClick,
          pinnedPaths: appState.pinnedPaths,
        },
        highlightPath: args.path && !isDirectoryPath(expandPath(args.path)) ? expandPath(args.path) : null,
      },
    };
  }

  if (name === 'list_directory') {
    const targetPath = resolveDefaultPath(args.path);
    const showHidden = typeof args.showHidden === 'boolean' ? args.showHidden : appState.showHidden;
    const listing = readDirectoryEntries(targetPath, {
      showHidden,
      sortBy: args.sortBy || 'name',
      sortDir: args.sortDir || 'asc',
      query: args.query || '',
      limit: 800,
    });
    appState.lastPath = listing.currentPath;
    saveState(appState);

    const wsState = loadWorkspaceState(EFFECTIVE_DATA_DIR);

    return {
      content: [{ type: 'text', text: `${listing.currentPath} (${listing.totalCount})` }],
      structuredContent: {
        listing,
        roots: getQuickRoots(),
        workspaces: wsState.workspaces,
        activeWorkspace: wsState.activeWorkspace,
        platform: currentPlatform,
        prefs: {
          showHidden: appState.showHidden,
          folderDoubleClick: appState.folderDoubleClick,
          pinnedPaths: appState.pinnedPaths,
        },
      },
    };
  }

  if (name === 'get_recent_artifacts') {
    const artifacts = collectWorkspaceOutputs({
      scope: args.scope || 'workspace',
      workspacePath: args.workspacePath || null,
      includeInternal: Boolean(args.includeInternal),
      query: args.query || '',
    });
    return {
      content: [{ type: 'text', text: `共找到 ${artifacts.items.length} 个最近产出文件。` }],
      structuredContent: {
        artifacts,
        roots: getQuickRoots(),
        workspaces: artifacts.workspaces,
        activeWorkspace: artifacts.activeWorkspace,
        platform: currentPlatform,
      },
    };
  }

  if (name === 'reveal_in_finder') {
    const targetPath = expandPath(args.path);
    if (!targetPath || !pathExists(targetPath)) {
      return {
        isError: true,
        content: [{ type: 'text', text: `文件或目录不存在：${args.path || '(空路径)'}` }],
      };
    }
    await revealInFileManager(targetPath, { isDirectory: isDirectoryPath(targetPath) });
    return {
      content: [{ type: 'text', text: `已在${currentPlatform.fileManagerName}中定位显示：${targetPath}` }],
      structuredContent: { ok: true, path: targetPath, action: 'reveal', platform: currentPlatform },
    };
  }

  if (name === 'open_in_system') {
    const targetPath = expandPath(args.path);
    if (!targetPath || !pathExists(targetPath)) {
      return {
        isError: true,
        content: [{ type: 'text', text: `文件或目录不存在：${args.path || '(空路径)'}` }],
      };
    }
    await openInSystem(targetPath);
    return {
      content: [{ type: 'text', text: `已用系统默认方式打开：${targetPath}` }],
      structuredContent: { ok: true, path: targetPath, action: 'open', platform: currentPlatform },
    };
  }

  if (name === 'copy_to_clipboard') {
    const text = typeof args.text === 'string' ? args.text : '';
    if (!text) {
      return {
        isError: true,
        content: [{ type: 'text', text: '剪贴板内容不能为空' }],
      };
    }
    await copyToClipboard(text);
    return {
      content: [{ type: 'text', text: '已复制到系统剪贴板' }],
      structuredContent: { ok: true, length: text.length },
    };
  }

  if (name === 'update_browser_prefs') {
    if (typeof args.showHidden === 'boolean') {
      appState.showHidden = args.showHidden;
    }
    if (args.folderDoubleClick === 'enter' || args.folderDoubleClick === 'reveal') {
      appState.folderDoubleClick = args.folderDoubleClick;
    }
    if (args.pinPath) {
      const resolved = expandPath(args.pinPath);
      const resolvedKey = normalizePathKey(resolved);
      const alreadyPinned = appState.pinnedPaths.some((p) => normalizePathKey(p) === resolvedKey);
      if (isDirectoryPath(resolved) && !alreadyPinned) {
        appState.pinnedPaths = [...appState.pinnedPaths, resolved];
      }
    }
    if (args.unpinPath) {
      const resolvedKey = normalizePathKey(expandPath(args.unpinPath));
      appState.pinnedPaths = appState.pinnedPaths.filter((p) => normalizePathKey(p) !== resolvedKey);
    }
    saveState(appState);
    const wsState = loadWorkspaceState(EFFECTIVE_DATA_DIR);
    return {
      content: [{ type: 'text', text: '偏好已保存' }],
      structuredContent: {
        prefs: {
          showHidden: appState.showHidden,
          folderDoubleClick: appState.folderDoubleClick,
          pinnedPaths: appState.pinnedPaths,
        },
        roots: getQuickRoots(),
        workspaces: wsState.workspaces,
        activeWorkspace: wsState.activeWorkspace,
        platform: currentPlatform,
      },
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `未知工具：${name}` }],
  };
}

function sendResponse(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function sendError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

export async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  // Notifications have no id and expect no response.
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      const protocolVersion = params?.protocolVersion || '2025-03-26';
      sendResponse(id, {
        protocolVersion,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: SERVER_INFO,
      });
      return;
    }

    if (method === 'ping') {
      sendResponse(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResponse(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const result = await handleToolCall(toolName, toolArgs);
      sendResponse(id, result);
      return;
    }

    if (method === 'resources/list') {
      sendResponse(id, {
        resources: [
          {
            uri: APP_URI,
            name: `${browserEntryTitle}界面`,
            description: `Antigravity 侧边栏文件浏览器，双击文件调用系统${platformMeta.fileManagerName}定位显示`,
            mimeType: APP_MIME_TYPE,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
          {
            uri: INLINE_URI,
            name: '消息内嵌文件卡片',
            description: `在对话消息流中直接展示文件列表，双击任意文件弹出系统${platformMeta.fileManagerName}定位显示`,
            mimeType: APP_MIME_TYPE,
            _meta: {
              ui: {
                prefersBorder: true,
              },
            },
          },
        ],
      });
      return;
    }

    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri !== APP_URI && uri !== INLINE_URI) {
        sendError(id, -32602, `Resource not found: ${uri}`);
        return;
      }
      const isInline = uri === INLINE_URI;
      const html = isInline ? readInlineHtml() : readAppHtml();
      sendResponse(id, {
        contents: [
          {
            uri,
            mimeType: APP_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: isInline,
              },
            },
          },
        ],
      });
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    if (method === 'tools/call') {
      sendResponse(id, {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      });
      return;
    }
    sendError(id, -32603, err instanceof Error ? err.message : String(err));
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return normalizePathKey(__filename) === normalizePathKey(path.resolve(process.argv[1]));
}

if (isMainModule()) {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      process.stderr.write(`Invalid JSON-RPC input: ${err}\n`);
      return;
    }
    handleMessage(parsed);
  });

  rl.on('close', () => {
    process.exit(0);
  });
}
