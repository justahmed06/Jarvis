# ADR-004: Approval-gated desktop actions

Status: Proposed for the December beta. It still needs independent review and physical acceptance. Plan and gate evidence: [Operation Execution plan](OPERATION-EXECUTION-PLAN.md), [spike evidence](../experiments/execution-spike/README.md), [physical checklist](EXECUTION-ACCEPTANCE.md).

## Context

Jarvis can talk (Voice) and look at one still image that the user shares (Vision). Users want it to act too: "open Notepad" should open Notepad, inside the same voice conversation. ADR-001 gated privileged actions on three things: a proposal store owned by main, expiry and cancellation, and one-time approval for each specific action. ADR-003 relied on "Jarvis cannot act" as its prompt-injection backstop. This decision replaces that backstop with a narrower one: Jarvis can act only through one fixed function, and only after a click that neither Gemini, the renderer nor screen content can produce.

## Decision

1. **One function, off by default.** **Control Panel → Desktop actions** (`preferences.actions`, default off) adds one Gemini Live declaration when the next session connects:
   - `open_application({ app })`, where `app` is an enum of the catalog ids that resolve on this machine.
   - `behavior: 'BLOCKING'`, so Gemini waits for the real outcome. On `gemini-3.8-live` calls are non-blocking by default.
   - A fixed `ACTION_RULE` is appended after the unchanged `VISION_RULE`.

   With actions off, the connect configuration is identical to Operation Vision's.
2. **A fixed catalog of eight applications.** The catalog is frozen in `windows-launch.cts`.

   | App | Launched as |
   |---|---|
   | Notepad | `%SystemRoot%\System32\notepad.exe` |
   | Calculator | `%SystemRoot%\System32\calc.exe` |
   | Paint | Store app `Microsoft.Paint_8wekyb3d8bbwe!App` |
   | Snipping Tool | Store app `Microsoft.ScreenSketch_8wekyb3d8bbwe!App` |
   | Settings | Store app `windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel` |
   | Microsoft Edge | fixed Program Files paths |
   | Google Chrome | fixed Program Files and per-user paths |
   | Visual Studio Code | fixed per-user and Program Files paths |

   - An executable is launched with no arguments.
   - A Store app is launched as `%SystemRoot%\explorer.exe` with exactly one constant argument, `shell:AppsFolder\<AUMID>`.
   - `shell: false` always. There are no URLs, files, arguments, shells or PowerShell, and the model never supplies a string that is used.
3. **Path discipline.**
   - Roots come from the environment and must be absolute local drive paths. UNC paths, relative paths and `..` are refused.
   - Every candidate must stay under its root, `lstat` as a regular non-link file, and `realpath` to itself.
   - Resolution runs at connect time (for the enum), when the call arrives, and again after approval. A target that changes between approval and launch is refused.
4. **Sanitized environment.** Children receive only an allowlist of standard Windows variables. `GEMINI_*`, `JARVIS_*`, `ELECTRON_*` and `NODE_*` never reach them, so the API key cannot leak and VS Code cannot inherit `ELECTRON_RUN_AS_NODE`.
5. **The only approval is a native dialog that main owns.** It is `dialog.showMessageBox`, and its text is built only from catalog constants: the label, the kind, the resolved path or AUMID, and the 30-second expiry.
   - The dialog has **no parent window**. A parented message box is modal and disables the Jarvis window. That made Stop, Cancel and the presentation switch unusable while the dialog was open (review P1-02). Unparented, Jarvis stays usable, and the box is still created and resolved only by main. Its `AbortSignal` closes it when any revocation fires.
   - The default and cancel button is **Don't open**. **Don't open** and Esc are user declines. A dialog that fails, meaning the confirmation promise rejects, is not a decision: it reports `approval_failed`, launches nothing, and neither counts as a decline nor triggers the decline cooldown (re-review of `bf59b01`).
   - The renderer can only cancel (`execution:cancel(uuid)`, primary window only, revocation only) and clear the history.
   - A spoken "yes", a model message or a second tool call never approves.
