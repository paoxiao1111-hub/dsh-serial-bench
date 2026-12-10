# Serial Bench（DSH 串口调试台）

**AI 原生串口工作台：一个串口、两个人用、一条看得见的调试轨迹。**

[English](README.md) · [插件详情](docs/DETAIL.md) · MIT

Serial Bench 把串口收进 **DSH 宿主进程**：人类面板和 AI 的 `serial_*` 工具读写**同一个连接、同一份帧缓冲**——不用再"先关掉串口助手，AI 才能打开 COM 口"。AI 的每次发送、等待、断言都会变成**执行轨**上的一张卡（意图 → 发出的字节 → 等待条件 → 结果 → 耗时）；AI 随时可以用 `serial_context` 重新读取设备状态，**包括你手动敲的命令**。

![Serial Bench 布局示意](docs/preview.svg)

## 和现有插件的差异

| 能力 | 本项目 | [dsh-serial-console](https://github.com/InfinitePersistence/dsh-serial-console) | [dsh-console](https://github.com/chenxiaojie1009/dsh-console) | [dsh-serial](https://github.com/Canye-zdm/dsh-serial) | [dsh-serial-monitor](https://github.com/xiaijianghe/dsh-serial-monitor) |
|---|---|---|---|---|---|
| 人机共享同一个串口 | ✅ | ✅ | ✅ | ✅ | ✅ |
| 执行轨（每步意图/字节/耗时/结论） | ✅ | ❌ | 部分（命令注释） | ❌ | ❌ |
| AI 重新读取人类操作（`serial_context`） | ✅ | ❌ | ❌ | ❌ | ❌ |
| 急停 / 写队列 / 运动防插话 | ✅ | ❌ | 暂停按钮 | ❌ | ❌ |
| 命令自动发现 + Tab 补全 | ✅ | ❌ | 厂商命令参考 | ❌ | 部分 |
| 停靠右栏 / 浮窗 / 缩放 | ✅ | ❌ | ❌ | ❌ | 浮窗 |
| 固件回报解析（STATUS/STOP/HOME） | ✅ | ❌ | ❌ | ❌ | ❌ |
| 板卡档案（引脚/UART/推断标注） | ✅ | ❌ | ❌ | ❌ | ❌ |
| SSH | ❌ | ❌ | ✅ | ❌ | ❌ |

> 定位有意收窄：本项目是**嵌入式固件调试台**，不是 SSH 客户端或交换机 Console。交换机场景 dsh-console 更合适；需要 DSH 之外的 MCP 串口，选 serial-mcp-server。

## 安装

环境：DSH 桌面端/网页版 **0.2.2-rc.5** 实测，Node ≥ 20，串口驱动（CP210x/CH340/FTDI），Windows 10/11 已验证。

### DSH 桌面端

1. 从 [Releases](https://github.com/paoxiao1111-hub/dsh-serial-bench/releases) 下载 `dsh-serial-bench-0.7.4.tgz`；
2. 打开 **设置 → 插件 → 添加插件**，选择这个 tgz。
   桌面端的 profile 由 Electron 独占管理，`dsh plugin --profile desktop ...` 会被拒绝；
3. 如果安装器提示构建脚本被拦截，放行一次 `@serialport/bindings-cpp`（它自带预编译二进制，脚本只是兜底）；
4. 重启 DSH，再刷新页面。

### dsh CLI（网页版/自定义 profile）

```powershell
dsh plugin --profile <name> add "file:C:\path\to\dsh-serial-bench-0.7.4.tgz"
dsh plugin --profile <name> approve-builds
```

**不要**用本地目录 `install_bundle` 安装：它对目录是 pnpm link，不会安装 `serialport` 依赖，串口打不开。

从源码构建：

```powershell
npm pack
# 然后用上面的方式安装生成的 tgz
```


## AI 工具

| 工具 | 用途 |
| --- | --- |
| `serial_ports` | 枚举端口（VID/PID/厂商） |
| `serial_open` / `serial_close` | 打开/关闭共享串口 |
| `serial_status` | 连接、帧数、设备状态、最近命令 |
| `serial_context` | **设备状态 + 最近帧 + 人类命令**，动手前先读 |
| `serial_write` | AI 发送；危险命令可能等待人工确认 |
| `serial_read` | 增量读取 RX（文本 + HEX + 时间戳） |
| `serial_expect` | 等正则命中，返回命中内容与耗时 |
| `serial_command` | 写 + 可选等待，一张执行轨卡 |
| `serial_flash` | 原地烧录 PlatformIO 工程（让出串口 → upload → 自动重开） |
| `serial_profile` | 当前板卡档案 |
| `serial_debug_begin` / `serial_debug_end` | 把一组动作归入一个调试回合 |

## 面板快捷键

`Tab` 命令补全 · `↑`/`↓` 历史命令 · `Ctrl+L` 清屏 · `Enter` 发送 · `Esc` 最小化 · `■` 急停 · `⇥` 停靠/浮窗 · 拖标题栏移动 · 拖右/下边缘缩放。

## 安全与限制

- HTTP 接口默认只接受**本机回环 + 同源**请求（`allowRemote: false`），不要随意放开。
- 串口可能驱动电机、继电器；请使用急停、留出行程余量，并保证有物理断电手段。
- 串口只能证明字节、方向、时间；引脚与外设来自板卡档案，标注为声明/推断，不是实测。
- 无位置反馈的 `home` 依赖堵转电流或时间上限；关键场景请加限位开关。
- Windows 实测；macOS/Linux 依赖 serialport 理论可用，未系统验证。
- 命令自动发现依赖固件 `help` 类输出，解析是启发式的。

## 开发

无构建步骤：`lib/index.js`（宿主 ESM）+ `lib/client.js`（浏览器模块）。唯一原生依赖是 `serialport`。
`npm pack` 出 tgz；`node --check lib/index.js lib/client.js` 做语法检查；`node test/harness.mjs` 可在无 DSH 环境跑宿主工具冒烟。

## 许可

MIT。与 DeepSeek 官方无关；DeepSeek Harness / DSH 归其各自所有者。
