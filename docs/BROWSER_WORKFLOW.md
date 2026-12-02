# Browser screenshot planner

From a trusted development machine, configure the ignored `.env` with `GEMINI_API_KEY`, `GEMINI_MODEL` and `PORT`. Run `npm ci` followed by `npm run dev`. Open the Vite address printed in the terminal. For the compiled browser and server use `npm run build` followed by `npm start`.

Choose a sample, paste an image, or upload one you are authorized to send to Google. Enter a goal and generate a plan. Review the proposed task or note operations. Reject the proposal or approve steps in the UI, then inspect the resulting task list, notes and per-step execution results. The dispatcher keeps the workspace in server memory.

The historical Express service listens on all interfaces and its action routes accept caller-supplied steps. Approval takes place in the browser UI. Run this workflow only in a trusted development environment. The Windows desktop application starts independently and exposes no bridge to these routes. [Discovery findings](PHASE_0_DISCOVERY.md)
