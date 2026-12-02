import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  expandPath,
  isFilesystemRoot,
  isHiddenEntry,
  normalizePathKey,
} from './platform.mjs';

const MAX_WORKSPACES = 20;
const MAX_OUTPUTS = 300;
const MAX_TURNS = 50;

const PROJECT_MARKERS = [
  '.git',
  'package.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'plugin.json',
];

function getAppDataDir() {
  return process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
}

export function resolvePluginDataDir(explicitDataDir = null) {
  const candidates = [
    explicitDataDir,
    process.env.PLUGIN_DATA,
    process.env.PLUGIN_DATA_DIR,
    path.join(getAppDataDir(), 'plugin_data', 'finder-explorer'),
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return expandPath(candidate.trim());
    }
  }
  return path.join(getAppDataDir(), 'plugin_data', 'finder-explorer');
}

export function getWorkspaceStateFile(dataDir) {
  return path.join(resolvePluginDataDir(dataDir), 'workspace-state.json');
}

function createEmptyState() {
  return {
    activeWorkspace: null,
    workspaces: [],
    outputs: [],
    turns: {},
  };
}

export function loadWorkspaceState(dataDir) {
  const file = getWorkspaceStateFile(dataDir);
  const defaults = createEmptyState();
  try {
    if (!fs.existsSync(file)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rawTurns = parsed.turns && typeof parsed.turns === 'object' && !Array.isArray(parsed.turns) ? parsed.turns : {};
    const turns = {};
    for (const [k, v] of Object.entries(rawTurns)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        turns[k] = {
          ...v,
          producedPaths: Array.isArray(v.producedPaths) ? v.producedPaths : [],
          inlineShownPaths: Array.isArray(v.inlineShownPaths) ? v.inlineShownPaths : [],
        };
      }
    }
    return {
      activeWorkspace: typeof parsed.activeWorkspace === 'string' ? parsed.activeWorkspace : null,
      workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [],
      outputs: Array.isArray(parsed.outputs) ? parsed.outputs : [],
      turns,
    };
  } catch {
    return defaults;
  }
}

export function saveWorkspaceState(dataDir, state) {
  const file = getWorkspaceStateFile(dataDir);
  const dir = path.dirname(file);
  const payload = JSON.stringify(state, null, 2);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `workspace-state.tmp.${process.pid}.${Date.now()}`);
    try {
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure.
      }
      fs.writeFileSync(file, payload, 'utf8');
    }
  } catch {
    // Non-fatal if persistence directory is not writable.
  }
}

function isSameOrSubPath(targetPath, basePath, platform = process.platform) {
  const targetKey = normalizePathKey(targetPath, platform);
  const baseKey = normalizePathKey(basePath, platform);
  if (!targetKey || !baseKey) return false;
  if (targetKey === baseKey) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  const prefix = baseKey.endsWith(sep) ? baseKey : `${baseKey}${sep}`;
  return targetKey.startsWith(prefix);
}

export function isIgnoredWorkspaceDir(dirPath, pluginRoot = null) {
  if (!dirPath || typeof dirPath !== 'string') return true;
  const resolved = expandPath(dirPath);
  if (!resolved) return true;
  if (isFilesystemRoot(resolved)) return true;

  const key = normalizePathKey(resolved);
  const homeKey = normalizePathKey(os.homedir());
  if (key === homeKey) return true;

  if (pluginRoot && isSameOrSubPath(resolved, pluginRoot)) {
    return true;
  }

  const brainDir = path.join(getAppDataDir(), 'brain');
  if (isSameOrSubPath(resolved, brainDir)) {
    return true;
  }

  if (process.platform === 'win32') {
    const winRoot = process.env.SystemRoot || 'C:\\Windows';
    const sys32 = path.join(winRoot, 'System32');
    if (key === normalizePathKey(winRoot) || key === normalizePathKey(sys32)) {
      return true;
    }
  }

  return false;
}

export function isNoiseOutputPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return true;
  const normalized = filePath.replace(/\\/g, '/');
  const lower = normalized.toLowerCase();
  const base = path.basename(filePath);

  if (isHiddenEntry(base)) return true;
  if (lower.endsWith('.tmp') || lower.endsWith('.temp') || lower.endsWith('.swp')) return true;
  if (lower.endsWith('.metadata.json') || (lower.includes('.metadata.json') && lower.endsWith('.resolved'))) {
    return true;
  }

  const segments = lower.split('/').filter(Boolean);
  const noiseSegments = new Set([
    '.system_generated',
    '.git',
    'node_modules',
    'plugin_data',
    'scratch',
    '__pycache__',
  ]);
  for (const seg of segments) {
    if (noiseSegments.has(seg)) return true;
  }

  return false;
}

