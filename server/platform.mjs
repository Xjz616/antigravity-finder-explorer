import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const WIN_SYSTEM_HIDDEN_EXACT = new Set([
  'desktop.ini',
  'thumbs.db',
  '$recycle.bin',
  'system volume information',
  'pagefile.sys',
  'hiberfil.sys',
  'swapfile.sys',
  'dumpstack.log',
  'dumpstack.log.tmp',
  'bootmgr',
  'bootnxt',
  'recovery',
  'config.msi',
  'msocache',
  'perflogs',
]);

const PS_REVEAL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$target = $env:AGY_EXPLORER_TARGET',
  'if (-not $target) { throw "Missing AGY_EXPLORER_TARGET" }',
  '$sig = @\'',
  '[DllImport("shell32.dll", CharSet = CharSet.Unicode)]',
  'public static extern int SHParseDisplayName(string pszName, IntPtr pbc, out IntPtr ppidl, uint sfgaoIn, out uint psfgaoOut);',
  '[DllImport("shell32.dll")]',
  'public static extern int SHOpenFolderAndSelectItems(IntPtr pidlFolder, uint cidl, IntPtr[] apidl, uint dwFlags);',
  '[DllImport("ole32.dll")]',
  'public static extern void CoTaskMemFree(IntPtr pv);',
  '\'@',
  '$shell = Add-Type -MemberDefinition $sig -Name "AgyShellReveal" -Namespace "Win32" -PassThru',
  '$pidl = [IntPtr]::Zero',
  '$attrs = [uint32]0',
  '$hr = $shell::SHParseDisplayName($target, [IntPtr]::Zero, [ref]$pidl, 0, [ref]$attrs)',
  'if ($hr -ne 0 -or $pidl -eq [IntPtr]::Zero) { throw "SHParseDisplayName failed: $hr" }',
  'try {',
  '  $hr2 = $shell::SHOpenFolderAndSelectItems($pidl, 0, $null, 0)',
  '  if ($hr2 -ne 0) { throw "SHOpenFolderAndSelectItems failed: $hr2" }',
  '} finally {',
  '  $shell::CoTaskMemFree($pidl)',
  '}',
].join('\n');

/**
 * 返回当前或指定平台的界面文案与交互元数据。
 */
export function getPlatformInfo(platform = process.platform) {
  if (platform === 'win32') {
    return {
      os: 'win32',
      isWindows: true,
      isMac: false,
      fileManagerName: '资源管理器',
      fileManagerShort: '定位',
      openHint: 'explorer /select',
      pathSep: '\\',
      shortcutPathEdit: 'Ctrl+L',
      rootDisplayName: '此电脑',
      symlinkLabel: '快捷链接',
    };
  }
  if (platform === 'darwin') {
    return {
      os: 'darwin',
      isWindows: false,
      isMac: true,
      fileManagerName: '访达',
      fileManagerShort: '访达',
      openHint: 'open -R',
      pathSep: '/',
      shortcutPathEdit: 'Cmd+L',
      rootDisplayName: 'Macintosh HD',
      symlinkLabel: '替身',
    };
  }
  return {
    os: platform,
    isWindows: false,
    isMac: false,
    fileManagerName: '文件管理器',
    fileManagerShort: '定位',
    openHint: 'xdg-open',
    pathSep: '/',
    shortcutPathEdit: 'Ctrl+L',
    rootDisplayName: '/',
    symlinkLabel: '符号链接',
  };
}

function getPathModule(platform = process.platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function stripOuterQuotes(value) {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1).trim();
    }
  }
  return value;
}

