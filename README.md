# Antigravity 文件资源管理器 (`antigravity-finder-explorer`)

一个零外部依赖的 **Windows Antigravity MCP App 插件**（同时兼容 macOS 与 Linux），让你可以在 Antigravity 的**聊天消息流**和**侧边栏**中直接双击文件，弹出 **Windows 文件资源管理器（`explorer.exe /select`）** 并高亮定位到具体文件。

> 本项目移植并适配自 [jinxingtaire/finder-explorer](https://github.com/jinxingtaire/finder-explorer)（原版仅支持 macOS `bash` + `open -R`）。

---

## 一、它解决了什么问题？

在 Windows 上使用 Antigravity 时，常见 4 个文件定位痛点：

1. **聊天消息里的文件胶囊双击没用**：Antigravity 对话气泡里的 `file://` 胶囊由客户端原生渲染，双击只会触发选中复制或应用内预览，无法直接弹出 Windows 资源管理器并选中文件。
2. **产出目录（`.gemini`）隐藏深**：Antigravity 的 Artifact / 对话产物默认存放在 `C:\Users\<用户名>\.gemini\antigravity\brain\<会话ID>\` 下，手动翻找路径非常麻烦。
3. **中文路径、空格、逗号与默认打开方式问题**：直接在命令里拼接 `explorer /select` 极易因空格引号错位、逗号截断或 `explorer.exe` 非零退出码导致定位失败。
4. **缺少一站式“看产出 + 定位文件”入口**：需要在终端和资源管理器之间反复复制路径。

---

## 二、Windows 与工作区适配亮点

- **零 `bash` / 零第三方依赖**：`mcp_config.json` 直接通过 `node "${PLUGIN_ROOT}/server/index.mjs"` 启动，无需 Git Bash、WSL 或 `npm install`。
- **自动识别各工作区真实产物（v1.3.0）**：
  - 通过 `hooks.json` + `server/hook.mjs` 监听 `SessionStart`、`PreInvocation`、`PostToolUse`，自动捕获每个会话的真实工作区路径与写文件产物，按所属工作区持久化归档到 `${PLUGIN_DATA}/workspace-state.json`；
  - 侧边栏默认打开**当前活跃工作区**，第二标签页 **「工作区产出」** 支持一键切换「当前工作区」「全部工作区」「指定工作区」或「对话 Artifact (brain)」。
- **钩子自动展示产物清单、零模型额度消耗（v1.3.2）**：
  - 改文件后由 `PostInvocation` 钩子通过 `metadata.user_markdown`（`systemMessage: ""`）直接在界面内嵌本轮产物文件清单（`file:///` 编码链接 + 上级相对目录），不触发额外模型回合、不消耗额度；
  - 原 `show_files_inline` 交互卡片完整保留，仅在用户明确要求「用卡片展示 / 在消息里列出文件」时按需调用。
- **稳健的 Windows 资源管理器高亮定位（`server/platform.mjs`）**：
  - 普通路径使用 `spawn('explorer.exe', ['/select,"<path>"'], { windowsVerbatimArguments: true, detached: true })`，彻底解决路径含空格时引号被转义错位及 `explorer.exe` 返回 exit code `1` 误报失败的问题；
  - 路径包含逗号 `,` 时，自动切换为隐藏窗口的 PowerShell 调用 Win32 `SHParseDisplayName` + `SHOpenFolderAndSelectItems` 原生高亮选中（通过环境变量传参，免疫编码与特殊字符）；
  - 磁盘根目录（如 `C:\`、`E:\`）直接打开对应驱动器窗口。
- **Windows 系统级路径与驱动器支持**：
  - 自动探测可用逻辑驱动器（`C:` ~ `Z:`）并加入侧边栏快捷栏；
  - 路径输入支持 `file:///C:/...`、`%USERPROFILE%\Desktop`、`~/Desktop`、裸盘符 `E:` 以及资源管理器「复制文件地址」自带的外层双引号；
  - 桌面/文档快捷入口自动兼容标准目录与 `OneDrive` 托管目录；
  - 默认隐藏 Windows 系统/锁定文件（`desktop.ini`、`Thumbs.db`、`$RECYCLE.BIN`、`~$*` 等），可在偏好设置中一键切换显示。

---

## 三、工作原理

```mermaid
flowchart LR
  Agent["Agent / 规则触发<br/>调用 show_files_inline"] -->|"stdio JSON-RPC"| Server["MCP Server<br/>(server/index.mjs)"]
  Server -->|"1. 返回 structuredContent"| Host["Antigravity 宿主"]
  Server -->|"2. resources/read<br/>ui://finder-explorer/inline.html"| Host
  Host -->|"渲染隔离 iframe"| Card["消息内嵌卡片<br/>(dist/inline.html)"]
  Card -->|"用户双击文件<br/>postMessage tools/call"| Host
  Host -->|"转发 reveal_in_finder"| Server
  Server -->|"explorer.exe /select 或 Win32 Shell API"| Explorer["Windows 资源管理器高亮选中"]
```

---

## 四、目录结构

```text
antigravity-finder-explorer/
├── plugin.json                         # 插件清单（名称、描述、图标、推荐提示词）
├── mcp_config.json                     # MCP 服务注册配置（直接调用 node，show_files_inline 设为 eager）
├── hooks.json                          # 生命周期钩子配置（自动追踪工作区并通过 PostInvocation 零额度展示产物清单）
├── package.json                        # 零依赖工程脚本（test / install:local）
├── server/
│   ├── index.mjs                       # 零依赖 Node.js MCP Server（tools + resources）
│   ├── platform.mjs                    # 跨平台路径、驱动器、隐藏文件与系统唤起适配层
│   ├── workspace-store.mjs             # 跨会话工作区与产物归档持久化模块
│   └── hook.mjs                        # SessionStart / PreInvocation / PostToolUse / PostInvocation / Stop 钩子脚本
├── dist/
│   ├── inline.html                     # 消息流内嵌文件卡片（单文件自包含）
│   └── app.html                        # 侧边栏/全局文件资源管理器（单文件自包含）
├── rules/AGENTS.md                     # 插件内置全局规则：按需调用卡片，默认由钩子自动展示清单
├── scripts/install-local.mjs           # 本地安装脚本（复制到 ~/.gemini/config/plugins/finder-explorer）
├── test/server.test.mjs                # 单元测试与端到端 stdio MCP 协议测试
├── assets/logo.svg                     # 插件图标
└── examples/.agents/rules/
    └── finder-inline-card.md           # 可复用的工作区 .agents 规则模板
```

---

## 五、安装与使用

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

安装完成后，Antigravity 会自动发现并加载 `finder-explorer`（显示为 **文件资源管理器**，也可在插件管理页启用/停用，或将 `examples/.agents/rules/finder-inline-card.md` 复制到工作区的 `.agents/rules/`）。

### 使用方式
- **自动产物清单与按需卡片**：修改或生成文件后，`PostInvocation` 钩子会自动在界面展示本轮产物文件清单（零模型消耗）；当你需要可双击定位的交互式文件卡片时，直接说“用卡片展示当前目录文件 / 列出这些文件”即可触发 `show_files_inline`。
- **侧边栏文件资源管理器**：在右侧辅助栏点击 `+` → **文件资源管理器**（或左侧边栏 **文件资源管理器**），可切换 **目录浏览** 与 **工作区产出**（支持当前工作区、全部工作区与对话 Artifact），支持盘符直达、路径编辑（`Ctrl + L`）、收藏目录与关键字过滤。

---

## 六、测试

```powershell
npm test
```

---

## 七、致谢与 License

- 上游原版项目：[jinxingtaire/finder-explorer](https://github.com/jinxingtaire/finder-explorer)
- 开源协议：[MIT](LICENSE)
