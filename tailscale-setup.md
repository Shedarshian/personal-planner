# 家中电脑 Tailscale 配置教程

目标是让手机在外面通过私有 HTTPS 访问家中电脑。家中电脑运行项目的配套服务时，也能用本机地址打开。教程以 Windows 和 iPhone 为例，Android 的加入步骤相同。

目前项目处于设计阶段。第 1 至 4 步可用临时服务独立验证网络，第 5 步的应用连接和日历订阅需要等配套服务实现。

## 1. 让两台设备加入同一 tailnet

1. 在家中电脑安装 Tailscale 并登录。iPhone 从 App Store 安装，Android 从 Google Play 安装，使用同一账号或加入同一 tailnet，并按系统提示允许 VPN 配置。
2. 在 Tailscale 管理后台的 **Machines** 确认两台设备在线，记下家中电脑的设备名和 Tailscale IP。也可以在家中电脑运行 `tailscale ip -4`。
3. 在管理后台的 **DNS** 启用 **MagicDNS**，再启用 **HTTPS Certificates**。签发证书后，设备的完整域名会出现在公开证书透明度日志中，取设备名时可以避免写入个人信息。

[安装指南](https://tailscale.com/docs/install) · [连接设备](https://tailscale.com/docs/how-to/connect-to-devices) · [启用 HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates)

## 2. 在电脑上启动仅本机可见的测试页

家中电脑已安装 Python 3 时，可以在 PowerShell 运行以下命令。使用一个单独的测试目录，里面只放示例文本。

```powershell
$probeDir = Join-Path ([System.IO.Path]::GetTempPath()) ('time-planner-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $probeDir | Out-Null
Set-Content -LiteralPath (Join-Path $probeDir 'index.html') -Value 'time planner test' -Encoding utf8
py -3 -m http.server 8787 --bind 127.0.0.1 --directory $probeDir
```

保留窗口，打开 `http://127.0.0.1:8787/`。出现 `time planner test` 即可继续。若 Windows 上使用的是 `python` 命令，可将末行的 `py -3` 换成 `python`。

## 3. 用 Tailscale Serve 提供 HTTPS

在第二个终端中运行。若家中电脑已用 Serve 配置其他应用，先检查现有映射，避免占用同一端口和路径。可以用 `--https=8443` 为本项目另设端口，并使用命令输出的完整 URL。

```powershell
tailscale serve status
tailscale serve --bg http://127.0.0.1:8787
tailscale serve status
```

复制命令返回的完整地址，例如 `https://home-pc.example-tailnet.ts.net/`。手机连着 Tailscale 时打开该地址，然后关掉 Wi-Fi，用蜂窝网络再试一次。电脑可继续打开本机地址，也可以通过同一 HTTPS 地址访问。

Serve 只向 tailnet 提供服务。保持配套服务绑定 `127.0.0.1`，使用 Serve 和 tailnet 访问规则控制可访问的设备。路由器端口转发和 Funnel 都无需启用。测试完成后，在第一个窗口按 Ctrl+C 停止测试页。如需撤销本步骤的默认 HTTPS 映射，先核对状态，再运行 `tailscale serve --https=443 off`。使用其他端口时换成对应端口。

[Serve 命令文档](https://tailscale.com/docs/reference/tailscale-cli/serve)

## 4. 保证离家后可以访问

主机需要开机、联网且未休眠。Windows 可在 Tailscale 托盘菜单的 **Preferences** 开启 **Run unattended**，并另外让正式配套服务随系统启动。分别验证电脑重启、未登录时，手机仍可访问。两项设置各自生效。

- 本机打不开测试页时，检查测试服务是否仍在运行，以及端口是否被占用。
- 本机能开、手机打不开时，检查手机 Tailscale 是否在线、主机是否休眠、Serve 地址是否正确，以及 tailnet 规则是否允许访问。
- 手机可直接打开 Serve 页面，但 GitHub Pages 的「测试连接」失败时，检查浏览器的本地网络权限和服务端的 CORS 来源配置，或直接使用 Serve 页面。

[Windows 无人值守模式](https://tailscale.com/docs/how-to/run-unattended) · [Chrome 本地网络访问权限](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)

## 5. 接入正式应用和 Apple 日历

在项目目录的 PowerShell 启动正式服务。把下列两个示例替换为两把不同的随机密钥。Apple 提醒事项功能可不配置第二把密钥。

```powershell
py -3 -m pip install tzdata
$env:PLANNER_ACCESS_TOKEN = '替换为至少24个字符的随机访问密钥'
$env:PLANNER_REMINDERS_TOKEN = '替换为另一把至少24个字符的随机密钥'
$env:PLANNER_TIMEZONE = 'Asia/Tokyo'
py -3 server.py --origin https://shedarshian.github.io
```

1. 先在家中电脑打开 `http://127.0.0.1:8787/`，再用手机打开 Serve 的完整 HTTPS 地址。也可从 GitHub Pages 的「设置 → 家中连接」填写同一地址并测试连接。进入家中会话时提供访问密钥。CORS 配置的是网站来源，无需附加仓库路径。
2. 打开网页时，在「选择本次会话」选「与家中同步」或「仅当前设备」。进入家中会话后，计划、时间表、标签、模板和备忘录统一读写家中电脑。设置可以更改下次打开时的预选项。切换位置需要结束当前会话再选择。家中会话临时断线时，编辑内容保留供重试，恢复连接后继续保存。
3. Tailscale IP 可用于排查连通性。浏览器入口优先填写 `.ts.net` HTTPS 地址，因为 Serve 的证书对应域名。裸 IP 模式需要证书信任和浏览器兼容性验证。
4. 在应用的「日历 → 导出」选择来源和标签，预览将发布的事件后生成私有只读链接。在 iPhone 的「日历 → 日历列表 → 添加日历 → 添加订阅日历」输入链接。若系统提供本机存放选项，先试本机订阅。以后可修改一个事件的标签，再等待 Apple 日历刷新，确认订阅内容随之更新。也可以下载按同一标签筛选的 .ics 文件。iCloud 能否拉取 tailnet 链接需单独验证。
5. 订阅只发布筛选匹配的日程。链接可以吊销。避免在日志和截图里泄露完整链接。
6. 若启用了 Apple 提醒事项，继续配置 [iPhone 快捷指令](./reminders-setup.md)。

[iPhone 添加订阅日历](https://support.apple.com/en-ae/guide/iphone/iph3d1110d4/ios) · [iCloud 日历订阅](https://support.apple.com/en-ie/102301)
