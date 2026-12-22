# dsh-session-deleter

DeepSeek Harness（DSH）的会话彻底删除插件：在会话右键菜单加红色「删除会话」，永久清除该会话的所有磁盘痕迹（不可恢复）。DSH 内置只有归档（可逆）。

## 安装

### 方式一：从 GitHub 安装（推荐）

1. 打开 DeepSeek Harness，进入「插件」页，点「添加插件」。
2. 输入 `github:xiaofanshifu/dsh-session-deleter`（或仓库地址 `https://github.com/xiaofanshifu/dsh-session-deleter`），点「安装」并确认。
3. 无需任何配置，安装后自动生效。

> 此方式需要电脑能直接访问 GitHub（直连或代理）。无法访问时改用方式二。

### 方式二：本地安装（备用）

1. 把本仓库文件夹复制到目标电脑的固定位置（例如 `C:\Users\<用户名>\dsh-session-deleter`）。安装会链接该文件夹，之后请勿删除、移动或重命名。
2. 「插件」→「添加插件」，在「包名或地址」输入该文件夹的绝对路径，点「安装」并确认。

安装后自动生效；若右键菜单未出现，重启一次 DSH。

## 使用

左侧会话列表右键会话 → 菜单底部「删除会话」→ 确认「永久删除」，该行立即消失。

- 当前正在查看的会话置灰，先切换到其他会话再删。
- 目标会话正在跑 turn 时，会先停止再删除。
- 清除内容：会话日志、投影缓存、工作区注册表引用（搜索索引自动剪枝）。

> 删除永久、不可恢复。

## 卸载

「插件」页找到本插件卸载，或让 agent 执行：

```
plugin_manager.remove_bundle target=dsh-session-deleter
```

卸载后自动生效。卸载不会恢复已删除的会话。
