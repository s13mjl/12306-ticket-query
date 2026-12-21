# 调试 / 验收计划（DEBUG_PLAN）

> 状态说明：GUI 主体代码（Node 本地服务 + B 紧凑表格风前端 + Rust 托盘外壳 + 构建脚本）已全部写完。
> 按你的要求，**在得到你明确允许之前暂停一切调试和运行验证**，先把需要调试的环节记录在这里。
> 得到允许后，按本文件的顺序逐项验证、修复，最后再执行「收尾与提交」。

---

## 0. 已提前跑过、但改动后需要回归的项

以下在暂停调试之前已经阶段性验证过，之后代码又有改动，调试阶段需重新构建后回归确认：

- [ ] 服务端 API：`bootstrap / stations/search / tickets / interline / route-stations / price-calendar / favorites / history / settings / monitors / data-import / stations-refresh`
  - 之前已验证通过；最后改动：settings PATCH 增加返回 `history`、无其他接口改动。
- [ ] 前端主流程：直达查询（53 趟）、日历条、行内展开经停、筛选 G、中转查询 + 展开、经停页、多日比价（图表+表格）、监控页、收藏历史页、设置弹窗、深浅色切换均可渲染且无 JS 异常。
- [ ] 实时提醒：页面打开时 `check` 命中 → 页内 toast + 标题闪烁 + 行高亮；关闭浏览器后命中 → stdout 输出 `@@NOTIFY@@`；调度器 15s 后自动检查并再次输出 `@@NOTIFY@@`。
- [ ] 外壳进程生命周期：启动后创建 `runtime.json`、HTTP 200、二次启动快速退出（单实例）、WM_CLOSE 后 shell 与 Node 子进程退出且删除 `runtime.json`。
- [ ] 车站数据：内置 3424 站可离线搜索；`POST /api/stations/refresh` 成功从 12306 拉取并写入缓存。

---

## 1. 先重新构建（未调试前不要跳过）

最后一批改动（经停表列去重、比价图表刻度取整、深色次要文字提亮、标签最小宽度、`.tablebox.flat`、WM_DESTROY 修复等）之后，最新源码尚未全部重新打包：

```powershell
cd D:\desktop\0824\Dev_Git\12306-mcp\gui
node scripts/build.mjs all
cargo build --release --manifest-path shell/Cargo.toml
node scripts/publish-exe.mjs
```

需要确认：

- [ ] `gui/build-output/web/app.js`、`gui/build-output/server.cjs` 构建无报错。
- [ ] `gui/shell` release 编译无报错、无警告（之前 `WM_DESTROY` 匹配已改为 `m if m == WM_DESTROY` 修复）。
- [ ] `dist/12306-gui.exe` 为最新构建（把 `gui-shell.exe` 复制为 `dist/12306-gui.exe`）。
- [ ] 启动调试服务时使用独立数据目录，避免污染真实 `%APPDATA%\12306-gui`：
  `APP_DATA_DIR=C:\Users\30816\AppData\Local\Temp\qwenwork\<测试目录>`。

---

## 2. 前端 UI / 交互待调试项

### 2.1 直达余票页

- [ ] 车站联想输入：中文（北京南）、拼音（beijingnan / bjn）、三字码（VNP）都能选中；下拉键盘上下 + 回车可选；清空输入后 value 置空。
- [ ] 互换按钮交换出发/到达。
- [ ] 查询栏「我的收藏」按钮：点击弹出收藏路线列表，点击任一路线一键填入出发/到达站（不自动查询）；无收藏时显示空提示；点击外部/Esc 关闭；切换标签页自动关闭（直达页与中转页均有）。
- [ ] 日期不能早于今天；今天查询只有 2 趟（12306 实际返回），明天约 53 趟，属正常数据差异。
- [ ] 查询结果表格：
  - [ ] 席别列按当前结果动态生成且顺序正确（商务座→一等座→二等座→卧铺…）。
  - [ ] 「特色」标签列不再出现文字截断/挤压（最后改动加了 `.tags{min-width:70px}`，需看 1440 与 1280 宽度截图）。
  - [ ] 每个席别价格 + 状态徽标（有/几张/无/候补）正确。
  - [ ] 行内「经停」展开/收起：加载中、失败提示、13 站时间线、停留分钟计算正确。
  - [ ] 行动作：监控（打开新建监控弹窗并预填）、收藏（写入 `favorites.trains` 并有提示）、12306 链接。
  - [ ] 筛选：车次类型多选（全部 + 2026 车次字母 X/G/T/K/D/C/S/Z/N/V/Y + 其他/复兴号/智能动车）、出发时段、精确出发/到达时段（hh:mm 起止，支持单边与跨午夜，可清除）、只看有票、严格筛选（出发/到达两个独立开关，默认都开启；只保留站点完全一致的车次，可关闭以包含同城附近车站）、席别多选（可选多个「有 XX」，任一命中即保留，可点「席别不限」清空）、关键词、排序（出发/到达/历时/最低价）。
  - [ ] 密度切换（紧凑/舒适）写入设置并即时生效。
