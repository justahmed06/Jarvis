# Third-party notices

Copyright © 2026 Muhammad Ahmed Nasir applies to original Jarvis material. Jarvis uses the following upstream packages through npm. The lockfile identifies exact versions and integrity hashes for transitive components. Preserve upstream license and notice files with redistributed components.

| Component in the reviewed lockfile | Use | Upstream terms and copyright source |
| --- | --- | --- |
| Electron 45.5.0 | Desktop runtime | [MIT, Electron contributors](https://github.com/electron/electron/blob/v45.5.0/LICENSE). The runtime distribution separately includes Chromium and other component notices in `LICENSES.chromium.html`. |
| React and React DOM 19.3.1 | Both renderers | [MIT, Meta Platforms and affiliates](https://github.com/facebook/react/blob/main/LICENSE) |
| Lucide React 0.475.0 | Icons | [ISC, Lucide contributors, with Feather portions by Cole Bemis under MIT](https://github.com/lucide-icons/lucide/blob/main/LICENSE) |
| Google Gen AI SDK 3.5.0 | Gemini requests and sessions | [Apache-2.0, Google](https://github.com/googleapis/js-genai/blob/main/LICENSE) |
| Zod 4.6.7 | Runtime validation | [MIT, Colin McDonnell](https://github.com/colinhacks/zod/blob/main/LICENSE) |
| Express 4.22.3 and cors 2.8.6 | Legacy HTTP service | [Express MIT notices](https://github.com/expressjs/express/blob/master/LICENSE) and [cors MIT notice](https://github.com/expressjs/cors/blob/master/LICENSE) |
| dotenv 16.6.1 | Local configuration | [BSD-2-Clause, Scott Motte](https://github.com/motdotla/dotenv/blob/master/LICENSE) |

For a binary release, inventory the actual payload, including Electron runtime files, transitive libraries and bundled web assets. Include their applicable license texts and notices and supply corresponding source for the distributed Jarvis version. A modified version offered for remote network interaction must offer those users access to its corresponding source as required by section 13 of the [AGPL](LICENSE).

## Design references

Operation Cockpit draws on the interaction patterns of [Roamies](https://github.com/KenKaiii/Roamies/tree/a8f7211), the settings organization of [VoiceStudio](https://github.com/debpalash/VoiceStudio/tree/6a51635), and the voice-state presentation of [Eric Tech’s Jarvis](https://github.com/EricTechPro/jarvis/tree/af7465f). [Clap activation](https://github.com/hectorg2211/jarvis/tree/4d80831) was researched for a future opt-in activation method. These are design references. This change incorporates no files, assets or model weights from them. Any future incorporation requires a file-level record of the upstream revision, path, rights holder, terms, changes and destination.
