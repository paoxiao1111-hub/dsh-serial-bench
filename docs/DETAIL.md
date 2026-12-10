# Serial Bench（dsh-serial-bench）

AI 原生的串口调试工作台插件，给 DeepSeek Harness（DSH）用。

## 它解决什么

传统流程里，串口助手和 AI 各开一个程序，谁先打开 COM 口谁独占，交接靠复制粘贴。
Serial Bench 把串口收进 DSH 宿主进程：**一个连接、一份收发缓冲**，人类面板与 `serial_*` 工具读同一份数据；
AI 的每次发送、等待、断言都进入**执行轨**，人类手动操作也会被记录，AI 可以随时用 `serial_context` 重新读取设备状态。

## 功能

| 类别 | 能力 |
| --- | --- |
| 连接 | COM 枚举、波特率/数据位/校验/停止位、热插拔后重开、占用提示 |
| 终端 | RX/人工 TX/AI TX/系统事件四色时间线、毫秒时间戳、HEX、`\r\n` 开关、清屏、导出 txt |
| AI 工具 | `serial_ports/open/close/status/context/write/read/expect/command/profile`，每次调用记入执行轨 |
| 执行轨 | 意图、发送字节、等待条件、命中/超时、耗时、失败现场 |
| 设备上下文 | 解析 `OK STATUS`、`STOP STALL/OPEN/ABORT/TIMEOUT`、`OK RUN done` 等回报，记录最近一条命令及其来源 |
| 命令发现 | 打开串口自动发 `help` 解析命令表，Tab 补全；也可手动「识别命令」 |
| 烧录 | 面板「烧录」按钮或 `serial_flash`：插件让出串口 → `pio run -t upload` → 自动按原参数重开，输出进面板 |
| 安全 | 危险命令正则确认、写队列防字节交错、运动窗口防 AI 插话、**紧急停止**按钮 |
| 界面 | 浮窗（可拖动、可缩放）与停靠右栏两种形态、状态胶囊、设备模式/电流标签 |
| 档案 | 板卡/台架 JSON：MCU、引脚、UART、命令表；板级视图明确区分“档案声明”与“实测” |

## 安装

**DSH 桌面端**：

1. 从 Releases 下载 `dsh-serial-bench-0.7.4.tgz`；
2. **设置 → 插件 → 添加插件**，选择 tgz（桌面 profile 由 Electron 管理，`dsh plugin --profile desktop` 会被拒绝）；
3. 若提示构建脚本被拦截，放行 `@serialport/bindings-cpp`；
4. 重启 DSH 并刷新页面。

**dsh CLI（网页版/自定义 profile）**：

```powershell
dsh plugin --profile <name> add "file:C:\path\to\dsh-serial-bench-0.7.4.tgz"
dsh plugin --profile <name> approve-builds
```

不要用本地目录 `install_bundle` 安装：它是 pnpm link，不会安装 `serialport` 依赖，串口会不可用。

## 安全说明

- HTTP 接口 `/dsh-serial-bench/api/*` 只接受本机回环 + 同源请求，默认拒绝局域网访问（配置 `allowRemote` 可显式打开，风险自负）。
- AI 默认对危险命令（`erase/flash/esptool/...`）等待人工确认；被拒绝时不会重试。
- 面板内的「■ 急停」绕过写队列立即发送 `stop`，并清空待确认请求。
- 串口可能驱动电机、继电器等执行器。测试时请让行程留出余量，并准备物理断电手段。

## 限制

- 主要在 Windows 10/11 + DSH 0.2.2-rc.5 上实测；macOS/Linux 理论可用（serialport 跨平台），未系统验证。
- 串口只能证明线上字节、方向与时间；引脚/外设/屏幕内容来自板卡档案，属于声明或推断。
- 命令自动发现依赖固件有 `help` 类输出；解析是启发式的，失败会回落到档案/内置命令。
- 没有位置反馈的执行器，`home` 依赖电流堵转或时间上限；建议加硬件限位开关。

## English summary

Serial Bench keeps one serial port inside the DSH host, shared by the human panel and the agent tools.
Every agent send/wait/assert becomes a card on an execution rail; the agent can re-read device state with
`serial_context`; dangerous writes need confirmation; an emergency-stop button bypasses the write queue.
The connector only allows loopback/same-origin HTTP calls by default.
