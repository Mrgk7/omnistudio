<div align="center">

# OmniStudio

**Local-First Interactive Study Workspace, Document Hub & Mobile Companion**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](OmniStudy_Server.py)
[![Offline PDF.js](https://img.shields.io/badge/PDF.js-Bundled-FF5722)](vendor/pdf.min.js)
[![PWA Ready](https://img.shields.io/badge/PWA-Ready-5A0FC8)](manifest.json)
[![Privacy First](https://img.shields.io/badge/Privacy-Local--First-10B981)](SECURITY.md)

<br />

<img src="docs/videos/omnistudio_readme_preview.gif" alt="OmniStudio — Local-First Study Workspace Preview" width="900" />

*Local-First Study Workspace — Dual hubs. Offline PDFs. Zero deps.*

</div>

---

## Screenshots

| OmniStudy 2.0 Workspace | Hub Studio (Dual View) |
| :---: | :---: |
| ![OmniStudy 2.0 Workspace](docs/screenshots/01-hero-studio2.png) | ![Hub Studio Dual View](docs/screenshots/04-hub-studio.png) |

| Tablet Note Pad |
| :---: |
| ![Tablet Note Pad](docs/screenshots/10-tablet-notepad.png) |

OmniStudio (OmniStudy Studio 2) is a lightweight, **local-first study suite** designed to unify interactive HTML study hubs, PDF documents, rich note editing, flashcards, tablet writing, and mobile access behind a zero-dependency Python server.

## Key Features

| Feature | Description |
| :--- | :--- |
| **Zero-Dependency Local Server** | `OmniStudy_Server.py` serves the studio UI, assets, APIs, and local documents on port `8105`. |
| **Dual Studio Interfaces** | Primary workspace (`OmniStudy_Studio_2.html`) and alternate hub view (`OmniStudy_Hub_Studio.html`). |
| **Integrated Editor & Extensions** | Built-in rich editor (`editor-studio.{js,css}`) and modular study extensions (`hub-extensions.{js,css}`). |
| **Offline PDF Rendering** | Bundled `vendor/pdf.min.js` & `vendor/pdf.worker.min.js` — no external CDN required. |
| **Tablet & Mobile Companions** | Dedicated stylus-friendly `tablet-notepad.html` and installable `mobile.html` PWA (`manifest.json`). |
| **Optional Cloud Sync** | Bring-your-own Firebase (`firebase-config.example.js`, `firestore.rules`) and Google Drive (`gdrive_online_sync.py`) sync. |
| **Windowless Windows Launcher** | One-click silent launch via `Launch-Study-Studio-2.bat` / `launch_omnistudy.pyw`. |

## Quick Start

### 1. Run Locally
```bash
git clone https://github.com/Mrgk7/omnistudio.git
cd omnistudio
python OmniStudy_Server.py
```
Then open: **`http://127.0.0.1:8105/OmniStudy_Studio_2.html`**

> **Windows shortcut:** Double-click `Launch-Study-Studio-2.bat` to start the server silently and open the app.

### 2. Optional Firebase Cloud Sync
Copy the example config and fill in your own Firebase project values:
```bash
cp firebase-config.example.js firebase-config.js
```
`firebase-config.js` is excluded in `.gitignore` so your keys never get committed.

## Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `OMNISTUDY_PORT` | `8105` | Port for the local HTTP server |
| `OMNISTUDY_EXTRA_STUDIO_DIR` | `./extra-studios/studio-1` | Optional external studio directory |
| `OMNISTUDY_EXTRA_STANDALONE_1` | `./extra-studios/studio-1.html` | Optional standalone HTML hub 1 |
| `OMNISTUDY_EXTRA_STANDALONE_2` | `./extra-studios/studio-2.html` | Optional standalone HTML hub 2 |

## Project Structure

```text
omnistudio/
├── OmniStudy_Server.py          # Zero-dependency local HTTP API & file server
├── OmniStudy_Studio_2.html      # Primary interactive study workspace
├── OmniStudy_Hub_Studio.html    # Alternate hub & library view
├── editor-studio.{js,css}       # Integrated note & document editor
├── hub-extensions.{js,css}      # Modular UI & study extensions
├── omnistudy-subject-bridge.js  # Subject routing & vault bridge
├── tablet-notepad.html          # Stylus & tablet notepad interface
├── mobile.html                  # Mobile companion web app (PWA)
├── manifest.json                # Web app manifest
├── gdrive_online_sync.py        # Optional Google Drive sync helper
├── pipeline_ingest.py           # Local content ingestion helper
├── firebase-config.example.js   # Safe template for optional Firebase sync
├── firebase-sync.js             # Firebase sync client
├── firebase.json                # Firebase configuration
├── firestore.rules              # Firestore security rules
├── launch_omnistudy.pyw         # Windowless Python launcher
├── Launch-Study-Studio-2.bat    # Windows one-click launcher
├── assets/                      # Icons & Lucide icon bundle
├── vendor/                      # Bundled PDF.js runtime
├── SECURITY.md                  # Security & privacy policy
├── CONTRIBUTING.md              # Contribution guide
└── LICENSE                      # MIT License
```

## Security & Privacy

This repository contains **no personal files, credentials, API keys, or machine-specific paths**. See [SECURITY.md](SECURITY.md) for reporting guidelines.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute improvements or report issues.

## License

Released under the [MIT License](LICENSE).
