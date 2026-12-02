# Antigravity 文件资源管理器 (`antigravity-finder-explorer`)

一个零外部依赖的 **Windows Antigravity MCP App 侧边栏插件**（同时兼容 macOS 与 Linux），在右侧辅助栏或左侧边栏常驻提供 **「目录浏览」** 与 **「工作区产出」** 面板：改文件后由钩子零额度自动同步到「工作区产出」，切回或移入侧边栏自动刷新，**双击任意文件即可弹出 Windows 文件资源管理器（`explorer.exe /select`）并高亮定位**。

> 本项目移植并适配自 [jinxingtaire/finder-explorer](https://github.com/jinxingtaire/finder-explorer)（原版仅支持 macOS `bash` + `open -R`）。

---

## 一、设计理念与亮点（v1.4.0）

- **零消息流打扰、零模型额度消耗**：
  - 不再在聊天消息流中弹卡片或注入文本清单，也不挂载 `AGENTS.md` 自动出卡规则或 `Stop` 续回合钩子；
  - 仅通过轻量 `SessionStart` / `PreInvocation` / `PostToolUse` 钩子在后台同步当前活跃工作区与本轮新改文件到 `${PLUGIN_DATA}/workspace-state.json`（所有钩子始终返回 `{}`）。
- **侧边栏自动刷新 + 一键定位/打开/复制路径**：
  - 切回侧边栏（`focus` / `visibilitychange` / `pageshow`）或鼠标移入面板时自动静默刷新，无需手动点刷新即可看到最新产物；
  - 「工作区产出」支持一键切换 **当前工作区 / 全部工作区 / 指定工作区 / 对话 Artifact (brain)**，本轮新产出自动标 `新产出` 徽章；
  - 双击文件弹出系统资源管理器高亮定位；行内按钮支持系统默认程序「打开」与原生系统剪贴板「复制路径」（绕过 iframe 沙箱剪贴板限制）。
- **零 `bash` / 零第三方依赖**：
  - `mcp_config.json` 直接调用 `node "${PLUGIN_ROOT}/server/index.mjs"`，无需 Git Bash、WSL 或 `npm install`。
- **稳健的 Windows 原生适配（`server/platform.mjs`）**：
  - 普通路径使用 `spawn('explorer.exe', ['/select,"<path>"'], { windowsVerbatimArguments: true, detached: true })`，彻底规避空格引号错位与 `explorer.exe` 非零退出码；
  - 含逗号 `,` 的路径自动切换为隐藏 PowerShell 调用 Win32 `SHParseDisplayName` + `SHOpenFolderAndSelectItems`（环境变量传参，免疫中文与特殊字符）；
  - 默认程序打开使用 `Start-Process -FilePath $env:AGY_OPEN_TARGET -ErrorAction Stop`，无关联程序时兜底无引号 `rundll32.exe shell32.dll,OpenAs_RunDLL` 弹出「打开方式」；
  - 原生剪贴板使用 `powershell.exe -STA` + `Set-Clipboard -Value $env:AGY_CLIPBOARD_TEXT`；
  - 自动探测可用逻辑驱动器（`C:` ~ `Z:`），兼容 `OneDrive` 桌面/文档，默认过滤 `desktop.ini`、`Thumbs.db`、`$RECYCLE.BIN`、`~$*` 等系统/锁定文件。

---

## 二、工作原理

```mermaid
flowchart LR
  Hook["后台钩子<br/>(SessionStart / PreInvocation / PostToolUse)"] -->|"零额度记录工作区与产物"| Store["workspace-state.json"]
  Store -->|"热加载"| Server["MCP Server<br/>(server/index.mjs)"]
  Panel["侧边栏文件资源管理器<br/>(dist/app.html)"] -->|"切回/移入自动刷新<br/>双击定位 / 打开 / 复制路径"| Server
  Server -->|"explorer.exe /select 或 Win32 Shell API"| Explorer["Windows 资源管理器高亮选中"]
```

---

## 三、目录结构

```text
antigravity-finder-explorer/
├── plugin.json                         # 插件清单（名称、描述、图标、推荐提示词）
├── mcp_config.json                     # MCP 服务注册配置（直接调用 node，引用 ${PLUGIN_ROOT} 与 ${PLUGIN_DATA}）
├── hooks.json                          # 生命周期钩子配置（仅后台同步工作区与产物，始终返回 {}）
├── package.json                        # 零依赖工程脚本（test / install:local）
├── server/
│   ├── index.mjs                       # 零依赖 Node.js MCP Server（侧边栏工具与资源）
│   ├── platform.mjs                    # 跨平台路径、驱动器、隐藏文件、打开与原生剪贴板适配层
│   ├── workspace-store.mjs             # 跨会话工作区与产物归档持久化模块
│   └── hook.mjs                        # SessionStart / PreInvocation / PostToolUse 后台同步脚本
├── dist/
│   └── app.html                        # 侧边栏/全局文件资源管理器（单文件自包含，支持切回自动刷新）
├── scripts/install-local.mjs           # 本地安装脚本（复制到 ~/.gemini/config/plugins/finder-explorer）
├── test/server.test.mjs                # 单元测试与端到端 stdio MCP 协议测试
└── assets/logo.svg                     # 插件图标
```

---

## 四、安装与使用

### 前置要求
- Windows 10 / 11（同时兼容 macOS / Linux）
- Node.js（建议 v18+）

### 方式一：Windows PowerShell 一键克隆安装

```powershell
git clone https://github.com/Xjz616/antigravity-finder-explorer.git "$env:USERPROFILE\.gemini\config\plugins\finder-explorer"
```

### 方式二：在源码仓库中运行安装脚本

```powershell
git clone https://github.com/Xjz616/antigravity-finder-explorer.git
cd antigravity-finder-explorer
npm run install:local
```

### 使用方式
- 在右侧辅助栏点击 `+` → **文件资源管理器**（或左侧边栏 **文件资源管理器**），即可常驻打开面板；
- 切换 **目录浏览** 与 **工作区产出**（支持当前工作区 / 全部工作区 / 指定工作区 / 对话 Artifact），支持盘符直达、路径编辑（`Ctrl + L`）、收藏目录、关键字过滤与切回自动刷新；
- **双击任意文件**立即在 Windows 文件资源管理器中高亮定位，或点击行内 **打开 / 路径** 按钮。

---

## 五、测试

```powershell
npm test
```

---

## 六、致谢与 License

- 上游原版项目：[jinxingtaire/finder-explorer](https://github.com/jinxingtaire/finder-explorer)
- 开源协议：[MIT](LICENSE)