- [ ] 7 日价格条：
  - [ ] 查询后自动加载 7 天，显示每天最低二等座价 + 状态（有票/候补/无票/无二等座/查询失败）。
  - [ ] 点击某天切换日期并重新查询；窗口在预售期边界（今天/第 15 天）时日期数量截断不报错。
- [ ] 自动刷新：
  - [ ] 默认 30 秒倒计时，到点自动静默刷新（不重复写历史）。
  - [ ] 暂停/恢复按钮生效；设置中改间隔（3–600）后倒计时按新间隔重置。
  - [ ] 自动刷新失败时保留旧结果并 toast 警告，不破坏页面。
- [ ] 导出：CSV（UTF-8 BOM、Excel 可打开）与 JSON；`showSaveFilePicker` 另存为与取消行为，非 Chromium 回退下载。

### 2.2 中转查询页

- [ ] 出发/到达/可选中转站（清空后可查询）、日期、方案数（10/20/30）、显示无座。
- [ ] 结果主表 + 展开子表（两程车次与完整席别价格表）、换乘类型（同车/同站/换站）、等待时间、总历时。
- [ ] 车次筛选、出发时段、精确出发/到达时段（hh:mm，规则同直达页）、严格筛选（出发=第一程出发站一致 / 到达=最后一程到达站一致，默认都开，可关闭包含附近车站）、关键词、排序；导出 CSV/JSON。

### 2.3 车次经停页

- [ ] 输入 G1 + 日期查询；表头「运行历时」只显示 `stop.lishi`，「到达日」显示 `arrive_day_str`，不再重复（**最后改动尚未重新构建验证**）。
- [ ] 导出 CSV；错误车次/空日期提示友好。

### 2.4 多日比价页

- [ ] 默认今天~+6 天；最多 15 天校验；开始日期早于今天/晚于结束日期提示。
- [ ] 折线图刻度取整后为整齐数值（后改动 `niceStep`，**尚未重新构建验证**），价格标签不重叠；窗口收窄时 SVG 自适应。
- [ ] 表格状态徽标、颜色；「查当日全部车次」跳转直达页并自动查询。
- [ ] 导出 CSV。

### 2.5 自动监控页

- [ ] 内联新建监控表单：站名选择、日期（最早今天最晚 +14 天）、指定车次、席别多选（不选=任意席别）、3 个触发条件（至少 1 个）。
- [ ] 从直达结果行「监控」打开预填弹窗，提交后任务写入并关闭弹窗；顶部「自动监控」数字徽标更新。
- [ ] 监控任务列表：状态（监控中/已暂停/已过期）、最近检查摘要/错误、立即检查、暂停/恢复、删除（带确认）。
- [ ] 触发记录列表 + 清空记录。
  - [ ] 首次添加静默建立基线（日志里能看到「基线」/「未命中」摘要）；之后状态变化触发。
- [ ] 三条触发条件分别验证：
  - [ ] 指定席别出现余票（`available`）
  - [ ] 无票变有票（`noneToAvailable`，优先级高于 available）
  - [ ] 出现候补（`waitlist`）
- [ ] 过期任务（date < 今天）自动停用并标记已过期；重启服务后任务与状态从 `data.json` 恢复。
- [ ] 之前 E2E 脚本里监控日期出现一次「选了明天却创建成今天」的疑点：随后手动调试脚本确认日期输入正常，需要再在完整 E2E 中复核一次。

### 2.6 收藏历史页

- [ ] 三个子标签计数正确（收藏路线/收藏车次/查询历史）。
- [ ] 添加收藏路线（表单 + 直达/中转页按钮），重查今日跳直达并自动查询；删除确认。
- [ ] 收藏车次：从直达结果收藏；查今日余票跳直达并带关键词过滤；删除。
- [ ] 历史：自动记录（直达/中转/中转站），重复路线+日期合并；重查（直达/中转分别跳转）；单条删除；清空；历史保留上限手动设置（5–1000）后多余记录即时裁掉。
- [ ] 备份：导出 JSON（收藏+历史）；导入 JSON 合并去重；坏文件/缺字段提示。

### 2.7 设置与主题

