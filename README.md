# 会话永久删除 / Session Purge

DeepSeek Harness 插件：在侧边栏会话右键菜单加入「永久删除」，一次确认后**立即彻底删除**该会话及其全部子会话（子代理、分身），不进归档、不可恢复。

A DeepSeek Harness plugin that adds a **Delete permanently** action to the sidebar session context menu. With one confirmation it immediately and irreversibly deletes the session and all of its descendants (subagents, side conversations), removing stored history and registry references.

## 功能 / Features

- 右键会话 → **永久删除** → 再点一次确认（防误触）。
- 永久删除会话及其全部子会话，移除存储历史、工作区账户、归档/置顶引用。
- 先请求停止运行中的工作；超时或被其他进程占用时拒绝删除并显示原因。
- 中英双语，使用宿主菜单主题 token，与原生菜单项视觉一致。
- 无外部依赖，无需构建。

## 安装 / Install

1. 下载本仓库源码（Code → Download ZIP）并解压，得到 `dsh-session-purge-repo` 文件夹。
2. 打开 DeepSeek Harness → **插件（Plugins）** → **添加插件（Add plugin）** → 选择解压后的文件夹。
3. 确认 `@local/session-purge`（「会话永久删除」）已启用。

> 也可通过 `plugin_manager` 的 `install_bundle` 传入本目录的绝对路径安装。

## 使用 / Usage

在侧边栏任意会话上 **右键 → 永久删除**，菜单行变为「再点一次确认删除」/「Click again to confirm」后再次点击执行。

- 删除不可恢复，请确认目标会话后再点第二次。
- 删除当前正在运行的对话本身可能被拒绝，请先切换到其他会话再删。
- 失败时错误原因会就地显示在菜单行中。

## 原理 / How it works

- **Client half** (`client.js`)：向 `sidebar.workspaces.session.menu.item` 插槽注册一行 `role="menuitem"` 按钮，调用同源的 `POST /local/session-purge/delete`。
- **Host half** (`index.js`)：在受 GUI 鉴权保护的路由上，先通过 `workspace/session-stop` 停止运行中的工作，再调用会话自身的 `entry.detach()`（使 `session/disposed` → `api-session/removed` 正确发出，侧边栏及时移除），最后调用 Harness 官方的 `workspaceRegistry.deleteSession()` 删除历史与注册引用。

  DSH 0.4.0-rc.1 的 `deleteSession()` 只删除持久层历史，不会处置仍在内存中的 live Session，因此侧边栏可能仍显示已删除的会话 —— 插件额外补上了 live Session 的清理。

## 兼容性 / Compatibility

- 已在 DeepSeek Harness **0.4.0-rc.1**（Desktop, Windows）验证；`engines.dsh` 为 `^0.4.0-rc.1`。
- 其他 DSH 版本如使用不同的内部会话存储结构，可能需要调整 `index.js` 中的 live Session 清理逻辑。

## 许可 / License

[MIT](LICENSE)

## 免责声明 / Disclaimer

永久删除不可撤销，使用前请自行确认；对由此产生的会话数据丢失不承担责任。