function isExistingDir(targetPath) {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

export function recordWorkspaces(dataDir, candidatePaths = [], opts = {}) {
  const { pluginRoot = null } = opts;
  const state = loadWorkspaceState(dataDir);
  const now = Date.now();
  const validResolved = [];

  for (const raw of Array.isArray(candidatePaths) ? candidatePaths : []) {
    if (!raw || typeof raw !== 'string') continue;
    const resolved = expandPath(raw);
    if (!resolved || isIgnoredWorkspaceDir(resolved, pluginRoot) || !isExistingDir(resolved)) {
      continue;
    }
    const key = normalizePathKey(resolved);
    if (!validResolved.some((item) => item.key === key)) {
      validResolved.push({ path: resolved, key });
    }
  }

  if (validResolved.length === 0) {
    return state;
  }

  const byKey = new Map();
  for (const item of state.workspaces) {
    if (item && typeof item.path === 'string') {
      byKey.set(normalizePathKey(item.path), item);
    }
  }

  for (const { path: wsPath, key } of validResolved) {
    const existing = byKey.get(key);
    byKey.set(key, {
      path: wsPath,
      name: path.basename(wsPath) || wsPath,
      lastSeenAt: now,
      firstSeenAt: existing?.firstSeenAt || now,
    });
  }

  state.activeWorkspace = validResolved[0].path;
  state.workspaces = Array.from(byKey.values())
    .sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))
    .slice(0, MAX_WORKSPACES);

  saveWorkspaceState(dataDir, state);
  return state;
}

