
# GPHONE 与设备连接插件

这是两个独立的 Roche 插件，使用不同的安装清单。

| 插件 | 清单 | 版本 |
| --- | --- | --- |
| GPHONE 人物参考库 | [manifest.json](manifest.json) | 0.6.10 |
| 设备连接 | [device-link-manifest.json](device-link-manifest.json) | 0.3.0 |

## 设备连接

发布到 main 后，设备连接的安装清单地址为：

https://raw.githubusercontent.com/nellie01/GPHONE/main/device-link-manifest.json

如果 Roche 安装入口要求 JavaScript 地址，使用：

https://raw.githubusercontent.com/nellie01/GPHONE/main/device-link.js

更新后，先在同一部设备启动 Intiface Central。然后在 Roche 私聊发送 **连接设备**。角色会收到 `connect_intiface` 工具，插件连接本机 Intiface，并在尚无设备时开始扫描。如果角色回复正在查找，可稍后说「查一下设备」。

打开「设备连接」可核对工具调用记录和设备列表。聊天建立的连接留在 Roche 的前台页面时会保持，切到后台会断开。桥接连上与检测到实体设备分别显示。官方邀请尚未接入，未完成手机和实体设备验证。

手机中的 `127.0.0.1` 指手机自身。打开小怪兽官方 App 的远程邀请，不会建立本插件需要的 Intiface 连接。

工具记录只保存在内存中，最近 40 条，重新加载后清空；不会记录邀请凭证或聊天内容。

详细功能及限制见 [设备连接说明.txt](设备连接说明.txt)。

## 本地验证

需要 Node.js：

```sh
node --test tests/device-link.test.cjs tests/chat-tools.test.cjs
```

测试使用模拟传输，不连接实体设备。