- [ ] 弹窗内保存：主题、密度、刷新间隔、历史条数、查询页自动刷新开关；校验范围错误提示；取消不生效。
- [ ] 顶栏深浅切换与设置主题保持同步；深色模式下方可读性（次要文字 `--muted` 已提亮，**尚未重新截图确认**）。
- [ ] 立即更新车站数据按钮；发送测试通知按钮（页面给出说明，外壳运行时应弹托盘气泡）。
- [ ] 数据目录、版本、今日日期展示正确。

---

## 3. 外壳（Rust exe）待调试项

- [ ] 在真实 `%APPDATA%\12306-gui` 环境双击 `dist/12306-gui.exe`（或设置 `APP_DATA_DIR` 测试）：
  - [ ] 首次运行创建 `%APPDATA%\12306-gui\app\server.cjs`、`app.ico`、`server.log`、`data.json`。
  - [ ] 自动打开默认浏览器进入 `http://127.0.0.1:<随机端口>/`，页面可正常加载（token 注入正确）。
  - [ ] 托盘图标出现（使用自定义 ico），鼠标悬停提示「12306 查票（本地服务）」；左键双击打开界面。
  - [ ] 托盘右键菜单「打开界面」「退出程序」：
    - [ ] 点「打开界面」新开/切到页面。
    - [ ] 点「退出程序」后 shell 退出、Node 子进程退出、`runtime.json` 被删除、托盘图标消失。
  - [ ] 再次双击 exe（单实例）：不启动第二个服务，只打开已有实例地址并退出，退出码 0。
  - [ ] 关闭浏览器页面后程序仍驻留托盘（启动即常驻托盘，不自动退出）。
- [ ] 系统通知：
  - [ ] 页面关闭时监控命中 → 服务打印 `@@NOTIFY@@` → 外壳弹 Windows 托盘气泡 + 系统提示音；点击气泡/气泡自动消失行为正常。
  - [ ] 设置里的「发送测试通知」同样弹气泡。
  - [ ] SSE 页面打开时命中不弹系统气泡（仅页内提醒），`@@NOTIFY@@` 不输出。
  - 备注：托盘气泡用 `Shell_NotifyIconW(NIM_MODIFY + NIF_INFO)` 实现，若 Windows 通知设置关闭需提示用户开启。
- [ ] 缺少 Node 场景：
  - [ ] 找不到 Node 20+ 时弹 MessageBox 说明 + 点确定打开 `https://nodejs.org/zh-cn/download`。
  - [ ] 测试方法：临时改 PATH/或用一台未装 Node 的环境/临时隐藏 node 路径；注意 `find_node` 还会检查 `Program Files\nodejs` 等常见路径。
  - [ ] Node 版本低于 20 同样提示（`--version` 解析主版本）。
- [ ] 异常场景：
  - [ ] Node 服务启动失败/中途退出时，托盘出现「本地服务已停止运行」气泡且外壳不崩溃；退出后可重新启动。
  - [ ] 快速连续双击 exe 不会产生两个服务进程（互斥量 + runtime.json 轮询）。
- [ ] 可选打磨（非阻塞）：
  - [x] 已通过 `gui/scripts/publish-exe.mjs` + `resedit` 在 `dist/12306-gui.exe` 中嵌入 PE 图标组（多尺寸 `app.ico`）与 VERSIONINFO（FileVersion / ProductVersion `0.1.0`，FileDescription「12306 火车票查询」，ProductName「12306 查票」）；已用 PowerShell VersionInfo 与 ExtractAssociatedIcon 验证。项目版本号已同步为 `0.1.0`。
  - [ ] 托盘图标支持 Explorer 重启（TaskbarCreated）未做，非必须。
  - [ ] 气泡/通知在静音或专注助手下的表现。

---

## 4. 数据、安全与边界验证

- [ ] 断网/12306 不可达时：服务仍能启动，内置车站表可搜索；查询给出友好中文错误；后台车站更新失败不影响使用。
- [ ] `Host` / `Origin` 校验：非本地 Host/Origin 请求返回 403；无/错 token 的 API 返回 401；`/api/events` 缺 token 拒绝。
- [ ] `GET /` 只注入当前 token 到 HTML；静态资源无需 token；`/favicon.ico` 返回 204。
- [ ] 隐私/安全复查：随机端口、仅监听 127.0.0.1、单实例、token 鉴权、无外链脚本/广告、无遥测。
- [ ] 导出/备份文件不含本地路径/敏感信息（除设置页展示的数据目录文本外）。
- [ ] 多标签页/多窗口：第二个浏览器标签打开同一 URL 时 SSE 两路连接、停止刷新/操作互不破坏；关闭其一不影响服务。
- [ ] 清理测试残留：之前调试留下一个临时测试服务（`gui` 数据目录 `12306-gui-ui3` 对应进程）和若干 Edge headless 进程，调试结束后确认结束，并删除 `gui/build-output` 中的测试截图（`ui-shot*.png`、`e2e-*.png`）。