export function resolveWorkspaceForFile(filePath, workspaces = [], preferredWorkspace = null) {
  const resolvedFile = expandPath(filePath);
  if (!resolvedFile) return null;

  const candidates = [];
  for (const ws of Array.isArray(workspaces) ? workspaces : []) {
    const p = typeof ws === 'string' ? ws : ws?.path;
    if (p) candidates.push(expandPath(p));
  }
  if (preferredWorkspace) {
    candidates.push(expandPath(preferredWorkspace));
  }

  let bestMatch = null;
  let bestLen = -1;
  for (const wsPath of candidates) {
    if (!wsPath || isIgnoredWorkspaceDir(wsPath)) continue;
    if (isSameOrSubPath(resolvedFile, wsPath) && wsPath.length > bestLen) {
      bestMatch = wsPath;
      bestLen = wsPath.length;
    }
  }
  if (bestMatch) return bestMatch;

  let current = path.dirname(resolvedFile);
  for (let depth = 0; depth < 6; depth += 1) {
    if (isIgnoredWorkspaceDir(current)) break;
    for (const marker of PROJECT_MARKERS) {
      try {
        if (fs.existsSync(path.join(current, marker))) {
          return current;
        }
      } catch {
        // Ignore unreadable dir.
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return path.dirname(resolvedFile);
}

function pruneTurns(turns) {
  const entries = Object.entries(turns || {});
  if (entries.length <= MAX_TURNS) return turns;
  entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
  return Object.fromEntries(entries.slice(0, MAX_TURNS));
}

export function recordOutputFiles(dataDir, filePaths = [], opts = {}) {
  const {
    workspacePath = null,
    conversationId = null,
    source = 'hook',
    markTurnProduced = false,
  } = opts;

  const state = loadWorkspaceState(dataDir);
  const now = Date.now();
  const preferredWs = workspacePath ? expandPath(workspacePath) : state.activeWorkspace;

  const byKey = new Map();
  for (const item of state.outputs) {
    if (item && typeof item.path === 'string') {
      byKey.set(normalizePathKey(item.path), item);
    }
  }

  const recordedPaths = [];
  for (const raw of Array.isArray(filePaths) ? filePaths : []) {
    if (!raw || typeof raw !== 'string') continue;
    const resolved = expandPath(raw);
    if (!resolved || isNoiseOutputPath(resolved)) continue;

    try {
      if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }

    const ws = resolveWorkspaceForFile(resolved, state.workspaces, preferredWs);
    const key = normalizePathKey(resolved);
    const wsName = ws ? path.basename(ws) || ws : '';
    const rel = ws ? path.relative(ws, resolved) : path.basename(resolved);

    byKey.set(key, {
      path: resolved,
      name: path.basename(resolved),
      relativePath: rel || path.basename(resolved),
      workspacePath: ws,
      workspaceName: wsName,
      conversationId: conversationId || byKey.get(key)?.conversationId || null,
      source,
      updatedAt: now,
    });
    recordedPaths.push(resolved);
  }

  if (recordedPaths.length === 0) {
    return state;
  }

  state.outputs = Array.from(byKey.values())
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_OUTPUTS);

  if (markTurnProduced && conversationId) {
    const turn = state.turns[conversationId] || {
      lastUserInput: '',
      workspacePath: preferredWs || null,
      producedPaths: [],
      inlineShownPaths: [],
      cardShown: false,
      remindedOnce: false,
      updatedAt: now,
    };
    if (!Array.isArray(turn.inlineShownPaths)) {
      turn.inlineShownPaths = [];
    }
    const existingKeys = new Set((turn.producedPaths || []).map((p) => normalizePathKey(p)));
    const nextProduced = [...(turn.producedPaths || [])];
    for (const p of recordedPaths) {
      const k = normalizePathKey(p);
      if (!existingKeys.has(k)) {
        existingKeys.add(k);
        nextProduced.push(p);
      }
    }
    turn.producedPaths = nextProduced;
    turn.updatedAt = now;
    if (!turn.workspacePath && preferredWs) turn.workspacePath = preferredWs;
    state.turns[conversationId] = turn;
    state.turns = pruneTurns(state.turns);
  }

  saveWorkspaceState(dataDir, state);
  return state;
}

export function resetTurnState(dataDir, conversationId, workspacePath = null, lastUserInput = '') {
  if (!conversationId) return loadWorkspaceState(dataDir);
  const state = loadWorkspaceState(dataDir);
  state.turns[conversationId] = {
    lastUserInput: typeof lastUserInput === 'string' ? lastUserInput : '',
    workspacePath: workspacePath ? expandPath(workspacePath) : state.activeWorkspace,
    producedPaths: [],
    inlineShownPaths: [],
    cardShown: false,
    remindedOnce: false,
    updatedAt: Date.now(),
  };
  state.turns = pruneTurns(state.turns);
  saveWorkspaceState(dataDir, state);
  return state;
}

export function markTurnCardShown(dataDir, conversationId) {
  if (!conversationId) return loadWorkspaceState(dataDir);
  const state = loadWorkspaceState(dataDir);
  const existing = state.turns[conversationId] || {
    lastUserInput: '',
    workspacePath: state.activeWorkspace,
    producedPaths: [],
    inlineShownPaths: [],
    cardShown: false,
    remindedOnce: false,
  };
  if (!Array.isArray(existing.inlineShownPaths)) {
    existing.inlineShownPaths = [];
  }
  existing.cardShown = true;
  existing.updatedAt = Date.now();
  state.turns[conversationId] = existing;
  saveWorkspaceState(dataDir, state);
  return state;
}

export function extractWrittenPathsFromToolCall(toolCall, fallbackCwd = null) {
  if (!toolCall || typeof toolCall !== 'object') return [];
  const args = toolCall.args && typeof toolCall.args === 'object' ? toolCall.args : {};
  const baseCwd = (typeof args.cwd === 'string' && args.cwd.trim()) ? args.cwd.trim() : fallbackCwd;

  const resolveCandidate = (rawPath) => {
    if (!rawPath || typeof rawPath !== 'string' || !rawPath.trim()) return null;
    const trimmed = rawPath.trim();
    if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('~') || trimmed.startsWith('file://')) {
      return expandPath(trimmed);
    }
    if (baseCwd) {
      return expandPath(path.resolve(expandPath(baseCwd), trimmed));
    }
    return expandPath(trimmed);
  };

  const results = [];
  const singleKeys = ['Path', 'path', 'TargetFile', 'targetFile', 'filePath'];
  for (const key of singleKeys) {
    if (typeof args[key] === 'string' && args[key].trim()) {
      const p = resolveCandidate(args[key]);
      if (p) results.push(p);
    }
  }

  if (Array.isArray(args.edits)) {
    for (const edit of args.edits) {
      if (edit && typeof edit.path === 'string' && edit.path.trim()) {
        const p = resolveCandidate(edit.path);
        if (p) results.push(p);
      }
    }
  }

  const dedup = [];
  const seen = new Set();
  for (const p of results) {
    const k = normalizePathKey(p);
    if (k && !seen.has(k)) {
      seen.add(k);
      dedup.push(p);
    }
  }
  return dedup;
}
