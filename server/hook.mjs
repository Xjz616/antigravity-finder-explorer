#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

  if (eventName === 'Stop') {
    const reason = payload.terminationReason || payload.termination_reason || '';
    const continuationActive = Boolean(payload.continuationActive ?? payload.continuation_active);
    if (reason !== 'NO_TOOL_CALL' || continuationActive || !conversationId) {
      return {};
    }

    const state = loadWorkspaceState(dataDir);
    const turn = state.turns?.[conversationId];
    if (!turn || turn.cardShown || turn.remindedOnce) {
      return {};
    }

    const existingPaths = (turn.producedPaths || []).filter((p) => {
      try {
        return fs.existsSync(p) && !fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    });

    if (existingPaths.length === 0) {
      return {};
    }

    turn.remindedOnce = true;
    turn.updatedAt = Date.now();
    state.turns[conversationId] = turn;
    saveWorkspaceState(dataDir, state);

    const fileList = existingPaths.slice(0, 15).map((p) => `- ${p}`).join('\n');
    return {
      decision: 'continue',
      reason: `本轮生成或修改了以下工作区产物文件，尚未调用 show_files_inline 以卡片形式展示，请立即调用 show_files_inline（传入 paths 绝对路径数组与简短 title）展示后再结束回复：\n${fileList}`,
    };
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