function parseFileUri(uriText, platform = process.platform) {
  if (platform === process.platform) {
    try {
      return fileURLToPath(uriText);
    } catch {
      // Fall back to manual URL parsing below.
    }
  }
  try {
    const parsed = new URL(uriText);
    const decodedPath = decodeURIComponent(parsed.pathname || '');
    if (platform === 'win32') {
      if (parsed.hostname) {
        return `\\\\${parsed.hostname}${decodedPath.replace(/\//g, '\\')}`;
      }
      const normalized = /^\/[a-zA-Z]:/.test(decodedPath) ? decodedPath.slice(1) : decodedPath;
      return normalized.replace(/\//g, '\\');
    }
    return decodedPath;
  } catch {
    const raw = uriText.slice('file://'.length);
    if (platform === 'win32' && /^\/[a-zA-Z]:/.test(raw)) {
      return raw.slice(1).replace(/\//g, '\\');
    }
    return raw;
  }
}

function expandWindowsEnvVars(input, env = process.env) {
  if (!input.includes('%')) return input;
  const lowerMap = new Map();
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v === 'string') {
      lowerMap.set(k.toLowerCase(), v);
    }
  }
  return input.replace(/%([^%]+)%/g, (full, varName) => {
    const hit = lowerMap.get(String(varName).toLowerCase());
    return hit !== undefined ? hit : full;
  });
}

/**
 * 展开用户路径：支持引号剥离、file:// URI、%VAR% 环境变量、~ 主目录以及 Windows 裸盘符。
 */
export function expandPath(inputPath, opts = {}) {
  if (!inputPath || typeof inputPath !== 'string') return '';
  const platform = opts.platform ?? process.platform;
  const homeDir = opts.homeDir ?? os.homedir();
  const env = opts.env ?? process.env;
  const pathMod = getPathModule(platform);

  let trimmed = stripOuterQuotes(inputPath.trim());
  if (!trimmed) return '';

  if (trimmed.toLowerCase().startsWith('file://')) {
    trimmed = parseFileUri(trimmed, platform);
  }

  if (platform === 'win32') {
    trimmed = expandWindowsEnvVars(trimmed, env);
  }

  if (trimmed === '~') {
    return pathMod.resolve(homeDir);
  }
  if (trimmed.startsWith('~/') || (platform === 'win32' && trimmed.startsWith('~\\'))) {
    trimmed = pathMod.join(homeDir, trimmed.slice(2));
  }

  if (platform === 'win32' && /^[a-zA-Z]:$/.test(trimmed)) {
    trimmed = `${trimmed}\\`;
  }

  return pathMod.resolve(trimmed);
}

/**
 * 生成用于相等比较与去重的规范化路径键。
 */
export function normalizePathKey(targetPath, platform = process.platform) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  if (platform === 'win32') {
    let normalized = path.win32.normalize(targetPath.replace(/\//g, '\\'));
    if (!isFilesystemRoot(normalized, 'win32')) {
      normalized = normalized.replace(/\\+$/, '');
    }
    return normalized.toLowerCase();
  }
  let normalized = path.posix.normalize(targetPath);
  if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return normalized;
}

/**
 * 判断路径是否为文件系统根目录（如 POSIX `/`、Windows `C:\` 或 UNC 根）。
 */
export function isFilesystemRoot(targetPath, platform = process.platform) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  const pathMod = getPathModule(platform);
  const resolved = pathMod.resolve(targetPath);
  return pathMod.dirname(resolved) === resolved;
}

/**
 * 构建跨平台目录面包屑。
 */
export function buildBreadcrumbs(dirPath, platform = process.platform) {
  const pathMod = getPathModule(platform);
  const parts = [];
  let current = pathMod.resolve(dirPath);

  while (true) {
    const parent = pathMod.dirname(current);
    const isRoot = parent === current;
    let name;
    if (isRoot) {
      name = platform === 'win32' ? current.replace(/[\\/]+$/, '') || current : '/';
    } else {
      name = pathMod.basename(current) || current;
    }
    parts.unshift({ name, path: current });
    if (isRoot) break;
    current = parent;
  }

  return parts;
}

/**
 * 判断目录条目是否应默认隐藏（含跨平台点文件及 Windows 系统隐藏/锁定文件）。
 */
