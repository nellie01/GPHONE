
# GPHONE 与设备连接插件

这是两个独立的 Roche 插件，使用不同的安装清单。

| 插件 | 清单 | 版本 |
| --- | --- | --- |
| GPHONE 人物参考库 | [manifest.json](manifest.json) | 0.6.10 |
| 设备连接诊断 | [device-link-manifest.json](device-link-manifest.json) | 0.2.1 |

## 设备连接诊断

发布到 main 后，设备连接的安装清单地址为：

https://raw.githubusercontent.com/nellie01/GPHONE/main/device-link-manifest.json

如果 Roche 安装入口要求 JavaScript 地址，使用：

https://raw.githubusercontent.com/nellie01/GPHONE/main/device-link.js

安装后打开“设备连接”，检查页面是否显示 0.2.1。私聊调用 `get_connection_status` 后，页面中的“工具调用记录”应出现编号与时间。没有新记录，不能仅凭聊天回复判断工具执行过。

查询结果来自插件当前已知的本机 Intiface 状态，不是实时硬件检测。桥接已连接、设备列表、官方邀请状态分别显示；官方邀请尚未接入。此版本不提供角色启动或调节设备的工具。未验证真实 Roche 导入、实际设备兼容性或手机运行环境。

手机中的 `127.0.0.1` 指手机自身。打开小怪兽官方 App 的远程邀请，不会建立本插件需要的 Intiface 连接。

工具记录只保存在内存中，最近 40 条，重新加载后清空；不会记录邀请凭证或聊天内容。

详细功能及限制见 [设备连接说明.txt](设备连接说明.txt)。

## 本地验证

需要 Node.js：

```sh
node --test tests/device-link.test.cjs tests/chat-tools.test.cjs
```

测试使用模拟传输，不连接实体设备。