---

## 5. 收尾（调试全部通过后才做）

- [ ] 删除 MCP 相关代码与依赖：
  - 删除根目录 `src/`（旧 MCP 源码）、`docs/` 中 MCP 文档、`Dockerfile`、`glama.json`、根 `build/` 旧产物（如存在且未被跟踪）。
  - 检查 `.github/` 是否有 MCP 专用工作流，决定删除或改为 GUI 构建。
  - 根 `package.json` 改为 GUI 项目：保留/合并 `esbuild` 开发依赖与脚本（`dev`、`build:web`、`build:server`、`build:exe`），移除 MCP 依赖（`@modelcontextprotocol/*`、`axios`、`commander`、`date-fns*`、`zod`、`run-script-os`）。
  - 决定保留 `gui/package.json` 还是把依赖/脚本统一到根 `package.json`（注意 `gui/scripts/build.mjs` 需要能解析 `esbuild`），并保持 `gui/scripts/publish-exe.mjs` 可用。
- [ ] 更新根 `README.md` 为正常简洁的 GUI 说明（简介、功能列表、运行要求 Node 20+、exe 使用、数据位置、开发构建命令、目录结构），不含广告/推广/捐赠/外链徽章。
- [ ] 根 `.gitignore` 增加 `gui/node_modules/`、`gui/build-output/`、`gui/shell/target/`、`gui/server/src/assets.generated.ts`；保留 `gui/data/stations.json` 与 `gui/shell/Cargo.lock` 入库（确认）。
- [ ] 用回收站方式删除 `mockups/`（你选择了「dist/12306-gui.exe，删 mockups」）；确认 `dist/` 已被 .gitignore 忽略但文件保留在磁盘上。
- [ ] 最终按顺序重新构建：`node gui/scripts/build.mjs all` → `cargo build --release --manifest-path gui/shell/Cargo.toml` → `node gui/scripts/publish-exe.mjs`；对最终 `dist/12306-gui.exe` 做一次快速启动/退出验证。
- [ ] `git status` 检查只提交预期文件（`git add -A` 前确认没有测试截图、临时数据、node_modules、target、exe 混入，除非你明确要求把 exe 也提交）；在 `main` 上本地提交（按你的选择不新建分支、不 push 到上游），提交信息简洁说明 GUI 改造。
- [ ] 向用户交付：`dist/12306-gui.exe` 路径、启动方式、Node 20+ 要求、数据目录、已去除 MCP 的说明。

---

## 6. 已知设计/实现备注（不是 bug，但调试时留意）

- **启动即常驻托盘**：按你最后确认，覆盖了早先「关页 30 秒自动退出」；关闭页面不退出，需托盘右键退出。查询页自动刷新在页面关闭后自然停止；监控仍由后台 Node 服务继续轮询。
- **数据全部存 `%APPDATA%\12306-gui\`**（测试时用 `APP_DATA_DIR` 覆盖）：`data.json`、`cache/stations.json`、`runtime.json`、`app/server.cjs`、`app.ico`、`server.log`。
- **不实现学生票切换**（你选择了「不做学生票」），余票查询 `purpose_codes=ADULT`。
- **监控触发语义**：首次添加静默建立基线不提醒；`available` 在从非有票变为有票（或首次基线后新出现有票）时提醒；`noneToAvailable` 仅在前态为 `none` 且现态 `available` 时提醒并优先于 `available`；`waitlist` 在首次/变化为候补时提醒；`指定车次`通过任务里 `trainCodes` 限定范围实现。余票数量≥N 张未实现（你未选）。
- **推荐测试数据**：明天（以 12306 当日为准）北京南 → 上海虹桥约 53 趟车，包含 G1/G3/G5/G547 等，方便构造监控命中；今天仅 2 趟属真实数据。
- **Node 依赖**：exe 外壳要求本机装 Node.js 20+；服务端 bundle 目标 `node20`，使用原生 `fetch`、`node:` 内置模块，无运行时 npm 依赖。
- **测试工具脚本**（临时目录 `C:\Users\30816\AppData\Local\Temp\qwenwork\`）：`cdp-shot.mjs`、`cdp-e2e.mjs`、`test-realtime.mjs`、`test-shell*.ps1` 可用于调试阶段复用；如已清理需重写。
