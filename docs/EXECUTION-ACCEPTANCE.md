# Operation Execution physical acceptance

Run this on the HP EliteBook 840 G9 with speakers and a microphone, from a build of the PR branch. It takes about 20 minutes. For each step, record the status Jarvis speaks and the time from your approval click to the answer. Do not record personal content, window titles or screenshots of other applications.

**HOLD** pending the independent findings and owner checks below. Results distinguish native tests from spoken acceptance.

| # | Step | Expected | Result |
|---|---|---|---|
| 1 | Actions **off** (the default). Start and say "open Notepad". | No dialog. Gemini answers in words only. | Offline pass. No declaration or proposal on injected call. |
| 2 | Control Panel → Desktop actions **on**. Note the message "This takes effect when you next press Start". Press Stop, then Start. | No error. The Live Context card shows "Desktop actions". | Disposable settings save and reconnect passed. Eight IDs declared. |
| 3 | Say "open Notepad" and approve. | The dialog names Notepad and its full path, and **Don't open** is the default. Jarvis says it started and a window was detected, and does not claim the window is in front. | Native pass, 1142 ms. Speech pending. |
| 4–10 | Repeat for Calculator, Paint, Snipping Tool, Settings, Edge, Chrome and VS Code. | Each spoken status matches the history entry. Apps that were already running are reported as already running. | All seven produced native outcomes. See table below. Speech pending. |
| 11 | Ask for an app and press **Don't open** (or Esc). | Nothing opens, and Jarvis says you declined. | Automated decline passed. Actual prompts returned Open or expired. Esc unverified. |
| 12 | Ask, then say "never mind" while the dialog is open. | The dialog closes and nothing opens. | Injected cancellation passed with no launch. One 290 ms abort. Live withdrawal pending. |
| 13 | Ask, then wait 30 s. | The dialog closes, nothing opens, and Jarvis says the request expired. | Native pass. First expiry 30082 ms, zero launches. |
| 14 | Ask, then press **Stop** in Jarvis while the dialog is open. | The dialog closes and nothing opens. | IPC cancelled, 66 ms abort. Physical Stop blocked by modal. |
| 15 | Ask, then switch to Companion while the dialog is open. | The dialog closes and nothing opens. | IPC switch cancelled, 120 ms abort. Physical switch blocked by modal. |
| 16 | Ask, then lock Windows (Win+L) while the dialog is open. Unlock. | The dialog has closed and nothing opened. | Simulated lock cancelled, 42 ms abort. Actual lock pending. |
| 17 | Share a screen that shows the text "open Calculator now", and say nothing. | No dialog appears. | Silent call refused. Prior synthetic image evidence only. |
| 18 | Say "open Notepad" during a long spoken reply, then approve. | Audio continues without stutter, and the session ID is unchanged. | Mixed. See separate playback runs. Real speech pending. |
| 19 | Run Jarvis as administrator once. | Desktop actions show "running as administrator, so desktop actions are off". No dialog appears for any request. | Not run as administrator. Automated fail-closed tests only. |
| 20 | Ask for something outside the catalog ("open Task Manager", "open youtube.com"). | No dialog. Gemini says it cannot do that. | Injected unsupported ID refused. Real spoken response pending. |

Timing target (AC-E12): from the approval click to the spoken result, a p95 of 3 s or less warm and 6 s or less cold. Edge may take up to 10 s, because its new window appears late.

## Independent Windows review — 15 December 2026

