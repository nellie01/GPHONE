# Roche 设备连接 · 0.2.0 预览版

本机 Intiface 连接和 Roche 角色工具接口原型，与仓库根目录的 GPHONE 生图插件独立。

**尚未接入小怪兽官方远程邀请，未验证夯夯机兼容性，也不提供角色自动启动设备的功能。**

## 安装

在 Roche 插件管理中导入以下清单地址：

https://raw.githubusercontent.com/nellie01/GPHONE/main/device-link/manifest.json

插件显示为「设备连接」。下载 ZIP 不等于已导入。

## 当前功能

- 连接同一设备上的 Intiface WebSocket 服务，扫描、显示设备与振动通道。
- 用户手动确认后执行一次 10% 振动测试，1 秒后请求停止；只处理声明为 `Vibrate` 的通道，不处理伸缩或旋转通道。
- 请求停止同一 Intiface 服务中的全部设备。
- 私聊中的角色工具：`get_connection_status` 查询真实状态，`stop_devices` 请求停止。

工具采用已核对的 Roche `chat.tools` 注册格式。模型是否实际调用、Roche 导入是否成功，仍需实机验证。

## 连接条件与限制

需要在运行 Roche 浏览器的同一设备运行 [Intiface Central](https://intiface.com/central/)。地址默认 `ws://127.0.0.1:12345`，本版只接受本机地址。手机上的 `127.0.0.1` 指手机自身，不能连接电脑。

HTTPS 混合内容规则、浏览器权限或宿主 CSP 可能阻止连接，本版不绕过这些限制。使用 Buttplug v3 协议，服务器需要支持该协议。

服务器必须报告大于 0 且不超过 5000 毫秒的心跳超时，才允许手动动作测试。停止请求的服务器确认不等于物理设备停止验证。断线时不能保证请求送达，保留实体停止方式。

退出插件页面或切到后台会尝试停止并断开。因此回到聊天查询状态可能显示未连接；本版不自动维持后台控制。

本插件不保存邀请令牌，不读取微信票据，不将聊天或设备资料上传至外部服务，也不在安装时连接设备。

## 验证

```sh
node --check device-link.js
node --test tests/device-link.test.cjs tests/chat-tools.test.cjs
```

11 项本地模拟测试通过，覆盖协议握手、通道索引、定时停止、断线、角色工具注册及失败状态。未测试真实硬件、登录后的 Roche 或实际模型调用。

清单的 `hash` 为 `device-link.js` 原始字节的 SHA-256；修改脚本后需同步更新。

## 实现来源

本插件是原创代码，按 GPHONE 的 Roche 注册范例和 [Buttplug 协议](https://buttplug.io/docs/spec/)实现；没有复制其他 MCP 项目的源码。
