# 文件浏览器（finder-explorer 1.2.0）

在 Antigravity 消息卡片或侧边栏中双击文件，即可在 Windows 10/11 资源管理器或 macOS 访达中选中它。“打开”会使用系统默认程序打开文件。只想查看可执行文件的位置时，请使用“定位”。

## 安装

需要支持 MCP Apps 的 Antigravity，以及宿主 PATH 可用的 Node.js（建议 18 或更高版本）。以下命令使用 Git。也可直接将本地插件复制到对应目录，确保 `plugin.json` 位于 `finder-explorer` 目录下。无需安装 npm 依赖或构建前端。

### Windows PowerShell

```powershell
node --version
$plugins = Join-Path $HOME '.gemini\config\plugins'
New-Item -ItemType Directory -Force -Path $plugins | Out-Null
git clone https://github.com/jinxingtaire/finder-explorer.git (Join-Path $plugins 'finder-explorer')
```

Windows 使用系统自带的资源管理器和 Windows PowerShell。无需 Bash 或 WSL。

### macOS

```sh
node --version
mkdir -p ~/.gemini/config/plugins
git clone https://github.com/jinxingtaire/finder-explorer.git ~/.gemini/config/plugins/finder-explorer
```

在 Antigravity 插件管理页确认“文件浏览器”已启用。若未出现，请重启宿主并确认它能找到 `node`。[插件规则](rules/AGENTS.md) 指引 Agent 在交付文件后展示卡片。如需项目级规则，可将[规则模板](examples/.agents/rules/finder-inline-card.md) 复制到项目的 `.agents/rules/`。

## 使用

- 发送“用卡片展示刚生成的文件”，或在侧边栏选择“文件浏览器”。卡片顶部的“打开所在目录”会打开列表首项的父目录。
- 在“目录浏览”中按 Windows 的 `Ctrl+L` 或 macOS 的 `Cmd+L` 输入路径。支持带引号的路径、`~` 和 `file://` 地址。Windows 还可输入 `C:`、`"C:\工作 文件"` 或 `file://server/share/目录`。
- 快捷目录包括可用工作区、scratch、收藏和常用文件夹。Windows 还列出可访问的 C 到 Z 盘。桌面和文档目录缺失时会查找主目录下的 OneDrive。
- “最近产出”默认扫描 Windows 的 `%USERPROFILE%\.gemini\antigravity\brain` 或 macOS 的 `~/.gemini/antigravity/brain`。设置 `ANTIGRAVITY_APP_DATA_DIR` 可指定 brain 和 scratch 的父目录。
- 设置中可显示隐藏项、修改双击文件夹的行为。偏好、收藏与上次浏览路径保存在 `${PLUGIN_DATA}/state.json`。

## 工作原理

`mcp_config.json` 直接以 Node.js 启动 `server/index.mjs`，通过标准输入输出传输 JSON-RPC。服务名为 `finder-explorer_finder`。保留的 `bin/finder-server` 供旧配置使用。

| 工具 | 作用 |
| --- | --- |
| `show_files_inline` | 消息卡片，使用 `ui://finder-explorer/inline.html` |
| `open_finder_browser` | 侧边栏和全局视图，使用 `ui://finder-explorer/app.html` |
| `list_directory`、`get_recent_artifacts` | 列出目录、搜索最近产出 |
| `update_browser_prefs` | 保存偏好 |
| `reveal_in_finder`、`open_in_system` | 定位目标、用默认程序打开 |

两个界面均为自包含 HTML。宿主通过 `resources/read` 加载页面，在隔离 iframe 内通过 `postMessage` 交换工具结果和操作请求。页面使用宿主主题变量，根据服务端返回的平台信息选择提示文字和路径规则。

`server/system.mjs` 负责调用系统程序。

- Windows 使用 `explorer.exe /select,` 定位，盘符根目录直接打开。资源管理器可能把请求转交给已有进程，因此只检查启动结果。路径含逗号时由 PowerShell 调用 Shell32 的 `SHParseDisplayName` 和 `SHOpenFolderAndSelectItems`。默认打开文件使用 `Start-Process`。两种 PowerShell 调用都通过环境变量传递路径，避免将文件名拼入脚本。
- macOS 使用 `open -R` 定位，使用 `open` 打开。
- Linux 使用 `xdg-open`，定位文件时打开父目录。

## 本地验证

在仓库根目录运行以下命令。验证脚本使用临时目录，检查 MCP 往返、两份页面的脚本和系统命令参数，不启动图形程序。

```sh
node --check server/index.mjs
node --check server/system.mjs
node tests/verify-windows.mjs
```

[MIT 许可证](LICENSE)
