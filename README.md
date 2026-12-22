# 12306 查票桌面版（GUI）

本项目已从原来的 MCP 服务改造为本地桌面查票工具：`Rust 托盘外壳 + 本地 Node 服务 + Web 前端`，打包为单个 `dist/12306-gui.exe`。

## 使用

直接运行：

```text
dist\12306-gui.exe
```

启动后常驻系统托盘，并从本地浏览器打开界面；所有数据保存在本机 `%APPDATA%\12306-gui`。

## 目录结构

- `gui/web/`：前端页面（直达余票、中转查询、车次经停、多日比价、自动监控、收藏历史、时刻表、多次中转、起售时间等）
- `gui/server/`：本地 Node 服务，负责 12306 查询代理、监控与本地存储
- `gui/shell/`：Rust 托盘外壳，内嵌前端与服务，生成单 exe
- `gui/scripts/`：构建、车站数据抓取、图标生成与 exe 发布脚本
- `gui/data/stations.json`：内置全国车站数据
- `interline-discovery-explained.html`：中转站搜索算法与请求量说明页
- `browser-extension/12306-booking-helper/`：浏览器扩展（配合「直达余票」：点行尾 12306 后自动点该车次「预订」，直达乘客信息页；安装见该目录 README）

## 构建

```powershell
cd gui
npm install
node scripts/build.mjs all
cargo build --release --manifest-path shell/Cargo.toml
node scripts/publish-exe.mjs
```

输出文件：`dist/12306-gui.exe`。

## 说明

- 仅在本地查询 12306 公开数据，不存储账号信息。
- 请合理控制查询频率；中转页的“搜索更多中转站”已刻意放慢请求节奏以避免触发 12306 风控。
- 原 MCP 版本源码已移除；本项目基于原 `12306-mcp`（MIT License）改造，许可证见 `LICENSE`。
