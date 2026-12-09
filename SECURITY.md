# Security policy

## Reporting

Please open a private security advisory on GitHub (Security → Report a vulnerability) or email the maintainer. Do not file a public issue for:

- a way to reach the HTTP API from another host or origin,
- a way to bypass the confirmation queue or the emergency stop,
- a path traversal or command injection in the panel/API,
- anything that lets another local process control a serial port through the plugin.

Include the DSH version, OS, the exact request or tool call, and whether `allowRemote` was changed.

## Threat model

Serial Bench controls physical hardware. The default configuration assumes a single trusted local user:

- HTTP routes are bound to loopback and validate the `Host`/`Origin` headers; `allowRemote` is opt-in and should be treated as dangerous.
- AI writes can be gated by a danger-pattern confirmation queue; the decision is logged in the panel.
- Emergency stop bypasses the write queue by design.
- The plugin does not exfiltrate frames; they stay in the host ring buffer and the optional exported txt file.

Out of scope: a compromised DSH host, a malicious DSH profile, physical access to the machine, and firmware that ignores `stop`.

## Supported versions

Only the latest release receives security fixes.
