# 家中电脑 Tailscale 配置

家中电脑运行 Personal Planner 配套服务。电脑本机可通过回环地址访问，手机和其他电脑可通过同一 tailnet 的 HTTPS 地址访问。下文以 Windows 为例。

## 1 在家中电脑启动服务

安装 Git 和 Python 3 后，在保存项目的上一级目录打开 PowerShell，克隆项目并启动本机服务。

```powershell
git clone https://github.com/Shedarshian/personal-planner.git
cd personal-planner
.\setup-tailscale.ps1 -Share:$false
```

脚本默认开启 Tailscale Serve，`-Share:$false` 跳过共享配置。已有项目时，可在原项目目录运行 `git pull` 更新，执行 `.\setup-tailscale.ps1 -Stop` 后再启动脚本。原项目的 `.planner-local/` 会继续使用。

脚本在 `.planner-local/` 生成连接配置、密钥、日志及独立的 Python 环境，并启动后台服务。该目录被 Git 忽略。直接在电脑上打开 `http://127.0.0.1:8787/`。在「设置 → 家中连接」填 `127.0.0.1:8787`，从 `.planner-local\access.key` 复制访问密钥，点击「刷新并应用」。界面右上方显示「家中」即表示在使用服务端存档。

访问密钥保存在当前浏览器，只用于保存时填写的服务器地址。暂时切到本机后，点「刷新并应用」可用已保存的密钥重新连接。清空地址并保存可移除密钥。

在多台设备上选择同一个家中存档，前台页面会约每 2 秒检查变更。可在「设置 → 存档与备份」修改当前存档名称。

需要更换本机端口时，先运行 `.\setup-tailscale.ps1 -Stop`，再用 `-Port` 指定端口。电脑重启后重新运行脚本即可启动。原有 SQLite 数据库会沿用，服务和密钥可继续使用。

## 2 让手机通过 tailnet 连接

1. 家中电脑和手机都安装 Tailscale 并加入同一 tailnet。先确认两台设备的 Tailscale 在线。
2. 在 Tailscale 管理后台的 **DNS** 中启用 **MagicDNS** 和 **HTTPS Certificates**。HTTPS 证书中的设备域名会进入公开证书透明度日志。
3. 在家中电脑打开管理员 PowerShell，运行下面的命令。脚本默认开启 Tailscale Serve，使用 `8443`。如已被其他 Serve 或 Funnel 映射使用，可用 `-HttpsPort` 另选。服务只向 tailnet 开放，仍需应用访问密钥。

```powershell
.\setup-tailscale.ps1
```

4. 用手机打开脚本输出的完整 HTTPS 地址，或打开 GitHub Pages 版。进入「设置 → 家中连接」，填入该地址和家中电脑生成的访问密钥，点「刷新并应用」。HTTPS 地址也会保存在 `.planner-local\tailnet-url.txt`，例如 `https://home.example.ts.net:8443/`。手机上的 `127.0.0.1` 指向手机自身。
5. 需要取消映射时，先运行 `tailscale serve status` 确认实际端口，再运行 `tailscale serve --https=8443 off`，将 `8443` 换成实际端口。`-Stop` 用于停止 Personal Planner 进程。

[加入设备](https://tailscale.com/docs/how-to/connect-to-devices) · [启用 HTTPS 证书](https://tailscale.com/docs/how-to/set-up-https-certificates) · [Serve 命令](https://tailscale.com/docs/reference/tailscale-cli/serve)

## 3 检查连接

- 电脑打开 `http://127.0.0.1:8787/api/health`，应返回 `personal-planner`。失败时检查端口和 `.planner-local\errors.log`。
- 电脑能打开、手机打不开时，检查手机 VPN、主机是否休眠，以及 `tailscale serve status` 和 tailnet 访问规则。
- Serve 地址能直接打开、GitHub Pages 的「测试连接」失败时，优先检查浏览器本地网络权限。也可以直接用 Serve 地址打开应用。脚本默认允许 `https://shedarshian.github.io` 跨域调用，其他部署可用 `-Origin` 指定。

[Chrome 本地网络访问权限](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)

## 4 Apple 日历和提醒事项

导入 iCloud 公开日历时，在网页显示「家中」后，进入「日历 → 导入」，将 Apple 提供的 `webcal://` 或 HTTPS 链接填入「订阅日历」。点「新增订阅并刷新」读取。进入会话时和前台页面每隔 15 分钟会自动读取，也可在订阅列表点击「刷新」。其他公开 Webcal 日历也使用同一入口。

在「日历 → 导出」生成私有日历链接，按标签筛选后添加为 Apple 订阅日历。Apple 日历按客户端刷新策略读取更新，刷新设备需要能访问 tailnet 链接。iPhone 的提醒事项使用快捷指令独立同步，密钥位于 `.planner-local\reminders.key`。

[Apple 日历订阅](https://support.apple.com/en-ie/102301) · [iPhone 快捷指令配置](./reminders-setup.md)