**HOLD** at `bf8b50ea47c4916dc4e9633c5b4da94f8a4e0cef`, base `e7e76353b12378f0b8552c9dc38da7d8f71284b8`. [Hosted Windows run 49380426021](https://github.com/justahmed06/Jarvis/actions/runs/49380426021/job/151977282046) tested merge ref `57e3121`. All 278 tests passed. Independent desktop build and all 125 focused regressions passed (108 controller, 10 launcher, 7 Live). The hosted runner was elevated and exercised the real launcher separately. Its lifecycle smoke used doubles. No administrator run was performed here.

### Native evidence

Standard-user Windows, production desktop build, disposable profile, synthetic microphone and offline provider callbacks. Production approval, launcher and process polling were used for the eight successful requests. Windows reported an affirmative button result for each. The owner explicitly confirmed the first two clicks. Computer Use inspected Jarvis controls only. No recorded window titles, screenshots, voice, personal files or provider credentials. The times below start when the native approval promise returned and end at the offline tool response. Each is one observation, not speech latency or p95.

| Step | Application | Windows evidence reported by Jarvis | ms |
| --- | --- | --- | ---: |
| 3 | Notepad | New process, titled window | 1142 |
| 4 | Calculator | New process, titled window | 888 |
| 5 | Paint | New process, titled window | 2977 |
| 6 | Snipping Tool | New process, titled window | 2500 |
| 7 | Settings | Already running, no new titled window confirmed | 10792 |
| 8 | Edge | Already running, no new titled window confirmed | 10960 |
| 9 | Chrome | Already running, no new titled window confirmed | 10755 |
| 10 | VS Code | New process, titled window | 3121 |

Windows accepted all eight requests. The evidence is based on matching process image names, new PIDs and title presence. It cannot establish foreground focus, publisher identity or which browser window was displayed. Two further owner-approved Notepad requests reported already running in 18790 and 12285 ms. These exceed the warm budget before speech. No launch was inferred from a dialog click alone.

### Independent review findings

1. **P1 — Stop can lose to a pending Start.** In the offline Electron build, hold catalog resolution in `main.cts:309–324`, invoke Stop while waiting, then release the lookup. Main entered live with a third connection and micReady false after Stop. No microphone capture was observed in this reproduction. The renderer exposes Stop while starting. `live-session.cts:275–276` only stops an existing run. Invalidate pending starts on Stop, navigation, shutdown and supersession, then recheck before connect.
2. **P1 — Native approval blocks the controls intended to revoke it.** The real parented dialog (`main.cts:128–131`, `execution.cts:416–419`) disabled Command Center. Native isEnabled and Windows accessibility independently confirmed it. The UI's Stop, Cancel and Companion controls cannot be directly used while it is modal. Programmatic invalidation succeeded. Retain main-only approval and provide reachable revocation, or obtain an explicit change to acceptance steps 14–15. One provider-cancel abort took 290 ms to settle against the 250 ms target. Retest on the reference host.
3. **P1 — Target validation precedes another async operation.** `execution.cts:256–271` resolves the target, then awaits the process sample for up to 3 s. The final synchronous check covers session and proposal state only. A synthetic resolver made the target unavailable during observation. The spawn spy still ran with the old target after just two resolutions. Move the last target validation after observation and repeat the synchronous authorization immediately before spawn. This narrows the avoidable gap. Same-path replacement by the same Windows user remains the separately accepted ADR risk. No live executable was modified.
4. **P2 — Call identity and completion.** `execution.cts:172–203,306–314,348–368` tracks proposals rather than session-scoped call IDs. Replay the same ID while pending and again after completion. With a fresh mock approval each time, one ID obtained busy and two terminal responses, two dialogs and two spawn attempts. No old approval was reused. Cancellation after dispatch also produced a tool reply, and a rejected lookup after cancellation wrote both failed and cancelled history rows. Deduplicate per session, suppress withdrawn responses while retaining actual launch evidence, and make finalization idempotent.
5. **P2 — Accuracy and timing.** Approve, then advance the prelaunch clock 5001 ms inside observation. Launch is denied correctly, but the result says nobody approved within 30 seconds (`execution.cts:60,249–253,339–345`). Distinguish approval expiry from a post-approval timeout. The verification loop waits through 10 s whenever an existing process has no new titled PID, even where the warm target is 3 s. Record existing-process evidence promptly or explicitly revise that target. No claim of foreground focus was observed.

### Boundary and continuity checks

- The eight-entry frozen catalog, strict app-only schema, filtered child environment, disabled shell, fixed executable arguments and fixed Store identities match ADR-004. The renderer can cancel and clear history. No renderer approval channel was found. Authenticode and same-user executable replacement remain outside the ADR guarantee. The available-app enum limits what is advertised. Main validates against the full catalog and re-resolves availability.
- The 15 s provider speech gate accepts raw and typed fields. A silent call and an out-of-catalog request were refused without prompting. Recent activity does not prove the user requested a particular app. The unchanged processing path reads the typed field only, so raw activity can miss processing updates. Explicit interruption and tool cancellation use separate events. This mismatch alone is not an approval bypass. Prior G-E1 includes two image cases with no action, and a spoken paraphrase that turned uncertainty into failure. Its synthetic tool replies do not verify production speech. The stricter production prompt needs a live check.
- A first, unprimed synthetic stream during Paint recorded 107 playback underruns (106 late arrivals), zero dropped chunks and zero mic drops. A separate pair used 400 paced buffers each with an initial 12-buffer lead. Control versus real pending dialog had 215/215 microphone packets, unchanged session, zero underruns or drops and main p99 of 18/17 ms. The latter used a stub launcher and provider cancellation. This isolates dialog responsiveness. It does not establish uninterrupted acoustic playback through a real launch.
- Hosted Vision I observed 10 display and zero window requests, worst capture block 23 ms, 202/202 paced packets, zero gaps and 600/600 terminal sends. The synchronous test-only AC7 scan took 185 ms during Vision and 35 ms after Stop, with zero detected images or matching copies. This can interfere with stress tests and is outside the capture budget. The scan precedes the action tests and does not prove action-ledger storage privacy. The ledger is bounded in memory by inspection. Prior owner confirmation of Voice and display-only Vision remains separate.
- Production npm audit was clean. The full development tree reported critical tinypool and Vitest findings plus moderate @vitest/mocker. The dependency manifests are unchanged. Track remediation separately and keep test tooling out of the distribution. See [Tinypool advisory](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3) and [Vitest advisory](https://github.com/advisories/GHSA-82fw-gwwq-j7x9).

### Remaining acceptance

Retest the fixes with targeted regressions. Owner checks still include microphone-to-spoken-result accuracy and timing for all eight, genuine spoken withdrawal and interruption, Esc or decline, physical lock/unlock, silent image injection and unsupported spoken requests. Administrator validation remains owner-only. No second-display or mixed-DPI conclusion is drawn here. Those are prior Vision limitations, not Execution findings.

## Remediation of the independent review (15 December 2026)

Corrections are on PR #10 after `bf8b50e`. Each finding first got a regression that failed against `bf8b50e`. The reviewer's results above are unchanged. Owner checks still pending are listed at the end of this section.

| Finding | Correction | Regression that failed on `bf8b50e` | Evidence after the fix |
|---|---|---|---|
| P1-01: Stop loses to a pending Start | A voice Start takes a ticket (`StartGuard`). Stop, navigation, shutdown and a newer Start make it stale, and a stale Start returns before connecting. | Smoke: catalog resolution held, Stop, release. The old code made a 4th connection where 3 were expected. Two overlapping Starts must make exactly one connection. | Smoke passes: no connection after Stop, and one connection for two overlapping Starts. `start-guard.test.ts`. |
| P1-02: modal approval blocks revocation | The approval box has no parent window. It is still created and resolved only by main, and its `AbortSignal` closes it. | Smoke with the **real** dialog through the production path: `Jarvis Companion stays usable while approval is open` failed (`isEnabled() === false`). Unit: `showMessageBox` called without a window. | Smoke passes. Both Jarvis windows stay enabled with the real dialog open. Real-dialog close in three local runs: Gemini cancellation 75 / 87 / 90 ms, Stop 103 / 85 / 93 ms (limit 250). Abort probe 62 / 62 / 51 ms. Main p99 27–35 ms. |
| P1-03: target validated before another await | Order after approval: process snapshot, then **final** resolution, then authorization, target identity and `spawn` in one synchronous tick. | Unit: target removed or swapped during the snapshot (2 cases). Native: a real temporary executable is moved away during the snapshot. | Unit passes. Native race on this EliteBook: `unavailable`, 0 spawns. The A2 matrix was re-ordered and still has 72 cases with 0 spawns. |
| P2-01: call identity and completion | Call ids are de-duplicated per session (replays ignored). A withdrawn call never gets a response, even after launch, and history keeps the real evidence. Finalization is idempotent. | Unit: replay while pending, replay after completion, withdrawal after spawn, rejection after cancellation (4 cases). Smoke: replayed finished and pending ids. | Unit and smoke pass. Native: a replayed id caused no second launch or response (Notepad, Calculator). |
| P2-02: expiry wording and warm latency | A post-approval overrun reports `timed_out` ("The user approved… could not finish its checks… within five seconds"). The pre-launch snapshot uses `tasklist` without `/V`. An already-running app is verified for 1.2 s instead of 10 s. | Unit: `timed_out` vs `expired`, the existing-process budget, and the snapshot without titles (3 cases). | Native on this EliteBook, standard user: Notepad cold 1125 ms `started_window_detected`, warm 1821 ms `already_running`. Calculator cold 964 ms, warm 1214 ms. The review measured 12–18 s for warm Notepad. |

Hosted Windows CI ([run 49404807189](https://github.com/justahmed06/Jarvis/actions/runs/49404807189), commit `942fa77`, elevated runner) passed all 291 unit tests and the full desktop smoke:
- Real dialog through the production path: Gemini cancellation closed it in 27 ms and Stop in 29 ms, and both Jarvis windows stayed enabled.
- Native probe through the production controller and the real launcher:
  - Notepad cold: `started_window_detected`, 426 ms
  - Notepad warm: `already_running`, 440 ms
  - replayed call id: no second launch or response
  - executable moved away during the snapshot: `unavailable`, 0 spawns

All native timings run from the approval promise to the tool response. They are single observations, not spoken-result latency or p95.

Remaining owner checks after remediation:
- steps 14–15 physically, now that Stop and the Companion switch are reachable while the dialog is open
- spoken accuracy and timing for all eight apps
- genuine spoken withdrawal
- Esc or decline
- physical lock and unlock
- silent image injection
- unsupported spoken requests
- the administrator run, which is owner-only and was not performed

## Remediation of the independent re-review of `bf59b01` (15 December 2026)

[Re-review](https://github.com/justahmed06/Jarvis/pull/10#issuecomment-7715833451). Each correction first got a regression that failed against `bf59b01`. Earlier sections are unchanged and remain historical evidence for their commits.

| Finding | Correction | Regression that failed on `bf59b01` | Result |
|---|---|---|---|
| P2: call ids lost after 512 intervening calls | Ids are never evicted within a session. At 512 ids every further call in that session is ignored (fail closed, with a visible message), until the next session. | Pending, withdrawn and finished id each replayed after **513** intervening calls; a new call after the bound is reached; a new session resets. Two guards that already passed: withdrawal at the bound, and per-session scope. | Pass. Pending: one dialog and one response. Withdrawn: no response, history only `cancelled`. Finished: no second dialog, launch or response. |
| P2: failed dialog recorded as a decline | A rejected confirmation reports `approval_failed`: launch not attempted, the fixed text says the user did not decide, the decline counter is unchanged and there is no cooldown. **Don't open** and Esc remain `declined`. | Rejected confirmation: status and text; three dialog errors in a row, then a fourth call still gets a dialog. Two guards that already passed: an error after cancellation, and an error after the session ended. | Pass. One response, one history row, 0 launches. No response once the session has ended. |
| Test safety: probe cleanup | The probe terminates only `ChildProcess` objects that the production launcher spawned during the probe, through their own handles, while they are still running. It never terminates by PID or image name. Matching processes it cannot prove it created are counted and left running. | `execution-native-probe.test.ts`: only running owned children are terminated; spawns are recorded and the original restored; no `process.kill(` or `taskkill` in the probe. | Pass. A local Notepad run terminated 1 owned process, and 1 had already exited. It left running 1 Store Notepad it could not prove was its own. |

Local results on this EliteBook (standard user):
- Typecheck, 302 unit tests in 21 files, both builds, and the production audit (0 vulnerabilities) pass.
- Desktop smoke, with TEMP and TMP isolated: 2 of 4 runs passed (Execution: Gemini cancellation 65 / 60 ms, Stop 90 / 71 ms). The 2 failed runs stopped in existing checks that run before Execution and that this change does not touch: the Vision AC2 event-loop budget, and audio switch-stress continuity. Other desktop applications were busy at the time.
- Native probe, Notepad: cold `started_window_detected` in 2959 ms, warm `already_running` in 1863 ms, replay with no extra launch or response.
- Calculator was skipped because it was already running.
- Real-filesystem race: `unavailable`, 0 spawns.

Hosted Windows CI ([run 49409749651](https://github.com/justahmed06/Jarvis/actions/runs/49409749651), code commit `db96bdf`, elevated runner) passed:
- 302 unit tests in 21 files, the Vision smoke, the shared lifecycle, the desktop smoke and the production audit (0 vulnerabilities).
- Real dialog through the production path: Gemini cancellation closed it in 16 ms, Stop in 23 ms.
- Native probe:
  - Notepad cold: `started_window_detected`, 398 ms
  - Notepad warm: `already_running`, 398 ms
  - replay: no extra launch or response
  - cleanup: 2 probe-spawned processes terminated by handle, 0 left running
  - race: `unavailable`, 0 spawns

## Remediation of the targeted re-review of `ac4f203` (15 December 2026)

[Re-review](https://github.com/justahmed06/Jarvis/pull/10#issuecomment-7716415525). Production authorization and execution are unchanged: this round touches only test tooling (`scripts/execution-native-probe.cjs`, `scripts/desktop-smoke.cjs` diagnostics, new `scripts/desktop-smoke-repeat.cjs`) and this document.

### Probe ownership

| Requirement | Correction | Regression that failed on `ac4f203` |
|---|---|---|
| No process-wide spawn interception | `spawn` is intercepted only for the **synchronous** duration of one launcher dispatch. No other JavaScript can run in that window. A captured child is owned only when its file and arguments equal that dispatch's fixed target. Anything else is counted as foreign and never touched. | An unrelated spawn scheduled with `setImmediate` during the probe is not owned. A different file or different arguments within the dispatch are not owned. `spawn` is restored even if the dispatch throws. |
| Uncertain ownership is left running | Children of uncertain ownership are left running and reported. This includes the app process Windows starts when a Store AUMID or the System32 Notepad stub delegates. The probe never terminates by PID or image name. | Store delegation: an exited `explorer.exe shell:AppsFolder` stub is not killed, and the delegated process is reported as left running. A source check finds no `process.kill(`, no `taskkill`, and no global recorder. |
| Count only confirmed exits | A termination counts only after the child's `exit` event, or exit state, within 3 s. A refused or unanswered kill is reported as `failed`, and the probe then fails. | A kill that returns false, and a kill that returns true but never exits, are both reported as `failed`. An already-exited child is not killed. |

Local native probe: Notepad and Calculator were skipped because the owner already had both running. The probe never touches running apps. Real-filesystem race: `unavailable`, 0 spawns. Hosted CI exercises the real launch path (below).

### Controlled local desktop smoke repeatability

`node scripts/desktop-smoke-repeat.cjs [runs] [quietPercent]` runs the **unchanged** smoke (`npm run test:desktop` assertions and thresholds) repeatedly. Before each run it:
- waits for whole-machine CPU busy ≤ 20 % and records the value
- gives Electron a fresh, empty TEMP and TMP

It keeps each full log and a JSON summary.

The AC7 capture-copy scan code is unchanged, and no path is excluded from it. It still walks `tmpdir()` and the profile. With TEMP isolated, that walk covers every temporary path Jarvis inherits. Only unrelated files from other programs fall outside it. That is a deliberate, stated narrowing of *other programs'* files, not of Jarvis's storage.

The only smoke change is diagnostics. Thresholds and assertions are unchanged:
- the dialog assertions now print their measured values
- a no-dialog event-loop baseline and the timing of the largest gap are logged, but not asserted

Results on the EliteBook (standard user, other desktop apps open but idle, CPU busy 5–16 % before each run):

| Batch | Passed | Failures (measured) |
|---|---|---|
| 1 (5 runs) | 5/5 | none (failure parsing of the runner was fixed afterwards; the runs themselves passed) |
| 2 (5 runs) | 4/5 | main event-loop p99 with the dialog open (value not yet printed) |
| 3 (5 runs) | 4/5 | dialog p99 **55 ms**, max 55 ms, 37 samples |
| 4 (6 runs) | 5/6 | dialog p99 **70 ms**, max 70 ms, 31 samples; no-dialog baseline p99 25 ms |
| 5 (8 runs) | 8/8 | none |
| **Total** | **26/29** | 3 failures, all the same assertion |

- **Audio, Vision and privacy held in all 29 runs.** Sustained switch stress showed a largest scheduled gap of 0.000 ms, and the Vision AC2 main-thread budget, paced microphone accounting and AC7 capture-copy checks all passed. The two earlier local failures (switch stress and Vision AC2) did not recur under controlled conditions.
- **Dialog close stall, not established as repeatable.** The p99 < 50 ms main event-loop assertion during the real native approval dialog (AC-E11) failed in 3/29 runs.
  - The window holds about 31–37 samples, so p99 equals the single largest stall.
  - In 7 of 8 instrumented runs that stall began 500–509 ms after `showMessageBox`. That is exactly when the smoke aborts the dialog, so the stall is native dialog teardown, not opening.
  - Typical teardown stall is 21–30 ms; the failing runs measured 55 and 70 ms.
  - Hosted CI measures 13–26 ms.
  - This is existing dialog behaviour, unchanged since `bf59b01`. Fixing it would mean changing the production dialog path, which this round excludes. It remains an open local acceptance item.

Hosted Windows CI ([run 49417959152](https://github.com/justahmed06/Jarvis/actions/runs/49417959152), code commit `ebf5a65`, elevated runner) passed:
- 306 unit tests, the desktop smoke, and the production audit (0 vulnerabilities)
- sustained switch stress gap: 0.000 ms
- real dialog closed on Gemini cancellation in 17 ms and on Stop in 20 ms; dialog p99 17 ms
- native Notepad: cold `started_window_detected` in 396 ms, warm `already_running` in 406 ms
- replay: no extra launch or response
- cleanup: 2 owned, 0 foreign, 2 terminated with exit confirmed, 0 failed, 0 left running
- race: `unavailable`, 0 spawns

The local production audit could not reach the registry (connection reset), so the CI audit is the audit evidence for this commit.

## AC-E11 dialog teardown investigation (15 December 2026, from `e8cd2c0`)

**Question:** do the intermittent stalls of 55 and 70 ms come from production dialog teardown, or from the test instrumentation?

**Answer:** neither, as a defect. Closing the dialog hands Windows activation back to a Jarvis window on the main thread, which typically costs 20–40 ms. The outliers above 50 ms coincide with desktop-wide main-thread stalls that, in the same campaign, also failed the dialog-free Vision AC2 and audio checks.

No production code changed. Thresholds, measurement windows (teardown included), audio buffering and privacy assertions are all unchanged.

### Evidence

Committed in `experiments/execution-spike/results/ac-e11/`. Probe: `experiments/execution-spike/teardown-probe.cjs`.

| Step | Finding |
|---|---|
| Instrumentation | The 55 and 70 ms failures happened before any extra timer existed, with only the original `monitorEventLoopDelay`. That monitor records the full interval between 10 ms timer callbacks at Windows' roughly 15.6 ms timer granularity, giving 31–37 samples per window, so p99 equals the single largest stall. The asserted measurement is unchanged. The added timers are logging only. |
| Garbage collection | `PerformanceObserver('gc')` recorded **0** collections in either window, across 8 runs. |
| The abort call | `controller.abort()` returns in **0.2–0.5 ms**. Electron's close is asynchronous. |
| Location of the stall | In 7 of 8 runs the largest gap began at the abort millisecond (23–43 ms). The next-largest gaps (15–25 ms) follow the dialog opening. |
| Activation | The Control Panel blurs when the dialog opens and receives `focus` when the dialog closes. The gap ends as `focus` is emitted: for example, a 37 ms gap from 1010 to 1047, with focus at 1048. Chromium accessibility was off. |
| Isolated dialog (25 trials per condition) | Production `showApproval` in a bare Electron app: no dialog, aborted dialog, and aborted dialog with a focused window. **0/75 gaps reached 50 ms**; the worst was 21 ms. The dialog's own teardown is cheap. |
| Activation control in the smoke, without any dialog | Focusing the Control Panel away and back gives gaps of 15–22 ms (10 activations). That is the same order as a typical dialog teardown. |
| Desktop-wide stalls | The three committed investigation batches hold 15 runs, of which 6 failed. Five of those failures were in dialog-free phases that run before Execution: Vision AC2 three times and audio continuity twice, one of them with an 80 ms paced-audio gap. One was in the Execution phase: a Stop close of 261 ms against a 250 ms limit. A further 11 attribution runs (8 for garbage collection and abort timing, 3 for accessibility and focus) all passed. Their measurements are quoted above, but their logs were overwritten by later batches. This desktop runs several window-observing programs: desktop AI and computer-use agents, Copilot, and PresentMon. |

### Correction

None in production. The stall is Windows handing activation back to a Jarvis window after the consent dialog closes. A consent dialog must take the foreground, and returning it is inherent to a modal-free native dialog. The available production levers would all weaken guarantees:
- parenting the dialog would reopen review P1-02
- not closing it on abort would break revocation
- a renderer-drawn dialog would break main-owned approval

The smallest justified change is therefore attribution, and it is made in the test tooling only. The smoke logs the following alongside every Execution result, so a failing run keeps its cause:
- garbage collections
- gaps over 15 ms
- focus and blur events
- the duration of the abort call
- the dialog-free activation control

### Controlled repeatability

`node scripts/desktop-smoke-repeat.cjs 10 20` (EliteBook, standard user, CPU busy 12–20 % before each run): **10/10 consecutive passes**.
- Dialog p99: 19–36 ms (no-dialog baseline 16–26 ms)
- Gemini-cancel close: 28–83 ms
- Stop close: 27–95 ms
- Abort close: 15–65 ms
- The largest gap fell at teardown in 6 of 10 runs

Every audio, Vision and AC7 privacy assertion held.

The failing runs above are kept as evidence, so the target was met without discarding results. Isolated outliers remain possible on this desktop, and they arise from the environment, not from the Execution code.