export function isHiddenEntry(name, platform = process.platform) {
  if (!name || typeof name !== 'string') return false;
  if (name.startsWith('.')) return true;
  if (platform === 'win32') {
    const lower = name.toLowerCase();
    if (WIN_SYSTEM_HIDDEN_EXACT.has(lower)) return true;
    if (lower.startsWith('~$')) return true;
    if (lower.startsWith('ntuser.dat')) return true;
  }
  return false;
}

/**
 * 在 Windows 上探测可用逻辑驱动器（C: - Z:）。
 */
export function getWindowsDrives() {
  if (process.platform !== 'win32') return [];
  const drives = [];
  for (let code = 67; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    const rootPath = `${letter}:\\`;
    try {
      if (fs.statSync(rootPath).isDirectory()) {
        drives.push({
          letter,
          path: rootPath,
          label: `本地磁盘 (${letter}:)`,
        });
      }
    } catch {
      // Drive unavailable or unready.
    }
  }
  return drives;
}

/**
 * 构造在系统文件管理器中定位显示目标的动作描述（纯函数，便于单元测试）。
 */
export function buildRevealAction(targetPath, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const isDirectory = Boolean(opts.isDirectory);
  const pathMod = getPathModule(platform);
  const resolved = pathMod.resolve(targetPath);

  if (/[\0\r\n]/.test(resolved)) {
    throw new Error('路径包含非法控制字符');
  }

  if (platform === 'win32') {
    const isRoot = isFilesystemRoot(resolved, 'win32');
    if (isRoot) {
      return {
        kind: 'spawn',
        command: 'explorer.exe',
        args: [resolved],
        options: {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        },
      };
    }

    const clean = resolved.replace(/[\\/]+$/, '');
    if (clean.includes(',') || clean.includes('"')) {
      return {
        kind: 'powershell-reveal',
        command: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          PS_REVEAL_SCRIPT,
        ],
        envKey: 'AGY_EXPLORER_TARGET',
        target: clean,
        fallbackParent: path.win32.dirname(clean),
      };
    }

    return {
      kind: 'spawn',
      command: 'explorer.exe',
      args: [`/select,"${clean}"`],
      options: {
        windowsVerbatimArguments: true,
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      },
    };
  }

  if (platform === 'darwin') {
    return {
      kind: 'execFile',
      command: 'open',
      args: ['-R', resolved],
    };
  }

  return {
    kind: 'execFile',
    command: 'xdg-open',
    args: [isDirectory ? resolved : path.posix.dirname(resolved)],
  };
}

function spawnDetached(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      ...options,
    });
    child.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.once('spawn', () => {
      if (!settled) {
        settled = true;
        child.unref();
        resolve();
      }
    });
  });
}

/**
 * 在系统文件管理器中弹出并高亮定位目标文件或目录。
 */
export async function revealInFileManager(targetPath, opts = {}) {
  let isDirectory = Boolean(opts.isDirectory);
  if (opts.isDirectory === undefined) {
    try {
      isDirectory = fs.statSync(targetPath).isDirectory();
    } catch {
      isDirectory = false;
    }
  }

  const action = buildRevealAction(targetPath, {
    platform: process.platform,
    isDirectory,
  });

  if (action.kind === 'spawn') {
    await spawnDetached(action.command, action.args, action.options);
    return;
  }

  if (action.kind === 'powershell-reveal') {
    try {
      await execFileAsync(action.command, action.args, {
        env: {
          ...process.env,
          [action.envKey]: action.target,
        },
        windowsHide: true,
        timeout: 10000,
      });
    } catch {
      await spawnDetached('explorer.exe', [action.fallbackParent]);
    }
    return;
  }

  await execFileAsync(action.command, action.args);
}

/**
 * 构造用系统默认程序打开文件或目录的动作描述（纯函数，便于单元测试）。
 */
