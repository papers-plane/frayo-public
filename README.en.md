# FRAYO

> [Download Windows 0.8.4 Preview](https://github.com/papers-plane/frayo-public/releases/tag/v0.8.4-preview) · Unsigned. Verify the checksum first. Desktop screenshots show synthetic examples from 0.8.3. [Notices](THIRD-PARTY-NOTICES.md) · [Models](MODEL-LICENSES.md)

[中文](README.md) · [Windows download](docs/release-preview/DOWNLOAD.md) · [User manual](docs/release-preview/USER-MANUAL-EN.md) · [Feedback guide in Chinese](docs/release-preview/FEEDBACK-ZH.md)

FRAYO helps photographers select and organize photos on their computer, sequence them into stories, and publish finished collections to their own Gallery. It is designed for photographers editing a shoot and creators building a portfolio over time.

![FRAYO 0.8.3 Studio on Windows with three synthetic sample photos marked as picks](docs/release-preview/screenshots/installed-local-picks.jpg)

## What you can do

- **Organize photos locally.** Start with an existing folder. Browse by rating, date, or camera and mark picks or rejects in batches. Selection, albums, and drafts work offline. Originals stay in their folders.
- **Search and review with AI.** Once the local runtime and index are ready, try describing a photo in Chinese. Find exact duplicates, compare visually similar photos, and review burst or smart-album suggestions. Search relevance and suggestions vary with the input and model. You can review and correct the results.
- **Build albums and Stories.** Create independent albums from the same library. Choose covers and sequences, assemble chapters by hand, and preview the result.
- **Publish to a self-hosted Gallery.** Desktop sends selected copies to an authorized FRAYO Server for review and publication. Gallery displays work on desktop and mobile. The four official themes are Darkroom, Editorial Magazine, Modern Portfolio, and Photography Studio. Theme authors can try the [Developer Kit](prototypes/theme-developer-kit).

## One photo series in four Gallery themes

These browser captures show the same synthetic series in the [Theme Developer Kit](prototypes/theme-developer-kit). Run the preview locally to compare mobile layouts.

| Darkroom | Editorial Magazine |
| --- | --- |
| ![Darkroom](docs/release-preview/screenshots/darkroom-desktop.jpg) | ![Editorial Magazine](docs/release-preview/screenshots/editorial-magazine-desktop.jpg) |
| **Modern Portfolio** | **Photography Studio** |
| ![Modern Portfolio](docs/release-preview/screenshots/modern-portfolio-desktop.jpg) | ![Photography Studio](docs/release-preview/screenshots/photography-studio-desktop.jpg) |

## Privacy

| Audience | Access |
| --- | --- |
| Public | Anyone can view published work. |
| Friends | Access requires a valid grant enforced by the server. |
| Private | Available only in authorized workflows and hidden from public and Friends audiences. |

FRAYO keeps originals, drafts, and local AI indexes separately. With a compatible runtime and model installed, inference runs on your own computer. Publishing transfers selected copies to the server you configure. Withdrawal or a permission change cannot recover copies a visitor already saved.

## Install and try it

Offline tests on a Windows 11 x64 VM with WebView2 covered a clean install, upgrade from 0.8.3 with an existing album, reinstall and backup recovery. Microsoft Edge WebView2 is required and the installer may fetch it if missing. The installer is unsigned. Use a separate profile with backed-up copies of photos. AI also requires a compatible runtime and a local SigLIP model. CPU inference is available. NVIDIA GPU inference needs compatible drivers and runtime. You can curate photos before installing AI.

1. [Download the Windows x64 installer](docs/release-preview/DOWNLOAD.md) and check its SHA-256 listed on the Release page.
2. Open **FRAYO** from the Start menu, create a local album, and select a small photo folder with a backup.
3. Mark picks, then arrange covers, order, or chapters. Use your authorized server when you are ready to publish.

![FRAYO 0.8.3 Studio on Windows showing the new local album screen](docs/release-preview/screenshots/installed-default-ready.jpg)

## Preview status and feedback

Local selection, albums, sequencing, and backups are available in Personal Preview. AI assistance and theme extensions are in preview. After a cancellation, local and server upload states may differ. Check the task state before retrying. For feedback, [open an issue](COMMUNITY.md) with the steps, expected and actual results, and a screenshot you can share.

[Self-hosting guide](BUILD.md) · [Contributing](CONTRIBUTING.md) · [0.9.0 roadmap](ROADMAP.md)

## Dependencies and licenses

FRAYO uses Tauri, React, and other third-party components. Module dependency manifests record versions. The Windows installer template includes the [Tauri MIT license](prototypes/desktop-ai-worker/src-tauri/nsis/LICENSE-TAURI-MIT). Third-party software and models retain their own licenses. FRAYO's own software is licensed under the [MIT License](LICENSE), copyright © 2026 Paper Plane (papers-plane). See [distribution instructions](COPYING.md). The software license excludes [branding, cover art and sample images](BRAND.md), user photography and model weights.


[Build & self-hosting / 构建与自托管](BUILD.md) · [社区 / Community](COMMUNITY.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md) · [Roadmap](ROADMAP.md)