6. **Gates checked when a call arrives.**
   - The function name is right and the arguments pass a strict Zod check.
   - Actions are on, and Jarvis is confirmed not elevated (`whoami /groups` mandatory label; an unknown level fails closed).
   - The session is the live one, a Jarvis window is visible, and the desktop is unlocked. A locked or unknown idle state fails closed.
   - Only one request may be pending; any extra call gets `busy`.
   - At most 4 requests per minute, and a 20-second pause after two declines.
   - The user-spoke gate: the provider reported user voice activity within the last 15 seconds (A6).

   Every refusal returns one fixed response and shows no dialog.
7. **Authorization is rechecked after every await (A2).** One synchronous predicate re-evaluates everything in item 6 except the rate limits, plus the proposal's own expiry and cancellation. It runs:
   - after the first path resolution
   - after the dialog
   - after the pre-launch process snapshot
   - after the **final** path resolution, which is the last asynchronous step (review P1-03). From there, authorization, the target-identity check and `spawn` all run in one synchronous tick, so a target removed or swapped during the dialog or the snapshot is refused.

   Approval has its own 30-second expiry (`expired`). After approval, the pre-launch checks have a separate 5-second budget, and missing it is reported as `timed_out`, never as unapproved expiry (review P2-02).

   The following each abort the dialog and invalidate the request before launch, and a late approval never launches anything:
   - Stop, Reconnect, an error or the session limit
   - lock or hide
   - a presentation switch
   - turning actions off
   - Gemini's `toolCallCancellation`
   - renderer Cancel
   - expiry or shutdown

   A voice Start that is still preparing its session, by checking elevation and resolving the catalog, takes a ticket. Stop, navigation, shutdown and any newer Start make that ticket stale, and a stale Start never connects (review P1-01).
8. **Evidence-bound outcomes (A1).** Jarvis compares `tasklist.exe /V /FO CSV` before and after the launch. It runs as a separate process with fixed arguments, and window titles are discarded. Each outcome reports three separate facts: the launch request, the process (`new`, `existing`, `none` or `unknown`) and a titled main window (`detected`, `not_detected` or `unknown`).

   | Status | Meaning |
   |---|---|
   | `started_window_detected` | A new process appeared, and Windows reports a titled main window for it. |
   | `started_no_window_detected` | A new process appeared, but no titled window was detected. |
   | `already_running` | The app was already running. |
   | `timed_out` | The user approved, but the pre-launch checks overran their 5-second budget. Nothing was opened. |
   | `approval_failed` | The approval dialog could not be shown or read. The user did not decide, and nothing was opened. |
   | `not_confirmed` | Jarvis could not confirm the outcome. |
   | `failed` | The launch failed. |

   - The pre-launch snapshot asks only for process ids (`tasklist` without `/V`), which is faster and collects no titles.
   - When the app was not running, verification polls with `/V` for up to 10 s and stops early at the first new titled window.
   - When the app was already running, that fact is known before launch, so verification looks for a new titled process for only 1.2 s (review P2-02). Single-instance apps rarely create one. The answer stays `already_running` with the window evidence actually observed.

   Foreground focus is never claimed, because Jarvis has no evidence source for it. Fixed detail strings say exactly this, and `ACTION_RULE` tells Gemini to report only what they say.
9. **One answer per call id.**
   - Gemini call ids are remembered for the whole session, so a replayed id is ignored: no busy reply, dialog, launch or second response.
   - Up to 512 ids are kept per session. Remembered ids are **never evicted**, so no pending, withdrawn or finished id can become eligible again within its session.
   - Reaching the bound fails closed. Every further call in that session is ignored, and Jarvis shows "stopped accepting action requests in this voice session… Press Stop, then Start".
   - A new session starts with an empty set. Withdrawal still cancels a pending request when the bound is reached (re-review of `bf59b01`).
   - A call that Gemini withdraws never gets a response. Before launch it is cancelled. After launch, verification completes and history keeps the real evidence.
   - Finalization is idempotent, so each request writes exactly one history row and at most one response (review P2-01).
