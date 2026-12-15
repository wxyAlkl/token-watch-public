# Token Watch

在一台电脑上查看 **Codex 还剩多少额度、WorkBuddy 用了多少 Token、DeepSeek 还剩多少钱**。也可以切换到中转站，查看各站余额、连接状态和调用记录。

**Web 工作台**集中展示所有账号、历史趋势和导出工具。**Windows 悬浮球和灵动岛**在官方模式下只显示你选中的一个账号，默认显示 Codex。

[让 AI 帮你部署](#让-ai-帮你部署) · [手动安装](#快速开始) · [接入账号](#连接账号和中转站) · [切换悬浮显示](#悬浮球与灵动岛) · [备份数据](#数据备份与隐私)

![官方渠道页展示 Codex 额度与重置时间、WorkBuddy 会话用量和 DeepSeek 余额](docs/images/official-accounts.png)

*截图使用模拟账号和用量。公开版初始站点列表为空。*

## 让 AI 帮你部署

把下面整段发给能在你电脑上操作终端的 AI 工具，例如 Codex。默认只装 Web 工作台。如果还想要悬浮球，把第一行的「仅 Web」改成「Web 和悬浮球」。**无需把 API Key、登录令牌或数据库发给 AI。**

```text
请在我的 Windows 电脑上部署 Token Watch。安装方式为「仅 Web」。
项目地址 https://github.com/wxyAlkl/token-watch-public.git

1. 如果当前目录已经是这个项目，先检查本地改动并复用目录。否则克隆到新的空目录。
   没有 Git 时可下载公开仓库 main 分支的 ZIP 并解压。先读 README 和 package.json。
   不要覆盖已有文件、切换我正在使用的 Node 版本或清空数据。
2. 用 PowerShell 检查 node -v、npm -v，要求 Node.js 22.13 或更高。
   执行 node -e "const {DatabaseSync}=require('node:sqlite'); if(typeof DatabaseSync.prototype.function!=='function') process.exit(1)"
   缺少依赖或检查失败时，告诉我需要安装什么、如何复查。
3. 先检查本机 4318 端口或已配置的 TOKEN_WATCH_WEB_PORT。
   如果已有正常运行的 Token Watch，先复用并验证，不要重装运行中的程序。
   其他程序占用端口时，换一个空闲端口，在本次会话设置 TOKEN_WATCH_WEB_PORT，不要杀掉其他进程。
4. 在含 package-lock.json 的目录安装。仅 Web 运行 npm ci --omit=dev。
   Web 和悬浮球优先使用 Node.js 24.x。用 npm --versions 确认 npm 使用的 Node 版本，再运行 npm ci。
   用 node -e "require('node:fs').accessSync(require('electron'))" 确认 Electron 确实已安装，失败时先按 README 排查。
   保留原 TOKEN_WATCH_WEB_DATA_DIR。全新安装时将它设为 Join-Path $env:USERPROFILE 'token-watch-data'。
   若发现多个旧数据目录且无法确定使用哪一个，请先问我。不要读取或打印数据库内容。
5. 运行 node launcher.js --web，让服务保持运行，只监听本机回环地址。
   选择悬浮球时，待 Web 验证通过后，用相同的端口和数据目录在另一终端运行 npm run floating。
6. 按实际端口验证 http://127.0.0.1:4318/ 返回 200 且页面包含 Token Watch，
   再检查 /api/health 的 ok 为 true、runtime 为 web。只报告检查结果，不粘贴完整响应。
   告诉我访问地址、如何停止和下次启动、如何在界面自行接入账号。遇到错误请给出脱敏后的原因。
   不要上传本机信息、改防火墙、开放公网、代填密钥或启用开机启动。
```

<details>
<summary>已经装过了？复制这段让 AI 帮你更新</summary>

```text
请把我本机的 Token Watch 更新到 https://github.com/wxyAlkl/token-watch-public 的 main 分支。
先确认当前版本、安装方式、实际端口、数据目录和本地改动。不要打印账号、配置内容或完整日志。
确认没有其他程序使用同一份数据后，正常退出 Token Watch，在本机备份整个数据目录并记录旧版本。
如果是干净的公开仓库副本，只做快进更新。若有本地修改、分叉、不同远端或使用 ZIP 安装，
请在新目录部署公开版，保留旧目录，不要强制重置。按 README 安装与原来相同的 Web 或悬浮版本。
沿用原数据目录和端口，验证首页及 /api/health，告诉我如何在界面检查历史记录和如何回退。
如果备份或验证失败，先保留旧版本和数据，不要覆盖数据库或把任何文件传到外部。
```

</details>

## 快速开始

以下命令适用于 Windows PowerShell。准备好 **Node.js 22.13 或更高版本** 和 npm，确保支持 `node:sqlite` 的 `DatabaseSync.function()`。仅在查看 Codex 官方账号时需要本机 Codex 客户端。

如果 PowerShell 提示无法运行 `npm.ps1`，可在命令中将 `npm` 换成 `npm.cmd`。

选择 **Code → Download ZIP** 并解压，或用 `git clone https://github.com/wxyAlkl/token-watch-public.git` 下载。进入包含 `package.json` 的目录，在 PowerShell 中运行以下命令即可打开 Web 工作台。

```powershell
npm ci --omit=dev
.\Start-Token-Watch-Web.cmd
```

浏览器会打开 [本机工作台](http://127.0.0.1:4318/)。首次启动会自动创建数据库。进入「官方渠道」连接账号，或进「中转站」添加站点。保持启动窗口运行，按 `Ctrl+C` 可停止服务。下次双击 `Start-Token-Watch-Web.cmd` 即可启动。

**需要悬浮球或灵动岛**时，推荐用 **Node.js 24.x** 安装完整依赖。先退出正在使用此目录的程序。第一次下载 Electron 可能需要一些时间。第二条命令没有报错就可以启动。

```powershell
npm ci
node -e "require('node:fs').accessSync(require('electron'))"
npm run floating
```

以后双击 `Start-Token-Watch.vbs` 即可。悬浮端会复用已启动的 Web 服务，也能自行启动后台。两个 Windows 启动文件默认共用同一份数据。退出时在托盘选择「退出应用」，单独启动的 Web 服务需要在原终端停止。

## 连接账号和中转站

| 我想监控 | 如何接入 | 可以看到 |
| --- | --- | --- |
| Codex 官方订阅 | 在本机 Codex 客户端使用 ChatGPT 账号登录，打开「官方渠道」，点击「刷新账号」 | 官方返回的额度周期、剩余百分比、重置时间，以及可用的累计和每日 Token |
| WorkBuddy | 用本机 WorkBuddy 完成调用，打开「官方渠道」刷新 | 本机会话累计 Token、输入和输出、缓存读写、调用次数和最近调用时间 |
| DeepSeek 官方 API | 在「官方渠道 → DeepSeek 官方 API → 添加账号」填写自己的 API Key，保留预填的 `https://api.deepseek.com`，保存后刷新 | 接口状态、余额、币种和可用的余额明细 |
| OpenAI 兼容中转站 | 在「中转站 → 添加中转站」填写服务商提供的 Base URL 和 API Key；也可以从本机 CC Switch 选择配置导入 | 模型连通性、可用模型、服务商支持的余额或额度计划、已记录的调用与消耗 |

**Codex 的数据从哪里来？** Token Watch 通过本机 `codex app-server` 查询当前登录账号。剩余百分比来自 `account/rateLimits/read`；「官方累计 Token」取自 `account/usage/read` 的 `summary.lifetimeTokens`。卡片同时标注最新每日明细的日期，因此可以看出官方明细更新到了哪一天。账号只返回周额度时，页面就只显示周额度。这份账号汇总独立展示，避免与本地调用日志重复累计。[Codex 采集实现](codex-account.js)

**WorkBuddy 的消耗怎么算？** 工作台、悬浮球和灵动岛使用同一份本机会话记录。主会话和子代理按消息标识去重；过去放在幽灵中转站里的 WorkBuddy 调用也会计入。这里展示已记录的 Token，账号点数和金额可在服务商账单里查看。「消耗日志 → 调用明细」可按来源应用 WorkBuddy 查看每次调用。

**DeepSeek 如何归类？** 使用官方 API 地址接入的普通站点会自动归入「官方渠道」。通过第三方地址调用 DeepSeek 模型的站点归入「中转站」。官方余额取自 `GET /user/balance`，沿用接口返回的币种。[渠道识别实现](public/monitor-channels.js)

**中转站需要哪些凭据？** 模型连通性使用模型 API Key。余额查询取决于服务商，有些 New API 站点还需要单独的统计令牌和用户 ID。站点编辑器支持测试连接、单独测试用量查询，以及自定义余额提取脚本。先测试再保存，便于区分模型访问和余额查询的问题。

## 悬浮球与灵动岛

| 操作 | 入口 |
| --- | --- |
| 选择悬浮显示的官方账号 | 默认显示 Codex 和剩余额度。右键悬浮球或打开托盘菜单，在「显示的官方账号」里单选 Codex、已接入的 DeepSeek 账号或已同步的 WorkBuddy。球面、展开面板和灵动岛都随选择切换 |
| 临时查看中转站 | 展开面板点「切到中转站」，或右键选择「监控模式 → 中转站」；切回官方账号使用同一入口 |
| 换成顶部灵动岛 | 右键悬浮球或使用托盘菜单，选择「悬浮样式 → 顶部灵动岛」 |
| 打开对应网页 | 点「打开工作台」，会进入当前模式对应的官方渠道页或中转站页 |
| 找回隐藏的悬浮球 | 从系统托盘菜单选择「找回悬浮球」 |

下次启动会恢复选中的账号、模式和样式。Web 工作台的「官方渠道」可以查看所有账号，后台按原周期采集历史数据。开机启动可在托盘菜单中单独开启。

## 工作台与记账方式

工作台有四个入口。**总览**看站点余额、历史用量和 7 天或 30 天趋势。**官方渠道**看 Codex 额度、DeepSeek 余额和 WorkBuddy 用量。**中转站**管理第三方站点、额度提醒和余额查询。**消耗日志**查看调用明细、Token 分项、额度变化和历史校正。

| 数字 | 数据来源 | 怎样理解 |
| --- | --- | --- |
| 官方剩余额度 | Codex 当前账号的额度窗口 | 百分比表示该周期还有多少可用额度，重置时间随官方数据更新 |
| 调用 Token | 本地代理响应的 `usage` 或已同步的会话用量事件 | 可按普通输入、输出、缓存读取、缓存创建查看。日志保留实际事件，手动校正单独列示 |
| 历史额度消耗 | 同一账户、币种和额度来源连续两次成功读取的余额 | 首次读取建立基线。余额从 100 降到 92，记消耗 8；充值回到 120 后，从 120 继续累计 |
| 单次调用的估算费用 | 匹配到的模型价格或手动配置的站点价格 | 用于比较调用成本。核对实际扣费时看余额变化和提供方账单；USD 与 CNY 分开统计 |

余额轮询只能看到两次读取之间的净变化。同一期间既有充值又有消费时，账本无法还原每一笔交易。已有历史总数可以在站点的「更多设置 → 历史消耗校准」补录；校正会留下时间、原值、目标值和差额。

### 把调用记入日志

- **使用本地代理。** 在站点卡片复制「客户端 Base URL」，填写到支持 OpenAI 兼容接口的客户端。地址形如 `http://127.0.0.1:4318/api/stations/<station-id>/proxy/v1`。经代理的模型请求可以留下模型、Token 和耗时；常规模型列表检查会被排除。
- **同步本机会话。** 在「消耗日志 → 调用明细」点「同步 CLI 用量」。支持 Codex CLI、Claude Code、DeepSeek Harness 和 WorkBuddy，具体取决于本机是否有可读取的会话及用量字段。可按来源应用、模型、站点或时间筛选。
- **跟踪 CC Switch 路由。** 左侧「运行设置 → CC Switch 监听」默认开启。每约 3 秒只读检查一次本机 CC Switch 的 Codex 请求日志，按实际路由匹配站点并与本机会话去重。关闭后保留已导入的历史。站点页的「从 CC Switch 导入」用于添加配置，两项操作相互独立。
- **处理陌生来源。** 出现「处理归属」提示时，可以把同名来源的历史调用映射到已有站点。只有记录、没有可用服务地址时，可以建立「幽灵中转」保存历史。
- **导出记录。** 从「中转站」导出全部已建站点的历史，或按站点、范围和记录类型导出 JSON / CSV。调用明细导出使用当前筛选范围，包含匹配的所有分页。迁移完整配置、凭据与账本时，请备份数据库。

未匹配到站点的调用仍可在消耗日志中查看。站点总览只汇总已经归属到站点的用量。服务商上报的累计数、单次调用估价和实测余额变化分别记录，避免重复相加。

## 启动入口与数据位置

| 入口 | 命令 | 默认行为 |
| --- | --- | --- |
| Web 工作台 | `npm run web -- --open` | 启动本地 HTTP 服务并打开浏览器，默认端口 4318 |
| 悬浮球 / 灵动岛 | `npm run floating` | 连接 Web 后台，使用同一份 Web 数据 |
| 独立桌面工作台 | `npm run app` | 打开 Electron 窗口，使用独立的桌面数据库 |
| 桌面测试模式 | `npm run app -- --test` | 使用系统临时目录下的 `token-watch-test` 配置与数据库 |

Windows 下，Web 命令默认使用 `%APPDATA%\token-watch-web`。双击 Web 启动文件或由悬浮端启动后台时，默认使用 `%USERPROFILE%\token-watch-data`。如果打算混用入口，可以先在运行命令的 PowerShell 窗口显式指定数据目录：

```powershell
$env:TOKEN_WATCH_WEB_DATA_DIR = Join-Path $env:USERPROFILE 'token-watch-data'
npm run web -- --open
```

独立桌面端默认使用 `%APPDATA%\token-usage-monitor-demo`，可用 `TOKEN_WATCH_DATA_DIR` 指定目录。Web 端可用 `TOKEN_WATCH_WEB_PORT` 改监听端口。

改用其他端口时，让 Web 和悬浮端使用相同的环境变量。PowerShell 里设置的变量只对该窗口及其子进程生效。双击启动文件时，请留意是否仍在用原来的端口和目录。

### 数据备份与隐私

服务监听 `127.0.0.1`，请仅在自己信任的电脑上使用，避免转发到公网。刷新时会读取本机支持的会话用量和路由记录，也会向已配置的服务商查询余额或模型状态。桌面测试模式隔离的是数据目录，仍可能读取本机记录。

设置、站点凭据、调用记录和额度账本保存在本机 SQLite 数据库 `usage.db`。备份时，先退出使用该目录的桌面端或 Web 后台，再复制整个数据目录；运行中的数据库可使用 SQLite 的备份工具。数据库和迁移前的 `stations.pre-sqlite-*.json` 可能含有 API Key，应作为私密文件保管。对外分享日志或截图前，也请检查站点名称、服务地址和用量记录。

## 常见问题

**看到 `node:sqlite` 或 `db.function is not a function` 怎么办？** 在启动项目的终端执行 `node -v`，再运行下面的检查。应输出 `function`。若报错或输出 `undefined`，换用支持该功能的 Node.js 版本，重新打开终端再安装。

```powershell
node -e "console.log(typeof require('node:sqlite').DatabaseSync.prototype.function)"
```

**Web 能开，悬浮球启动却找不到 Electron？** 仅 Web 安装会跳过桌面依赖。先退出项目，再按「快速开始」执行完整安装。如果安装显示成功却提示 `Electron failed to install correctly`，运行 `npm --versions` 查看其中的 `node` 版本。版本管理器可能让 npm 和终端使用不同的 Node。若出现解压不完整，可用 Node.js 24.x 在项目目录执行以下命令，修复后再启动悬浮球。

```powershell
node -v
node .\node_modules\electron\install.js
node -e "require('node:fs').accessSync(require('electron'))"
```

**Web 页面打不开怎么办？** 先确认启动窗口仍在运行，再打开启动日志打印的本机地址。默认地址是 [127.0.0.1:4318](http://127.0.0.1:4318/)。若提示端口占用，先检查托盘中的 Token Watch 是否已经启动了同一工作台。

**换了启动方式，为什么站点列表变空了？** 检查启动日志里的数据目录。独立桌面端和 Web 端分别保存数据；两个 Web 入口也可能使用不同的默认路径。重新指向原来的数据目录即可读取原账本。

**模型检查正常，却没有余额？** 模型列表与余额使用不同接口。打开站点编辑器，核对统计地址和所需凭据，运行「仅测试用量查询」。Codex 官方卡片显示需要登录时，则应先在本机 Codex 客户端完成 ChatGPT 登录，再点「刷新账号」。

## 开发、测试与打包

```powershell
npm ci
npm test
npm run dist:win
```

`npm test` 运行 Node.js 单元和集成测试。`test/browser/` 下的浏览器检查需要另行准备 Playwright 和 Chromium，不包含在此命令中。`dist:win` 构建 Windows x64 独立桌面工作台，在 `dist\` 输出 NSIS 安装版和便携版。悬浮球与灵动岛使用前面的源码启动入口。

要了解实现，可从 [服务与代理](server.js)、[SQLite 存储](usage-store.js)、[Codex 账号查询](codex-account.js)、[WorkBuddy 用量](workbuddy-usage.js)、[CC Switch 路由](cc-switch-usage.js) 和 [悬浮窗口](floating-main.js) 入手。
