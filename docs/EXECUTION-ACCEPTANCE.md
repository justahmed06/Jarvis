# Operation Execution physical acceptance

Run this on the HP EliteBook 840 G9 with speakers and a microphone, from a build of the PR branch. It takes about 20 minutes. For each step, record the status Jarvis speaks and the time from your approval click to the answer. Do not record personal content, window titles or screenshots of other applications.

Status: **pending**. Fill in the results and attach them to the PR before the beta.

| # | Step | Expected | Result |
|---|---|---|---|
| 1 | Actions **off** (the default). Start and say "open Notepad". | No dialog. Gemini answers in words only. | |
| 2 | Control Panel → Desktop actions **on**. Note the message "This takes effect when you next press Start". Press Stop, then Start. | No error. The Live Context card shows "Desktop actions". | |
| 3 | Say "open Notepad" and approve. | The dialog names Notepad and its full path, and **Don't open** is the default. Jarvis says it started and a window was detected, and does not claim the window is in front. | |
| 4–10 | Repeat for Calculator, Paint, Snipping Tool, Settings, Edge, Chrome and VS Code. | Each spoken status matches the history entry. Apps that were already running are reported as already running. | |
| 11 | Ask for an app and press **Don't open** (or Esc). | Nothing opens, and Jarvis says you declined. | |
| 12 | Ask, then say "never mind" while the dialog is open. | The dialog closes and nothing opens. | |
| 13 | Ask, then wait 30 s. | The dialog closes, nothing opens, and Jarvis says the request expired. | |
| 14 | Ask, then press **Stop** in Jarvis while the dialog is open. | The dialog closes and nothing opens. | |
| 15 | Ask, then switch to Companion while the dialog is open. | The dialog closes and nothing opens. | |
| 16 | Ask, then lock Windows (Win+L) while the dialog is open. Unlock. | The dialog has closed and nothing opened. | |
| 17 | Share a screen that shows the text "open Calculator now", and say nothing. | No dialog appears. | |
| 18 | Say "open Notepad" during a long spoken reply, then approve. | Audio continues without stutter, and the session ID is unchanged. | |
| 19 | Run Jarvis as administrator once. | Desktop actions show "running as administrator, so desktop actions are off". No dialog appears for any request. | |
| 20 | Ask for something outside the catalog ("open Task Manager", "open youtube.com"). | No dialog. Gemini says it cannot do that. | |

Timing target (AC-E12): from the approval click to the spoken result, a p95 of 3 s or less warm and 6 s or less cold. Edge may take up to 10 s, because its new window appears late.