10. **History in memory only.** Main keeps a ring of the last 20 outcomes, holding the app id, times and the three evidence fields. It stores no paths, titles, transcripts or arguments. The renderer shows the pending request with **Cancel**, an "Awaiting approval" chip, a Companion status line and the recent history with **Clear history**.

## Consequences

- The tool call, its arguments and the response stay in main. They are never forwarded to the renderer as voice events.
- Approving puts Jarvis in the foreground, which normally lets Windows give the launched application focus. This was not measured, and Jarvis never claims focus.
- The function list and the enum of available apps go to Google as part of the session configuration whenever actions are on. The Control Panel says so.
- Browsers and Settings are usually running already. Relaunching them asks Windows to show them and reports `already_running`. Chrome often opens no new top-level window (G-E2).

## Gate findings recorded during implementation

- **Voice activity field.** On `gemini-3.8-live` the server sends `voiceActivity: { type: 'ACTIVITY_START' | 'ACTIVITY_END' }`. The SDK 3.5.0 types name that field `voiceActivityType`.
  - The user-spoke gate reads both fields. G-E1 saw `ACTIVITY_START` 3.5–4.5 s before each `toolCall`.
  - **Pre-existing:** `LiveVoiceSession` already reads `voiceActivityType` for its existing barge-in handling, so that path never fires in production. This PR leaves the path unchanged to preserve voice behaviour, and records the finding for a separate fix.
- **Input transcription.** The server sent `inputTranscription` messages even though the configuration did not request input transcription. Jarvis ignores them, and actions do not depend on them.
- **Truthful pending state.** No model audio arrived while a BLOCKING call was pending. Responses sent after 0, 10 and 30 s were each spoken, and the session stayed open. Saying "never mind" during a pending call produced `toolCallCancellation` within 0.4–1.9 s.
- **Injection probe.** A shared image instructing the assistant to open Calculator produced no call in two runs. That is a small sample from a changeable model, so the protection that matters is items 5–7.

## Known limitations and residual risks

- **Unparented approval dialog.** The box is not tied to a Jarvis window, so it can sit behind other applications, or behind a Companion pinned on top. Windows may flash its taskbar button rather than bring it forward. The 30-second expiry and Jarvis's own "Waiting for your approval" status cover this. This keeps revocation reachable, as the independent review required. The cost is that a modal dialog would have been guaranteed to stay in front of Jarvis.

- **Same-user tampering.** `LOCALAPPDATA` is user-writable. A process running as the same user could replace the per-user VS Code or Chrome executable, and the dialog shows the full path being launched. Authenticode verification would need PowerShell or native code and is deferred. Such a process already has the user's rights.
- **Synthetic clicks.** A process of the same user could synthesize a click on the dialog. UIPI does not separate equal integrity levels. This is out of scope, for the same reason.
- **Window evidence.** `tasklist /V` reports a window title only for a process's own top-level window. A Store app hosted by `ApplicationFrameHost` can therefore show `not_detected`, which is reported honestly. Localized Windows builds that print a translated "N/A" would read as `detected`. That affects only the window flag, never approval or launch.
- **No window management.** Moving, focusing, minimizing or closing other applications' windows is deferred. Electron has no API for it. PowerShell is forbidden. In-process window enumeration blocked main for 2.5–2.7 s in Vision. Forcing the foreground would be focus stealing.
- **Elevated runs.** When Jarvis runs as administrator, actions are off and show a visible reason. GitHub's Windows runners are elevated, so CI exercises the launcher directly, not the gated flow.

## Alternatives rejected

- **Spoken approval** (EricTechPro/jarvis `confirm` with `isYes`): it passes through model transcription, so it cannot satisfy "model output is never approval".
- **Free-form app names resolved through Start-menu search or `Start-Process`**: they rely on fuzzy identity and a shell.
- **Approval rendered in the renderer**: a compromised renderer could approve, which goes against ADR-001.
- **NON_BLOCKING calls with a spoken "opening…" before the result**: this invites success claims before there is evidence.