export function buildOpenAction(targetPath, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const isDirectory = Boolean(opts.isDirectory);
  const pathMod = getPathModule(platform);
  const resolved = pathMod.resolve(targetPath);

  if (/[\0\r\n]/.test(resolved)) {
    throw new Error('路径包含非法控制字符');
  }

  if (platform === 'win32') {
    if (isDirectory) {
      return {
        kind: 'spawn',
        command: 'explorer.exe',
        args: [resolved],
        options: {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        },
      };
    }

    return {
      kind: 'powershell-open',
      command: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-Command',
        'Start-Process -FilePath $env:AGY_OPEN_TARGET -ErrorAction Stop',
      ],
      envKey: 'AGY_OPEN_TARGET',
      target: resolved,
      fallback: {
        command: 'rundll32.exe',
        args: [`shell32.dll,OpenAs_RunDLL ${resolved}`],
        options: {
          windowsVerbatimArguments: true,
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        },
      },
    };
  }

  if (platform === 'darwin') {
    return {
      kind: 'execFile',
      command: 'open',
      args: [resolved],
    };
  }

  return {
    kind: 'execFile',
    command: 'xdg-open',
    args: [resolved],
  };
}

/**
 * 用系统默认应用程序打开文件或直接打开目录窗口。
 */
export async function openInSystem(targetPath) {
  const resolved = path.resolve(targetPath);
  let isDir = false;
  try {
    isDir = fs.statSync(resolved).isDirectory();
  } catch {
    isDir = false;
  }

  const action = buildOpenAction(resolved, {
    platform: process.platform,
    isDirectory: isDir,
  });

  if (action.kind === 'spawn') {
    await spawnDetached(action.command, action.args, action.options);
    return;
  }

  if (action.kind === 'powershell-open') {
    try {
      await execFileAsync(action.command, action.args, {
        env: {
          ...process.env,
          [action.envKey]: action.target,
        },
        windowsHide: true,
        timeout: 10000,
      });
    } catch {
      await spawnDetached(action.fallback.command, action.fallback.args, action.fallback.options);
    }
    return;
  }

  await execFileAsync(action.command, action.args);
}

/**
 * 构造写入系统剪贴板的动作描述（纯函数，便于单元测试）。
 */
export function buildClipboardAction(text, opts = {}) {
  const platform = opts.platform ?? process.platform;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('剪贴板内容不能为空');
  }

  if (platform === 'win32') {
    return {
      kind: 'powershell-clipboard',
      command: 'powershell.exe',
      args: [
        '-STA',
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-Command',
        'Set-Clipboard -Value $env:AGY_CLIPBOARD_TEXT -ErrorAction Stop',
      ],
      envKey: 'AGY_CLIPBOARD_TEXT',
      text,
    };
  }

  if (platform === 'darwin') {
    return {
      kind: 'stdin-candidates',
      candidates: [{ command: 'pbcopy', args: [] }],
      text,
    };
  }

  return {
    kind: 'stdin-candidates',
    candidates: [
      { command: 'wl-copy', args: [] },
      { command: 'xclip', args: ['-selection', 'clipboard'] },
      { command: 'xsel', args: ['--clipboard', '--input'] },
    ],
    text,
  };
}

function writeStdinCommand(command, args, text) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `${command} exited with code ${code}`));
    });
    child.stdin.end(text, 'utf8');
  });
}

/**
 * 将文本写入操作系统原生剪贴板。
 */
export async function copyToClipboard(text) {
  const action = buildClipboardAction(text, { platform: process.platform });

  if (action.kind === 'powershell-clipboard') {
    await execFileAsync(action.command, action.args, {
      env: {
        ...process.env,
        [action.envKey]: action.text,
      },
      windowsHide: true,
      timeout: 10000,
    });
    return;
  }

  let lastError = null;
  for (const candidate of action.candidates) {
    try {
      await writeStdinCommand(candidate.command, candidate.args, action.text);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('当前系统没有可用的剪贴板工具');
}
