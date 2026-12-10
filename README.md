# Serial Bench for DeepSeek Harness

**An AI-native serial workbench: one port, two operators, a visible debug trail.**

[中文说明](README.zh-CN.md) · [Plugin details](docs/DETAIL.md) · MIT

Serial Bench moves the serial port **inside the DSH host**. The human panel and the agent's `serial_*` tools read and write the *same* connection and the *same* frame buffer — no more "close your serial assistant so the AI can open the port". Every agent action becomes a card on an **execution rail** (intent → bytes sent → wait condition → result → latency), and the agent can re-read the live device state at any time with `serial_context`, including commands **you** typed manually.

![Serial Bench layout schematic](docs/preview.svg)

## Why another serial plugin

- **Shared ownership instead of hand-off.** The port lives in the DSH host process. Refresh the page, minimize the panel, even close it — the port stays open and the buffer keeps filling.
- **The agent can see what *you* did.** The host parses firmware replies (`OK STATUS`, `STOP STALL`, `OK RUN done`, `HOME reached`) and keeps the last command with its source (`human` / `ai`). `serial_context` returns it before the agent acts.
- **Safety interlocks for real hardware.** Dangerous writes wait for confirmation, writes are queued (no interleaved bytes), the agent is blocked from talking over a timed motion, and a red **emergency stop** bypasses everything to send `stop`.
- **Panel that fits the workflow.** Floating, resizable window or docked right-hand column; four tabs: Terminal, Execution rail, Board, Settings. Tab completion, ↑/↓ history, Ctrl+L, export.
- **Command discovery, not hard-coded tables.** On open, the host sends `help`, parses the returned command table, and feeds it to Tab completion; a "discover commands" button re-runs it after a reflash.
- **Flash without closing the bench.** One click (or `serial_flash`) releases the port, runs `pio run -t upload`, streams the build/flash output into the panel, then reopens the port with the same settings.

## Comparison (as of December 2026)

| Capability | Serial Bench | [dsh-serial-console](https://github.com/InfinitePersistence/dsh-serial-console) | [dsh-console](https://github.com/chenxiaojie1009/dsh-console) | [dsh-serial](https://github.com/Canye-zdm/dsh-serial) | [dsh-serial-monitor](https://github.com/xiaijianghe/dsh-serial-monitor) |
|---|---|---|---|---|---|
| One port shared by human + agent | ✅ | ✅ | ✅ | ✅ | ✅ |
| Execution rail (per-action intent/bytes/latency/verdict) | ✅ | ❌ | Partial (command notes) | ❌ | ❌ |
| Agent re-reads human actions (`serial_context`) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Emergency stop / write queue / motion interlock | ✅ | ❌ | Pause button | ❌ | ❌ |
| Command auto-discovery + Tab completion | ✅ | ❌ | Vendor command reference | ❌ | Partial |
| Dockable right column / floating window / resize | ✅ | ❌ | ❌ | ❌ | Floating |
| Firmware reply parsing (STATUS/STOP/HOME) | ✅ | ❌ | ❌ | ❌ | ❌ |
| SSH | ❌ | ❌ | ✅ | ❌ | ❌ |
| Board profile (pins / UART / inference labels) | ✅ | ❌ | ❌ | ❌ | ❌ |

> Scope is intentional: Serial Bench is an **embedded firmware debugging bench**, not an SSH client or a switch console. dsh-console is a better fit for switches; serial-mcp-server is a better fit if you need MCP outside DSH.

## Install

Requirements: DSH Desktop/Web **0.2.2-rc.5** tested, Node ≥ 20, a serial driver for your adapter (CP210x/CH340/FTDI), Windows 10/11 verified.

### DSH Desktop

1. Download `dsh-serial-bench-0.7.4.tgz` from [Releases](https://github.com/paoxiao1111-hub/dsh-serial-bench/releases).
2. Open **Settings → Plugins → Add plugin** and choose the tarball.
   The Desktop profile is owned by the Electron app; `dsh plugin --profile desktop ...` refuses to modify it.
3. If the installer reports blocked build scripts, allow `@serialport/bindings-cpp` once (the binary is prebuilt; the script is a fallback).
4. Restart DSH, then refresh the page.

### dsh CLI profiles (web or custom)

```powershell
dsh plugin --profile <name> add "file:C:\path\to\dsh-serial-bench-0.7.4.tgz"
dsh plugin --profile <name> approve-builds
```

Do **not** install from a local directory with `install_bundle`: it pnpm-links the package and does **not** install `serialport`, so the port will fail to open.

From source:

```powershell
npm pack
# then install the produced tgz with the method above
```


## Tools

| Tool | Purpose |
| --- | --- |
| `serial_ports` | Enumerate ports with VID/PID and manufacturer |
| `serial_open` / `serial_close` | Open/close the shared port |
| `serial_status` | Connection, counts, device state, last command |
| `serial_context` | **Device state + recent frames + human commands** — call before acting |
| `serial_write` | Agent write; danger patterns may wait for confirmation |
| `serial_read` | Incremental RX frames (text + HEX + timestamps) |
| `serial_expect` | Wait for a regex, return match and latency |
| `serial_command` | Write + optional expect in one execution-rail card |
| `serial_flash` | Flash the configured PlatformIO project in place (release → upload → reopen) |
| `serial_profile` | Active board profile |
| `serial_debug_begin` / `serial_debug_end` | Group actions into one named episode |

## Panel shortcuts

`Tab` command completion · `↑`/`↓` send history · `Ctrl+L` clear · `Enter` send · `Esc` minimize · `■` emergency stop · `⇥` dock/undock · drag title bar to move · drag right/bottom edges to resize.

## Architecture

```
DSH Host (Node)
  SerialBench service
    ├─ serialport connection (single owner)
    ├─ frame ring buffer (text + hex + timestamp + source)
    ├─ device parser (STATUS / STOP / RUN / HOME)
    ├─ write queue + motion window + confirmation queue
    └─ HTTP JSON API  /dsh-serial-bench/api/*  (loopback only)
        ├─ Web panel (terminal / execution rail / board / settings)
        └─ agent tools (serial_*)
```

No build step: `lib/index.js` (host ESM) and `lib/client.js` (browser module loaded by the DSH module loader). The only native dependency is `serialport`.

## Safety and limitations

- HTTP routes accept **loopback + same-origin only** by default (`allowRemote: false`). Keep it that way unless you understand the risk.
- The port can drive motors and relays. Use the emergency stop, keep mechanical travel margins, and keep a physical power switch within reach.
- Serial proves bytes, direction and timing. Pins, peripherals and display content come from a **board profile** and are labeled as claims/inference — not measurements.
- `home` relies on stall current or a time cap; for position-critical work add limit switches.
- Tested on Windows; macOS/Linux are expected to work via serialport but are not systematically verified.
- Command discovery depends on a `help`-like output and is heuristic.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

MIT. Not affiliated with DeepSeek. DeepSeek Harness and DSH are projects of their respective owners.
