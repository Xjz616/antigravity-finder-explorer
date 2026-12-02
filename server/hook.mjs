#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expandPath, normalizePathKey } from './platform.mjs';
import {
  extractWrittenPathsFromToolCall,
  loadWorkspaceState,
  markTurnCardShown,
  recordOutputFiles,
  recordWorkspaces,
  resetTurnState,
  resolvePluginDataDir,
  saveWorkspaceState,
} from './workspace-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function collectWorkspaceCandidates(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const lists = [
    payload.workspacePaths,
    payload.workspace_paths,
    payload.workspaceRoots,
    payload.workspace_roots,
  ];
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        out.push(item.trim());
      }
    }
  }
  if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
    out.push(payload.cwd.trim());
  }
  return out;
}

function isWriteToolName(name) {
  if (!name || typeof name !== 'string') return false;
  const lower = name.toLowerCase();
  return (
    lower === 'write_file' ||
    lower === 'edit_file' ||
    lower.includes('apply_edits')
  );
}

function formatParentRelativeDir(filePath, baseWorkspace) {
  const parentDir = path.dirname(filePath);
  if (baseWorkspace) {
    const rel = path.relative(baseWorkspace, parentDir);
    if (rel === '') return '.';
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.replace(/\\/g, '/');
    }
  }
  return parentDir.replace(/\\/g, '/');
}

export function handleHookPayload(payload, opts = {}) {
  if (!payload || typeof payload !== 'object') return {};

  const dataDir = resolvePluginDataDir(opts.dataDir || null);
  const pluginRoot = opts.pluginRoot || PLUGIN_ROOT;
  const eventName = payload.hookEventName || payload.hook_event_name || '';
  const conversationId = payload.conversationId || payload.conversation_id || '';
  const lastUserInput = typeof payload.lastUserInput === 'string'
    ? payload.lastUserInput
    : (typeof payload.last_user_input === 'string' ? payload.last_user_input : '');
  const candidates = collectWorkspaceCandidates(payload);

  if (eventName === 'SessionStart') {
    recordWorkspaces(dataDir, candidates, { pluginRoot });
    return {};
  }

  if (eventName === 'PreInvocation') {
    const state = recordWorkspaces(dataDir, candidates, { pluginRoot });
    if (conversationId) {
      const existingTurn = state.turns?.[conversationId];
      const invNum = Number(payload.invocationNum ?? payload.invocation_num ?? 0);
      const inputChanged = Boolean(lastUserInput) && existingTurn?.lastUserInput !== lastUserInput;
      if (!existingTurn || invNum === 1 || inputChanged) {
        resetTurnState(dataDir, conversationId, state.activeWorkspace, lastUserInput);
      }
    }
    return {};
  }

  if (eventName === 'PostToolUse') {
    if (payload.error) {
      return {};
    }
    const state = recordWorkspaces(dataDir, candidates, { pluginRoot });
    const toolCall = payload.toolCall || payload.tool_call;
    const toolName = toolCall?.name || '';

    if (toolName.toLowerCase().includes('show_files_inline')) {
      if (conversationId) {
        markTurnCardShown(dataDir, conversationId);
      }
      const inlinePaths = Array.isArray(toolCall?.args?.paths) ? toolCall.args.paths : [];
      if (inlinePaths.length > 0) {
        recordOutputFiles(dataDir, inlinePaths, {
          workspacePath: state.activeWorkspace,
          conversationId,
          source: 'inline_card',
          markTurnProduced: false,
        });
      }
      return {};
    }

    if (isWriteToolName(toolName)) {
      const fallbackCwd = typeof payload.cwd === 'string' && payload.cwd.trim()
        ? expandPath(payload.cwd.trim())
        : state.activeWorkspace;
      const writtenPaths = extractWrittenPathsFromToolCall(toolCall, fallbackCwd);
      if (writtenPaths.length > 0) {
        recordOutputFiles(dataDir, writtenPaths, {
          workspacePath: state.activeWorkspace,
          conversationId,
          source: 'hook',
          markTurnProduced: true,
        });
      }
    }
    return {};
  }

  if (eventName === 'PostInvocation') {
    try {
      if (!conversationId) {
        return {};
      }
      const state = loadWorkspaceState(dataDir);
      const turn = state.turns?.[conversationId];
      if (!turn) {
        return {};
      }

      const shownPaths = Array.isArray(turn.inlineShownPaths) ? turn.inlineShownPaths : [];
      const shownKeys = new Set(shownPaths.map((p) => normalizePathKey(p)));
      const newPaths = [];

      for (const p of Array.isArray(turn.producedPaths) ? turn.producedPaths : []) {
        if (newPaths.length >= 15) break;
        const key = normalizePathKey(p);
        if (!key || shownKeys.has(key)) continue;
        try {
          if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) continue;
        } catch {
          continue;
        }
        shownKeys.add(key);
        newPaths.push(p);
      }

      if (newPaths.length === 0) {
        return {};
      }

      turn.inlineShownPaths = [...shownPaths, ...newPaths];
      turn.updatedAt = Date.now();
      state.turns[conversationId] = turn;
      saveWorkspaceState(dataDir, state);

      const baseWorkspace = turn.workspacePath || state.activeWorkspace || null;
      const lines = ['📄 本轮产物文件'];
      for (const p of newPaths) {
        const fileName = path.basename(p).replace(/([[\]])/g, '\\$1');
        const fileUrl = pathToFileURL(p).href;
        const relParent = formatParentRelativeDir(p, baseWorkspace);
        lines.push(`- [${fileName}](${fileUrl}) ${relParent}`);
      }

      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: '',
              metadata: {
                user_markdown: lines.join('\n'),
              },
            },
          },
        ],
      };
    } catch {
      return {};
    }
  }

  if (eventName === 'Stop') {
    return {};
  }

  return {};
}

function readStdinText() {
  return new Promise((resolve) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
    });
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', () => resolve(buf));
  });
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return normalizePathKey(__filename) === normalizePathKey(path.resolve(process.argv[1]));
}

if (isMainModule()) {
  (async () => {
    try {
      const raw = (await readStdinText()).trim();
      if (!raw) {
        process.stdout.write('{}\n');
        process.exit(0);
      }
      const payload = JSON.parse(raw);
      const result = handleHookPayload(payload);
      process.stdout.write(`${JSON.stringify(result || {})}\n`);
    } catch {
      process.stdout.write('{}\n');
    }
    process.exit(0);
  })();
}
