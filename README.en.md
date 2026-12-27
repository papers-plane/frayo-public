# FRAYO · Turn your picks into a photography website

[简体中文](README.md) · **[Windows x64 pre-release 0.9.0-alpha.8](https://github.com/papers-plane/frayo-public/releases/tag/v0.9.0-alpha.8)** · [Feedback](https://github.com/papers-plane/frayo-public/issues/new/choose)

Organize photos locally, mark your picks, then open them in a visual editor. Build a portfolio, write a photo essay or blog post, and share a single HTML file that opens offline.

**[Download the Windows installer](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-0.9.0-alpha.8-Windows-x64-Setup.exe)　|　[Get the photographer kit with the same installer and 12 sample images](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-098-Photographer.zip)**

Choose one download. You can skip Git, source archives, AI and server setup. The installer is unsigned. [Check the SHA-256 digest](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/SHA256SUMS.txt) before running it.

[First project in Chinese](docs/Quick-Start-ZH.md) · [Chinese manual](docs/User-Guide-ZH.md) · [Download the example site and open it in a browser](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-098-Paper-Plane.html) · [0.8.4 Personal Preview](https://github.com/papers-plane/frayo-public/releases/tag/v0.8.4-preview)

![Trying a dark photography template with selected photos in FRAYO for Windows](docs/alpha8/screenshots/template.jpg)

## Make your first portfolio

The app and guides are in Chinese. Extract the kit, install the app and launch **FRAYO AI 098 QA**. Create a local album, choose the Photos folder, click a photo and press P to mark a pick. Click **编排** to open your picks together. Try a template, set a focal point and add text between images. Each page can use its own crops and captions.

Click **浏览器预览** to view the current page. Click **导出 HTML**, check the omitted drafts and confirm. Anyone with that file can view the included images. Reopen your work from **最近项目**. To edit the [sample project](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-098-Paper-Plane.frayo-site), choose **新建网站 / 备份** then **从备份新建**.

| Library filters before AI setup | Blog article and color table |
| --- | --- |
| ![Local filters](docs/alpha8/screenshots/filter.jpg) | ![Blog editor](docs/alpha8/screenshots/blog.jpg) |

## Trial scope

- **Local editing** requires Windows x64 and Microsoft Edge WebView2. Installing a missing WebView2 runtime may require internet access. Try backed-up images first. 098 installs separately from 0.8.4 and 097. Keep previous projects and originals. A complete automatic migration from [alpha.7](https://github.com/papers-plane/frayo-public/releases/tag/v0.9.0-alpha.7) is unavailable.
- **Optional local AI** downloads models and runtime components on demand. CPU mode is available. NVIDIA acceleration depends on the hardware and driver. Restricted networks can interrupt setup. Review suggested labels, duplicate groups and similarity matches before making decisions.
- **Optional self-hosting** requires an administrator, a compatible server and publishing credentials. Server releases require review. Public sites are visible to everyone, Friends requires authorization, and Private is managed on the server. The full publishing workflow with this installer, physical phones and some Windows scaling settings still need testing.

## Contribute

[Issues](https://github.com/papers-plane/frayo-public/issues/new/choose) are public. Keep private photos, paths, databases, credentials and sensitive logs out of reports. Follow [Security](SECURITY.md) for private disclosures.

The buildable source lives in `prototypes`. [Architecture](ARCHITECTURE.md) · [Build and self-hosting](BUILD.md) · [Theme Developer Kit](prototypes/theme-developer-kit) · [Versions](versions.json) · [Contributing](CONTRIBUTING.md) · [Community](COMMUNITY.md) · [Privacy](PRIVACY.md) · [Roadmap](ROADMAP.md) · [Changes](CHANGELOG.md)

FRAYO software by Paper Plane (papers-plane) is [MIT licensed](LICENSE). [Brand assets](BRAND.md), [sample media](docs/CREATIVE-MEDIA-SOURCES.md), user photos and [models](MODEL-LICENSES.md) are licensed separately. For Tauri, React and other components, see [distribution instructions](COPYING.md), [third-party notices](THIRD-PARTY-NOTICES.md) and [release provenance, notices and MPL sources](docs/alpha8.md).
