# Personal Planner 个人规划

面向电脑和手机的静态网页。点左上角在「时间管理」和「备忘录」之间切换。每个会话选择一种数据来源。

- [最新版计划书](./project-plan.docx)
- [界面总览](./ui-wireframes.png)
- [排版规范](./ui-layout.json)
- [Tailscale 连接教程](./tailscale-setup.md)
- [Apple 提醒事项快捷指令](./reminders-setup.md)

## 在本机打开

Windows 已安装 Git 和 Python 3 时，打开 PowerShell，克隆项目并运行脚本：

```powershell
git clone https://github.com/Shedarshian/personal-planner.git
cd personal-planner
.\setup-tailscale.ps1
```

脚本会启动仅监听本机的后台服务，默认页面为 `http://127.0.0.1:8787/`。网页首次打开使用浏览器存档。若要用家中服务的 SQLite 存档，进入「设置 → 家中连接」，地址填 `127.0.0.1:8787`，访问密钥从 `.planner-local\access.key` 复制，再保存并刷新同一标签页。

项目中的 `.planner-local/` 已被 Git 忽略。脚本会在其中生成连接参数、两份独立密钥、本地 Python 环境、日志及新建的 SQLite 数据库。如果项目根目录已有 `personal-planner.sqlite3`，脚本会继续使用旧数据库。需要停止本机服务时运行 `.\setup-tailscale.ps1 -Stop`。只生成配置可用 `-InitializeOnly`，本机端口可用 `-Port` 指定。

## 使用家中服务

手机和其他电脑先加入同一 tailnet，并在 Tailscale 管理后台启用 MagicDNS 和 HTTPS 证书。然后在家中电脑的管理员 PowerShell 中运行：

```powershell
.\setup-tailscale.ps1 -Share
```

脚本用 Tailscale Serve 将本机服务映射到 tailnet，默认 HTTPS 端口为 `8443`。如果该端口已有其他用途，用 `-HttpsPort` 另选端口。复制脚本输出或 `.planner-local\tailnet-url.txt` 中的完整 HTTPS 地址，在手机浏览器打开，或填入 GitHub Pages 版的「设置 → 家中连接」。访问密钥仍使用家中电脑生成的 `.planner-local\access.key`。如果浏览器请求本地网络权限，可允许该请求，或直接打开 Serve 地址。详见 [Tailscale 连接教程](./tailscale-setup.md)。

首次连接时，如果本机内容和当前家中存档不同，本机内容会另存为新的家中存档。合并会生成第三份存档，并允许选择同 ID 冲突时保留哪个版本。快捷指令使用 `.planner-local\reminders.key` 中独立的只读密钥。

「设置 → 存档与备份 → 重命名存档」可修改当前本机或家中存档的名称。多个设备打开同一个家中存档时，前台页面约每 2 秒检查更新。保存时会合并不同记录或不同字段的改动。两端改到同一处时，页面会询问是否保留本次改动。

勾选同步的家中日程通过提醒接口提供给 iPhone。iPhone 上需要配置快捷指令自动化。Apple 日历持续订阅同样使用家中服务，它的刷新取决于日历客户端能否访问链接。在「日历 → 导入」可以上传 `.ics`，也可以添加并刷新 iCloud 公开日历、Eventernote 等采用 `webcal://` 或 HTTPS 的日历订阅。家中会话由家中服务读取公开订阅地址。本机会话可直接读取允许跨域访问的订阅，或把日历源另存为 `.ics` 后导入。自然语言栏首版支持几个常见中文命令及改期预览。

每个导入文件或订阅会获得一个来源标签。在「标签」中可修改名称、颜色和是否默认显示在月历里。已有导入会自动补上来源标签，重新导入或刷新时保留这些设置和日程的手动标签。

打开或重载会话、切换存档时，网页会重新读取当前存档的订阅。前台页面每 15 分钟自动刷新一次。来源暂时不可用时保留上次读到的日程。

