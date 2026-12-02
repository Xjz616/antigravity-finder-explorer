---
trigger: always_on
description: 改文件后由 finder-explorer 钩子自动展示产物清单；仅在用户明确要求时调用 show_files_inline 卡片，定位文件时调用 reveal_in_finder。
---

# 文件卡片（finder-explorer）
- 改文件后，插件钩子会自动在界面上显示产物文件清单，无需也不要主动调用 show_files_inline。
- 只有用户明确要求「用卡片展示 / 在消息里列出文件」时才调用 show_files_inline（paths 填绝对路径数组，title 写简短标题）。
- 用户要求在资源管理器中定位文件时，调用 reveal_in_finder。
