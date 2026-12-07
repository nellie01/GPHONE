
# GPHONE 与设备连接插件

这是两个独立的 Roche 插件，使用不同的安装清单。

| 插件 | 清单 | 版本 |
| --- | --- | --- |
| GPHONE 人物参考库 | [manifest.json](manifest.json) | 0.6.10 |
| 设备连接 | [device-link-manifest.json](device-link-manifest.json) | 0.4.2 |

## 设备连接

已安装的用户可以在 Roche 插件管理中对原来的「设备连接」点更新。首次安装使用下方清单地址。

https://raw.githubusercontent.com/nellie01/GPHONE/main/device-link-manifest.json

如果 Roche 安装入口要求 JavaScript 地址，使用：

https://raw.githubusercontent.com/nellie01/GPHONE/main/device-link.js

### 小怪兽官方邀请（无需 Intiface）

在怪兽派对 App 创建远程邀请。打开分享内容，复制跳转后的小怪兽官方链接。在 Roche 的「设备连接」中粘贴，点「添加邀请」，再回私聊说 **连接设备**。也可以点页面上的「连接邀请」。

插件收到官方会话和访客确认后才显示「官方会话已连接」，并单独显示官方报告的设备数量。邀请仅保留在当前页面内存中，清除或重新加载后需要重新添加。这个功能支持会话连接和在线状态，未用真实邀请或夯夯机验证。

私聊连接时，用角色名和「· Roche」作为访客名；面板手动连接时仍用「Roche 访客」。只有官方服务器回报该访客在线，插件才确认进房。邀请方手机是否已经显示访客，需要在怪兽派对 App 内核对。

切到其他 App 时插件不再主动退出官方会话。回到 Roche 时先检查原会话，连接中断则用同一访客尝试恢复一次。如果怪兽派对已经结束会话，需要重新发起邀请。整页关闭或被系统回收后，需要重新添加邀请。

### 本机 Intiface

在运行 Roche 的同一台设备上启动 Intiface Central，再在 Roche 私聊说 **连接设备**。如果角色回复正在查找，可稍后说「查一下设备」。

默认地址无法打开时会再尝试同一台设备上的 IPv6 地址。如果你在面板里填写了本机使用的其他端口，聊天工具也会使用该设置。浏览器明确拦截、连接失败、握手失败分别显示。

打开「设备连接」可核对工具调用记录和设备列表。聊天建立的连接留在 Roche 的前台页面时会保持，切到后台会断开。桥接连上与检测到实体设备分别显示。

手机中的 `127.0.0.1` 指手机自身。打开小怪兽官方 App 的远程邀请，不会建立本插件需要的 Intiface 连接。

工具记录只保存在内存中，最近 40 条，重新加载后清空；不会记录邀请凭证或聊天内容。

详细功能及限制见 [设备连接说明.txt](设备连接说明.txt)。

## 本地验证

需要 Node.js：

```sh
node --test tests/device-link.test.cjs tests/chat-tools.test.cjs tests/official-invite.test.cjs
```

测试使用模拟传输，不连接实体设备。
