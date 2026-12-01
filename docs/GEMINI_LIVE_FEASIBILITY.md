# Gemini Live voice feasibility · J02-03

The Windows harness uses `gemini-3.8-live` by default. Set `GEMINI_LIVE_MODEL` locally to select a different supported audio Live model, such as `gemini-3.8-live-extended-thinking`. Gemini Developer API Live uses explicit `v1beta`. The locked Google JS SDK is 3.5.0, supports Node 22 and later, and runs in Electron 45's Node 24 main process. AI Studio now issues restricted authorization keys by default. Google rejects unrestricted standard keys. [Model](https://aistudio.google.com/docs/models/gemini-3.8-live) · [Extended Thinking](https://aistudio.google.com/docs/models/gemini-3.8-live-extended-thinking) · [SDK](https://github.com/googleapis/js-genai/blob/main/CHANGELOG.md) · [Keys](https://aistudio.google.com/docs/api-key)

Google lists free-tier Live audio input and output. The owner observed unlimited RPM and 65K TPM for both variants in the Jarvis project. Quotas apply per project and actual restrictions can change. A single authenticated `gemini-3.8-live` setup acknowledgement passed from the Windows host with the configured free-tier key. That probe closed immediately after setup and submitted no microphone audio, prompts, or other user content. Extended Thinking and speech behaviour remain unverified. The app retains one conversation per connection and ends the test 60 seconds after setup. Provider sessions have independent connection and context limits. Use only nonsensitive, nonpersonal and nonconfidential material on the unpaid service. [Pricing](https://aistudio.google.com/docs/pricing#gemini-3.8-live) · [Project quotas](https://aistudio.google.com/docs/rate-limits) · [Session limits](https://aistudio.google.com/docs/live-api/session-management) · [Unpaid service terms](https://aistudio.google.com/docs/terms#data-use-unpaid)

## Voice architecture decision

- Keep the Gemini key in main. Resolve the desktop-only `GEMINI_LIVE_API_KEY` first, then the existing `GEMINI_API_KEY`. Read the local ignored `.env` from the working directory or the path selected by `JARVIS_DESKTOP_ENV_FILE`. The browser's `GEMINI_MODEL` and `PORT` remain independent. IPC permits only a trusted top-frame sender, typed controls, and fixed-size audio frames. Screen capture and privileged actions remain denied.
- A visible Start gesture opens the provider connection. Main reports connected after Google's setup acknowledgement and allows only microphone access for that window's trusted top frame. The sandboxed capture worklet uses 40 ms frames at 16 kHz, mono PCM16 little endian, with one frame in flight to the renderer. The provider replies in 24 kHz PCM16 and the playback queue is bounded. No key, raw audio, or transcripts are written to disk by the harness. [Audio formats](https://aistudio.google.com/docs/live-api/capabilities)
- Google automatic voice activity detection drives spoken barge-in. The client clears already scheduled audio on provider interruption. **Interrupt playback** also clears local audio and discards the remainder of the current output turn. **Mute** pauses delivery and flushes input with `audioStreamEnd`; the device can remain open until **Stop**. **Stop**, timeout, disconnect, renderer loss, or closing the window releases the session and audio. An explicit new Start after failure opens a fresh conversation. [Live server events](https://aistudio.google.com/api-reference/live)

## Product Owner acceptance on the Windows laptop

In PowerShell from the Phase 2 checkout, run the following. Point the variable at your existing ignored file if it is stored elsewhere. The command supplies the file path only.

```powershell
$env:JARVIS_DESKTOP_ENV_FILE = 'D:\Jarvis\.env'
npm.cmd ci
if ($LASTEXITCODE -eq 0) { npm.cmd run desktop }
```

Use your Windows default microphone and headset output. Confirm desktop microphone access is enabled in Windows Settings if capture is denied. Each Start gives you one 60-second test window. Split the checks across sessions when needed.

1. Verify the initial screen says **Provider disconnected** and **Microphone off**. Verify Windows shows no microphone usage by Jarvis.
2. Click **Start voice test** to consent to Google receiving the test audio. Wait for **Gemini Live connected** and **Microphone on**. Say “Remember the code word cedar. Which number comes after forty-one?” Hear “forty-two.” Ask “What was the code word?” and hear “cedar” in the same session.
3. Ask “Count slowly from one to twenty.” While Gemini is speaking, say “Stop. Say forty-two.” Listen for old audio to stop promptly, then for the new reply. Check that **Barge-ins reported** increases when Gemini emits the interruption event. Repeat with **Interrupt playback**, which should silence playback immediately while leaving the conversation connected.
4. Click **Mute** and say a distinct nonsensitive phrase. Verify it produces no new reply. An answer to the pre-mute utterance can finish playing. Click **Unmute** and ask a new question. Verify audio capture resumes.
5. Click **Stop** during playback. Verify playback ends, **Provider disconnected** and **Microphone off** appear, and Windows clears the microphone usage indicator. Start again and close the window to check the same cleanup. Let a fresh session expire to check the 60-second limit.
6. Optionally disconnect the network during a session, then restore it and click **Start voice test**. A failure should end the active session and leave the controls usable. Reconnection creates a new conversation.

Record the model, setup result, audible reply and follow-up result, interruption behaviour, mute and Stop outcomes, and any redacted error. Keep the key, raw audio, and transcripts out of the acceptance record.

## Verification status

| Requirement | Automated evidence | Human evidence still needed |
|---|---|---|
| J02-03 setup, explicit microphone and bounded streaming | One real provider setup acknowledgement. Electron smoke checks idle microphone denial, worklet delivery of synthetic samples, malformed IPC, foreign window denial and unchanged display-capture denial. | Microphone grant on the laptop, real input and audible provider speech. |
| J02-03 continuity, mute, interruption and cleanup | Fixture tests cover setup, same-connection turns, mute, interruption, stale data, Stop and timeouts. PCM tests cover encoding and decoding. | Same-session recall, audible barge-in/cancellation, mute and Windows microphone cleanup. |
| J02-04 recovery | Late socket and setup timeout regressions. | Network disconnect and explicit new-session recovery. Resumption across connections remains planned. |
