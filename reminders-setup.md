# 同步到 Apple 提醒事项

这个流程让 iPhone 通过家中服务读取已勾选的日程。添加、改期、取消与完成由同一个专用列表管理。

## 家中网页

1. 按 [Tailscale 教程](./tailscale-setup.md) 启动家中服务。设置独立的 `PLANNER_REMINDERS_TOKEN`，并确认 `PLANNER_TIMEZONE` 是你安排日程所用时区。
2. 进入家中会话。编辑日程，勾选「同步到 Apple 提醒事项」，选择普通或紧急及提前分钟数，保存。不定时行动确定具体时刻后可同步提醒。
3. 在网页版的「设置 → 日程与提醒」找到接口地址，例如 `https://home-pc.example-tailnet.ts.net/api/reminders?archive=main`。地址对应当前选中的家中存档。切换要同步的存档后，更新快捷指令里的地址。原来没有 `archive` 参数的地址继续读取「家中默认」。

## iPhone 快捷指令

1. 在 Apple 提醒事项建立专用列表，例如「个人规划」。在快捷指令中新建「同步个人规划」。
2. 添加「获取 URL 内容」，填写接口地址，使用 GET。在请求头添加 `Authorization`，值为 `Bearer` 加空格和提醒专用密钥。把这个快捷指令留在自己的设备上。
3. 从响应字典读取 `reminders` 数组。每项提供 `id`、`title`、`alertAt`、`urgent`。遍历此数组，用「查找提醒事项」在专用列表内按备注里的 `PersonalPlanner:` 加事件 ID 查找条目。已存在时更新标题和提醒时间，无条目时新建。新建时把 ISO 日期 `alertAt` 转为日期并设置到期提醒。需要响铃的条目启用「紧急」。如果目标 iOS 的修改动作不能更新紧急状态，可以在确实发生变化时重新创建该条。
4. 只在成功读取后判断取消。检查专用列表中带此前缀、到期时间仍在响应 `from` 至 `until` 范围内的条目。对应 ID 不再出现时，标为完成或删除。网络失败或返回格式异常时，保留列表。可先用只创建及更新的版本验证。
5. 给快捷指令添加时间自动化，例如每天早上及下午各一次。配置允许自动运行，先手动执行，再验证锁屏和蜂窝网络。临时改期可以手动跑一次。

紧急提醒需要 iCloud 提醒事项和系统的提醒事项闹钟权限，并在「查找」中使用目标 iPhone 分享位置。手机完成同步后，由手机负责响铃。

[Apple 紧急提醒说明](https://support.apple.com/en-us/102484) · [Apple 快捷指令自动化](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios)
