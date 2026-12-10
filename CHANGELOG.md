# Changelog

All notable changes to this project are documented here. The format follows Keep a Changelog and the project uses semantic versioning.

## [0.7.5] - 2026-12-10

### Fixed
- The motion guard now clears as soon as the firmware reports movement completion (`OK fwd/rev/run/stop`, `HOME reached`, `STOP ...`), so `pos` / `status` / the next command are no longer rejected after a short move.

## [0.7.4] - 2026-12-10

### Fixed
- Command discovery retries after the first RX frame, covering boards that are still booting (or in the bootloader) when the port opens.
- Slashes inside argument placeholders (e.g. `cms <cm/s>`) no longer produce bogus commands like `s`.

## [0.7.3] - 2026-12-09

### Changed
- Removed bench-specific profiles from the repository. The package now ships a single generic ESP32 example; private pins, firmware paths and measurements stay in the plugin data directory and never enter the public repo.

## [0.7.2] - 2026-12-09

### Added
- Profile selector in settings; the repository ships only a generic ESP32 example (`profiles/esp32.json`). Keep private bench profiles (pins, paths, measurements) in the plugin data directory, not in the repo.
- Parser handles pipe/slash grouped commands (`save|load|defaults|help`, `cur / mon on|off`, `min/max <duty>`).

## [0.7.1] - 2026-12-09

### Fixed
- Command discovery now waits ~900 ms after opening (USB CDC needs time) and retries once before giving up.
- Parser handles multi-token arguments (`home f|r`, `mon on|off`) and bare command lines.
- After flashing, if the chip stays in the bootloader (RTS hard reset ineffective on some USB-JTAG boards), the plugin issues an esptool `watchdog-reset` and waits before reopening.

## [0.7.0] - 2026-12-08

### Added
- **Flash-in-place**: a panel "烧录" button and the `serial_flash` tool release the serial port, run `pio run -t upload`, stream PlatformIO output into the panel, and reopen the port with the original settings.
- Config: `flashProjectDir`, `flashEnv`, `pioPath` (auto-detects `~/.platformio/penv/Scripts/pio.exe`), `reopenAfterFlash`.
- Non-blocking two-click confirmation for the panel button; agent calls go through the normal confirmation queue.

## [0.6.0] - 2026-12-08

First public repository skeleton.

### Added
- MIT license, bilingual README, plugin detail document, English/Chinese locale metadata and icon.
- Loopback/same-origin guard for the HTTP API (`allowRemote: false` by default).
- CI workflow (syntax check + `npm pack`), issue templates, contributing and security docs.

### Changed
- Renamed the package and plugin row to `dsh-serial-bench`; API prefix moved to `/dsh-serial-bench/api`.

## [0.5.0] - 2026-12-08

### Added
- Firmware command discovery on open: sends `help`, parses the command table (help lists, `commands:` lines, JSON), feeds Tab completion.
- "Discover commands" button to re-run discovery after a reflash.

## [0.4.4] - 2026-12-08

### Added
- Resizable floating panel: right edge, bottom edge and bottom-right corner; size persisted.

## [0.4.3] - 2026-12-08

### Fixed
- Panel is rendered through a React portal to `document.body`, so DSH chrome no longer paints above it.
- Floating panel top is clamped to 44px so the title bar never slips under the window controls.

## [0.4.0] - 2026-12-08

### Added
- Tab command completion, ↑/↓ send history, `Ctrl+L` clear, frame export to txt.
- Board profile updated with actuator bench pins and command descriptions.

## [0.3.0] - 2026-12-08

### Added
- Dock/undock toggle: docked right column with conversation padding; floating window mode.
- `serial_context` tool, firmware reply parsing, write queue, motion interlock, emergency stop endpoint.

## [0.2.0] - 2026-12-08

### Added
- Emergency stop HTTP route and panel button.
- Frame de-duplication by sequence number.

## [0.1.0] - 2026-12-05

### Added
- Initial host service, 11 `serial_*` tools, terminal panel, execution rail, board view and settings.
