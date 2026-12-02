import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'finder-explorer');

const RUNTIME_FILES = ['plugin.json', 'mcp_config.json', 'hooks.json', 'README.md', 'LICENSE'];
const RUNTIME_DIRS = ['assets', 'server', 'dist'];
const OBSOLETE_PATHS = [
  path.join('dist', 'inline.html'),
  path.join('rules', 'AGENTS.md'),
  'examples',
];

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function removeIfExists(targetPath) {
  if (!fs.existsSync(targetPath)) return;
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function installLocal() {
  const serverEntry = path.join(rootDir, 'server', 'index.mjs');
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`缺少 ${serverEntry}`);
  }

  fs.mkdirSync(targetDir, { recursive: true });

  for (const file of RUNTIME_FILES) {
    const src = path.join(rootDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(targetDir, file));
    }
  }

  for (const dir of RUNTIME_DIRS) {
    const src = path.join(rootDir, dir);
    if (fs.existsSync(src)) {
      copyDirRecursive(src, path.join(targetDir, dir));
    }
  }

  for (const rel of OBSOLETE_PATHS) {
    removeIfExists(path.join(targetDir, rel));
  }

  console.log(`[install:local] 已将 finder-explorer 插件安装到: ${targetDir}`);
  console.log('[install:local] Antigravity 会自动发现该目录；可在「插件 / Customizations」页面查看或重启 MCP 服务生效。');
}

installLocal();