在「日历 → 导入 → 已导入的日历」可为整份文件或订阅勾选「忽略冲突提示」。该来源的冲突图标会隐藏，时间仍标紫，后续导入或刷新也使用此设置。取消勾选后，单条日程的忽略设置继续生效。

时刻行动只记录一个时间。时刻落在日程的开始至结束之前，或与另一条时刻行动同一分钟时，会提示冲突。找空档仍按有持续时间的日程计算。不定时行动排在当天最上方，设定具体时刻后可同步定时提醒。导入和导出 `.ics` 时，不定时行动使用仅日期条目，Personal Planner 导回时可恢复它的类型和持续分钟数。更新家中服务后重启即可让订阅接口识别这些日程。

编辑定时日程时，点「找空档」才会计算建议。拖动占用图上的虚线框可按 5 分钟调整开始时间，持续时长会保留。时间轴支持 1×、2×、4× 缩放，放大后可上下滚动。

在「设置 → 日程与提醒」可开启 30 小时制。以 06:00 为每天的起点，次日凌晨 02:00 写作前一计划日的 26:00。时区默认跟随设备，所选时区用于判定「今天」、当前进度、导入与导出。已有条目的时间数字按所选时区解释。

在「设置 → 日程与提醒 → 日历显示」可选择从周一或周日开始一周。这个设置同时适用于周列表和月历，默认为周一。

在「设置 → 外观 → 底部工具栏」可关闭自然语言对话框。

在「日模板 → 套用」向左拖动滑块可提前，向右拖动可推迟。也可直接输入带正负号的分钟数。预览即时更新并重新检查冲突，点「归零」可撤销整体平移。编辑模板时间块时，开始时间的小时和分钟可分别下拉或手动输入，分钟下拉以 5 分钟为一档。

「日模板」在主导航的「今日」和「计划」之间。编辑日模板时，可展开「模板颜色、标签和图标」设置整份模板的外观。模板列表和套用页分别显示名称色块和右侧标签。各时间块保留自己的颜色、标签和图标。

在模板编辑页的「可选选项组」里新增、改名或移除组，然后在时间块编辑器里选择所属组。套用时默认勾选所有组，取消勾选会跳过整组时间块。没有分组的时间块始终套用。

## 通过家中服务接入 AI

当前自然语言栏使用内置命令。接入模型时可在家中服务增加一个需要应用访问密钥的接口。家中服务使用 `OPENAI_API_KEY` 调用 OpenAI Responses API，或使用 `ANTHROPIC_API_KEY` 调用 Claude Messages API。模型凭据配置在家中服务的进程环境中。浏览器继续使用 Personal Planner 的访问密钥。

请求只带上用户指令和相关日程的必要字段。模型返回待验证的改动，网页先展示预览，再通过现有存档接口保存用户确认的操作。API 用量按供应商的 API 计费规则结算。

[OpenAI API 快速开始](https://developers.openai.com/api/docs/quickstart) · [Claude API 快速开始](https://platform.claude.com/docs/en/get-started)

## 从 GitHub Pages 发布

本项目采用静态前端。在仓库的 **Settings → Pages** 选 **Deploy from a branch**，选择 **main** 和 **/(root)**。家中服务需要在家中电脑单独运行。

## 更新界面

`ui-layout.json` 是排版规范。网页直接读取其中的主题、标签和响应式断点。用 Python 安装 Pillow 后，可以运行 `python render_wireframes.py` 重新生成图片。如电脑没有微软雅黑，可用 `--font` 和 `--bold-font` 指定中文字体。

日程和计划的 276 个图标来自 [Lucide Static 1.83.0](https://www.npmjs.com/package/lucide-static/v/1.83.0)。类别及中文名称列在 `assets/icon-catalog.json`，运行时随排版规范载入。日历解析采用 [ical.js](https://github.com/kewisch/ical.js)。第三方许可存放在 `assets/`。
