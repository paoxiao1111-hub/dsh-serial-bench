# dsh-serial-bench v0.6.0

First public release. An AI-native serial workbench for DeepSeek Harness: one serial port shared by the human panel and the agent, with a visible execution trail.

## Highlights

- **One port, two operators** — the port lives in the DSH host; the panel and the `serial_*` tools read/write the same connection and frame buffer.
- **Execution rail** — every agent send/wait/assert becomes a card with intent, bytes, wait condition, latency and verdict; failures keep their context.
- **`serial_context`** — the agent can re-read the parsed device state and the most recent command (including commands *you* typed), so it stops acting on stale assumptions.
- **Safety interlocks** — danger-pattern confirmation, serialized writes, a motion window that blocks agent chatter, and a red **emergency stop** that bypasses the queue.
- **Command discovery** — on open the host sends `help`, parses the command table and feeds Tab completion; re-run it after a reflash.
- **Panel that fits** — floating, resizable window or docked right column; terminal, execution rail, board view, settings.
- **Firmware reply parsing** — `OK STATUS`, `STOP STALL/OPEN/ABORT/TIMEOUT`, `OK RUN done`, `HOME reached` become structured device state.

## Install

### DSH Desktop

1. Download `dsh-serial-bench-0.6.0.tgz` from the assets below.
2. Open **Settings → Plugins → Add plugin** and choose the tarball. The Desktop profile is owned by the Electron app, so `dsh plugin --profile desktop ...` refuses to modify it.
3. If blocked build scripts are reported, allow `@serialport/bindings-cpp` once.
4. Restart DSH and refresh the page.

### dsh CLI profiles

```powershell
dsh plugin --profile <name> add "file:C:\path\to\dsh-serial-bench-0.6.0.tgz"
dsh plugin --profile <name> approve-builds
```

Do not install from a local directory (`install_bundle`) — it links the package without installing `serialport`.

## Requirements

- DSH 0.2.2-rc.5 (tested), Node ≥ 20, Windows 10/11 verified
- Serial driver for your adapter (CP210x / CH340 / FTDI / native USB)

## Artifact

| File | Size | SHA-256 |
| --- | --- | --- |
| `dsh-serial-bench-0.6.0.tgz` | 39,423 bytes | `9FC72DA776E0550EA3F4294E46433E7DC698EC886B95173A4494E5C5B73AEB62` |

## Known limitations

- macOS/Linux expected to work via serialport but not systematically verified.
- Command discovery depends on a `help`-like output; parsing is heuristic.
- Pin/peripheral data comes from board profiles and is labeled as a claim, not a measurement.
- `home` uses stall current or a time cap; position-critical setups should add limit switches.
- HTTP API is loopback-only by default; `allowRemote` is opt-in and risky.
