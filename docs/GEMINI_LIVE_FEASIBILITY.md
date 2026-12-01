# Gemini Live voice feasibility · J02-03

The Windows harness uses `gemini-3.8-live` by default. Set `GEMINI_LIVE_MODEL` locally to select a different supported audio Live model, such as `gemini-3.8-live-extended-thinking`. Gemini Developer API Live uses explicit `v1beta`. The locked Google JS SDK is 3.5.0, supports Node 22 and later, and runs in Electron 45's Node 24 main process. AI Studio now issues restricted authorization keys by default. Google rejects unrestricted standard keys. [Model](https://aistudio.google.com/docs/models/gemini-3.8-live) · [Extended Thinking](https://aistudio.google.com/docs/models/gemini-3.8-live-extended-thinking) · [SDK](https://github.com/googleapis/js-genai/blob/main/CHANGELOG.md) · [Keys](https://aistudio.google.com/docs/api-key)

Google lists free-tier Live audio input and output. The owner observed unlimited RPM and 65K TPM for both variants in the Jarvis project. Quotas apply per project and actual restrictions can change. A single authenticated `gemini-3.8-live` setup acknowledgement passed from the Windows host with the configured free-tier key. That probe closed immediately after setup and submitted no microphone audio or user prompts. The Product Owner later confirmed microphone input, audible Gemini responses, same-session recall, interruption detection, and restart on Windows, and reported intermittent broken speech and skipped words. Post-fix audio quality and Extended Thinking still await physical verification. The app retains one conversation per connection and ends the test 60 seconds after setup. Use only nonsensitive, nonpersonal and nonconfidential material on the unpaid service. [Pricing](https://aistudio.google.com/docs/pricing#gemini-3.8-live) · [Project quotas](https://aistudio.google.com/docs/rate-limits) · [Session limits](https://aistudio.google.com/docs/live-api/session-management) · [Unpaid service terms](https://aistudio.google.com/docs/terms#data-use-unpaid)

## Voice architecture decision

- Keep the Gemini key in main. Resolve the desktop-only `GEMINI_LIVE_API_KEY` first, then the existing `GEMINI_API_KEY`. Read the local ignored `.env` from the working directory or the path selected by `JARVIS_DESKTOP_ENV_FILE`. The browser's `GEMINI_MODEL` and `PORT` remain independent. IPC permits only a trusted top-frame sender, typed controls, and fixed-size audio frames. Screen capture and privileged actions remain denied.
- A visible Start gesture opens the provider connection. Main reports connected after Google's setup acknowledgement and allows only microphone access for that window's trusted top frame. The sandboxed capture worklet uses 40 ms frames at 16 kHz, mono PCM16 little endian, with one frame in flight to the renderer. The provider replies in 24 kHz PCM16 and the playback queue is bounded. No key, raw audio, or transcripts are written to disk by the harness. [Audio formats](https://aistudio.google.com/docs/live-api/capabilities)
- Google automatic voice activity detection drives spoken barge-in. The client clears already scheduled audio on provider interruption. **Interrupt playback** also clears local audio and discards the remainder of the current output turn. **Mute** pauses delivery and flushes input with `audioStreamEnd`; the device can remain open until **Stop**. **Stop**, timeout, disconnect, renderer loss, or closing the window releases the session and audio. An explicit new Start after failure opens a fresh conversation. [Live server events](https://aistudio.google.com/api-reference/live)

## Playback investigation

The previous scheduler applied a 15 ms lead to every chunk. A chunk arriving eight milliseconds before the previous tail inserted seven milliseconds of silence even though playback still had audio. A four-second synthetic burst also crossed the old three-second limit and cleared nearly three seconds of scheduled samples. Both defects reproduce from client timing alone. The PCM tests confirm signed little-endian conversion, and Google documents 16 kHz input and 24 kHz output. There is no evidence of an endian or sample labeling error. Previously each 24 kHz buffer also played through the 16 kHz capture context. A dedicated 24 kHz output context now plays those buffers at their source rate. [Gemini audio formats](https://aistudio.google.com/docs/live-api/capabilities#audio-formats)

Playback starts with 45 ms of lead. Subsequent chunks start at the queued tail. A real in-turn gap triggers recovery with the same short lead and increments the underrun count. The six-second safety cap limits already queued speech and does not delay the start of playback. At the cap, the app preserves the queued prefix, reports an overflow, and discards the rest of that output turn. Intentional interruption clears immediately. Provider barge-ins, playback underruns, peak queue length, overflow and dropped chunks, and capture-worklet dropped frames are visible as counts or timing totals in **Audio diagnostics**. The underrun count describes when the next chunk missed its playback deadline. It cannot distinguish network jitter from a renderer stall or provider delay. Diagnostic data stays in memory.

## Proposed alternative · GPT-Live-1.1

OpenAI documents `gpt-live-1.1` as a full-duplex multilingual voice model. It recommends WebRTC. The documented primary WebSocket path is a closer fit for the current Electron main-process boundary. Use `/v1/live/sessions` with a trusted bearer key, wait for `session.started`, and send and receive mono PCM16 at 24 kHz. Gemini capture currently produces 16 kHz frames, so the OpenAI adapter would need to request 24 kHz capture or resample input. OpenAI's Live WebSocket audio deltas have no timestamps or end-of-spoken-response event. Its mute and interruption behaviour needs a dedicated trial before adoption. OpenAI lists $0.05 per active minute and $0.02 per WebRTC standby minute, with separate backend model and tool charges. [Model and pricing](https://developers.openai.com/api/docs/models/gpt-live-1.1) · [GPT-Live WebSockets](https://developers.openai.com/api/docs/guides/voice-websockets) · [Session events](https://developers.openai.com/api/docs/guides/live-conversations)

For a later trial, extract a main-process adapter around connection setup and close, audio format and input writes, input mute, and normalized events for ready, audio, playback invalidation and sanitized errors. Make a spoken-turn boundary optional because the wire protocols differ. Keep provider credentials, session payloads and transport-specific cancellation inside the adapter. Reuse consent, window lifecycle, playback and diagnostics. The current injected Gemini connection is a test seam with Gemini SDK types. It does not yet justify a provider registry, fallback, or a second dependency. This PR contains only the design proposal.

## Product Owner acceptance on the Windows laptop

In PowerShell from the Phase 2 checkout, run the following. Point the variable at your existing ignored file if it is stored elsewhere. The command supplies the file path only.

```powershell
$env:JARVIS_DESKTOP_ENV_FILE = 'D:\Jarvis\.env'
npm.cmd ci
if ($LASTEXITCODE -eq 0) { npm.cmd run desktop }
```

Use your Windows default microphone and headset output. Confirm desktop microphone access is enabled in Windows Settings if capture is denied. Each Start gives you one 60-second test window. Split the checks across sessions when needed.

For the playback regression, expand **Audio diagnostics**, ask “Say the numbers one to twelve clearly in order,” and repeat three times with the same devices. Listen for every number and for clicks or gaps. Repeat the next barge-in and **Interrupt playback** checks while speech is audible. If speech breaks up, record the approximate time and any change in underruns, longest gap, peak queued audio, overflows, dropped chunks, microphone drops, or barge-ins. Keep the test to nonsensitive phrases and report the counts and device type without recordings or transcripts.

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
| J02-03 setup, explicit microphone and bounded streaming | One real provider setup acknowledgement. Electron smoke checks idle microphone denial, worklet delivery of synthetic samples, malformed IPC, foreign window denial and display-capture denial. | Repeat audible speech and verify playback quality after the scheduling fix. |
| J02-03 continuity, mute, interruption and cleanup | Fixtures cover session continuity, mute, interruption, stale data, Stop and timeouts. PCM tests cover conversion and timeline tests cover jitter, bursts, underruns and the queue limit. | Repeat same-session recall, audible barge-in/cancellation, mute and Windows microphone cleanup. |
| J02-04 recovery | Late socket and setup timeout regressions. | Network disconnect and explicit new-session recovery. Resumption across connections remains planned. |
