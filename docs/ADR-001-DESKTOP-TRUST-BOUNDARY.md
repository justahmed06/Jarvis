# ADR 001 · Windows desktop trust boundary

The voice feasibility harness extends the isolated shell with a session-scoped microphone grant and narrow audio IPC. The [voice test decision and acceptance checklist](GEMINI_LIVE_FEASIBILITY.md) records the conditions for that extension. The original shell decision follows.

**Accepted for the desktop foundation.** The approved scope is J02-01 in the Phase 0 discovery report.

Electron 45 runs a local React entry point with renderer sandboxing, context isolation, Node integration disabled and an in-memory session partition. Main serves only the generated HTML, JavaScript and CSS over a private app scheme with a restrictive CSP. The window denies permission checks and requests, display capture, navigation and popups. Main owns the provider status and validates the sender window, top frame, exact URL and empty argument list on every IPC request. The preload bridge exposes the status read operation alone.

Amended by [ADR-003](ADR-003-SCREEN-AWARENESS.md): main may capture one user-selected screen or window still on explicit request. The renderer's display-capture handler still denies every request.

Use an independent renderer entry to keep the browser prototype available through its existing commands. The desktop entry starts no Express listener and loads no SDK, remote assets or credentials. Reuse the existing task and note contracts in a future increment through a main-owned proposal store with expiry, cancellation and one-time action-specific approvals. Privileged desktop actions are gated on that implementation and its acceptance tests. *Update:* [ADR-004](ADR-004-DESKTOP-ACTIONS.md) implements this gate for one action, opening a catalog application. Main owns the proposal, its expiry and cancellation, and the native approval dialog. The renderer can only cancel.

Zod is pinned to 4.6.7. Version 4.6.6 patched the reported production advisory. The migration keeps the existing plan structure and arbitrary JSON argument values, retains per-tool parsing, and reads errors through the v4 issue API. The production audit runs on Windows CI. The separate Vitest toolchain advisories from discovery require their own compatibility work. [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) · [Zod migration](https://zod.dev/v4/changelog)

The first CI path builds both entry points and launches the desktop smoke. A Jarvis installer, signing, packaging payload inspection and an installed acceptance run follow after the desktop capabilities are integrated. The discovery report records the separate Forge/Squirrel fixture result.
