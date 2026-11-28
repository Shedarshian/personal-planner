# Personal Planner 个人规划

面向电脑和手机的静态网页。点左上角在「时间管理」和「备忘录」之间切换。每个会话选择一种数据来源。

- [最新版计划书](./project-plan.docx)
- [界面总览](./ui-wireframes.png)
- [排版规范](./ui-layout.json)
- [Tailscale 连接教程](./tailscale-setup.md)
- [Apple 提醒事项快捷指令](./reminders-setup.md)

## 在本机打开

在项目目录使用 Python 3 运行：

```powershell
py -3 -m http.server 8788 --bind 127.0.0.1
```

打开 `http://127.0.0.1:8788/`，默认进入本机存档。可在设置新增、切换存档，或导出 JSON 并在其他设备恢复。

## 使用家中服务

按 [Tailscale 教程](./tailscale-setup.md) 运行最新版 `server.py`。在设置填写地址和访问密钥，保存后刷新同一标签页。首次连接时，如果本机内容和当前家中存档不同，本机内容会另存为新的家中存档。合并会生成第三份存档，并允许选择同 ID 冲突时保留哪个版本。旧 SQLite 的默认档会在服务启动时迁移。快捷指令使用另一把只读密钥。

勾选同步的家中日程通过提醒接口提供给 iPhone。iPhone 上需要配置快捷指令自动化。Apple 日历持续订阅同样使用家中服务，它的刷新取决于日历客户端能否访问链接。日历导入支持 `.ics` 文件和允许跨域访问的订阅。Eventernote 用户订阅可通过最新版家中服务添加和刷新。本机会话可把日历源另存为 `.ics` 后导入。自然语言栏首版支持几个常见中文命令及改期预览。

## 从 GitHub Pages 发布

本项目采用静态前端。在仓库的 **Settings → Pages** 选 **Deploy from a branch**，选择 **main** 和 **/(root)**。家中服务需要在家中电脑单独运行。

## 更新界面

`ui-layout.json` 是排版规范。网页直接读取其中的主题、标签和响应式断点。用 Python 安装 Pillow 后，可以运行 `python render_wireframes.py` 重新生成图片。如电脑没有微软雅黑，可用 `--font` 和 `--bold-font` 指定中文字体。

图标取自 [Lucide](https://lucide.dev/)，日历解析采用 [ical.js](https://github.com/kewisch/ical.js)。第三方许可存放在 `assets/`。
