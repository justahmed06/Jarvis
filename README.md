# JARVIS — Your intelligent desktop companion

Jarvis is a Windows-first desktop intelligence platform. Today you can speak with Gemini Live, interrupt a reply and continue the same conversation. The roadmap adds a floating companion, contextual intelligence and supervised desktop actions.

## Run the Windows application

Use Windows x64 and Node.js 24.13 or a compatible newer Node 24 release. From the checkout, run `npm.cmd ci`. For a new setup, copy `.env.example` to an ignored `.env` and set `GEMINI_LIVE_API_KEY` locally. The desktop also supports the existing `GEMINI_API_KEY`. To use an existing configuration file from a worktree, launch from PowerShell:

```powershell
$env:JARVIS_DESKTOP_ENV_FILE = 'D:\Jarvis\.env'
npm.cmd run desktop
```

Start grants microphone access and streams audio to Google. Use Mute to pause transmission, Interrupt playback to cut off a reply, and Stop to release the microphone. Reconnect begins a new conversation after disconnection or the eight-minute local deadline. The model defaults to `gemini-3.8-live`, the voice to Charon. The voice guide covers alternatives, personality and physical acceptance. [Voice setup and test](docs/GEMINI_LIVE_FEASIBILITY.md)

## Architecture and privacy

Electron main owns credentials, provider transport and permission decisions. A sandboxed React renderer handles local audio through Web Audio and a capture worklet. A narrow preload validates the communication boundary together with sender checks in main. The desktop loads bundled assets and starts without the legacy HTTP service. Desktop actions are off by default. Turn on **Control Panel → Desktop actions** and Jarvis can offer to open one of eight fixed applications when you ask out loud: Notepad, Calculator, Paint, Snipping Tool, Settings, Edge, Chrome or VS Code. Every launch needs your click in a Windows dialog. No arguments, files, links or shells are ever used, and Jarvis reports only what Windows confirms. [Desktop actions](docs/ADR-004-DESKTOP-ACTIONS.md) Screen context is opt-in per request: choose a screen or window under **Live Context → Share screen**, review the preview and press **Share with Gemini** to add one still image to the current conversation. Jarvis never captures in the background or stores screenshots. Clear removes Jarvis's local copy only; it does not erase what Gemini received, so use Stop or Reconnect for a fresh context. [Screen awareness](docs/ADR-003-SCREEN-AWARENESS.md) Jarvis keeps raw conversation audio in memory during the session. Provider-side handling is governed by the Google account and service terms. [Trust boundary](docs/ADR-001-DESKTOP-TRUST-BOUNDARY.md)

The browser prototype uses React, Vite, Express, Zod and the Google Gen AI SDK for screenshot planning and in-memory tasks and notes. It has separate setup, approval and network exposure considerations. [Browser workflow](docs/BROWSER_WORKFLOW.md)

## Verification and roadmap

Windows CI uses a clean dependency install and runs the following checks. The smoke test opens the actual application. Physical acceptance separately covers speakers, microphone, recall and barge-in. [Windows checks](.github/workflows/windows.yml)

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run build:desktop
npm.cmd run test:desktop
npm.cmd audit --omit=dev --audit-level=high
```

The December beta sequence is shared session and window lifecycle, Command Center and Companion layouts, then settings and hardware acceptance. A distributable installer, actions beyond opening catalog applications, and additional intelligence providers require their own implementation and verification.

Jarvis began at MLH Hack Day at SZABIST Karachi in November 2026. Google Antigravity and Claude/Gemini coding assistants supported development of the original browser prototype.

## License and credits

Copyright © 2026 Muhammad Ahmed Nasir. Jarvis-owned code and documentation are licensed under GNU Affero General Public License version 3 only. Third-party components retain their own terms. [License](LICENSE) · [Upstream notices and design references](THIRD_PARTY_NOTICES.md)
