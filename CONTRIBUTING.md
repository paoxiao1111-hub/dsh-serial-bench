# Contributing

Thanks for trying Serial Bench. This is a small plugin with no build step; the fastest way to contribute is to run it against real hardware and report what breaks.

## Development loop

1. Install dependencies (native `serialport` binding):
   ```powershell
   npm install
   ```
2. Syntax check:
   ```powershell
   node --check lib/index.js
   node --check lib/client.js
   ```
3. Smoke-test the host half without DSH (uses a stub context):
   ```powershell
   node test/harness.mjs
   ```
4. Pack and install into a DSH profile:
   ```powershell
   npm pack
   dsh plugin --profile desktop add "file:./dsh-serial-bench-<version>.tgz"
   dsh plugin --profile desktop approve-builds   # first install only
   ```
5. Restart DSH, refresh the page, open the panel.

The host module is loaded when DSH starts; after changing `lib/index.js` you must restart DSH. Client-only changes can be tested by refreshing the page (the running host must reference the updated generation directory).

## Code layout

| File | Responsibility |
| --- | --- |
| `lib/index.js` | Host service: serial connection, frame buffer, device parser, HTTP API, tools, prompt section |
| `lib/client.js` | Browser module: dock/floating panel, terminal, execution rail, board view, settings |
| `profiles/*.json` | Board/bench profiles (pins, UARTs, commands) |
| `test/harness.mjs` | Stub-context smoke test for the host half |

## Adding command-discovery patterns

`SerialBench.parseCommands()` currently understands:

- `commands: fwd, rev, run <pct> <ms>, ...`
- two-column help tables such as `fwd [pct]   伸出，1~100`
- JSON lines like `{"commands":[{"cmd":"run","args":"<pct> <ms>","desc":"..."}]}`

If your firmware prints something else, add a pattern plus a fixture string in the test harness and open a PR with the raw output.

## Style

- Plain JavaScript, no bundler, no TypeScript step.
- Keep the HTTP API prefix `/dsh-serial-bench/api` and the loopback guard.
- Never write directly to the serial port outside `SerialBench.write()` / `emergencyStop()`; the write queue exists to prevent interleaved bytes.
- Destructive/agent-visible behavior needs a line in README and CHANGELOG.

## Reporting bugs

Include: DSH version, OS, port + adapter, firmware command output near the failure, the exact agent tool call, and whether the panel or the agent triggered it. A screenshot of the execution rail is the most useful artifact.
