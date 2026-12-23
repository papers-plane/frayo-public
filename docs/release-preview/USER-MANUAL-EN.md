# FRAYO 0.8.4 Preview for Windows

Offline tests on a Windows 11 x64 VM with WebView2 covered a clean install, upgrade from 0.8.3 with an existing album, reinstall and backup recovery. The screenshots in the [illustrated guide](USER-MANUAL-ZH.md) show synthetic examples from 0.8.3. The interface is primarily in Chinese.

## Before installing

Use Windows 11 x64 with WebView2. See [download instructions](DOWNLOAD.md). Obtain Setup and its matching checksum from the same release. Run `Get-FileHash .\FRAYO-0.8.4-Windows-x64-Setup.exe -Algorithm SHA256` and compare all digits. Stop on mismatch or a security warning. The installer is unsigned. It shares the previous app identity and may upgrade an existing installation. Back up your original files and Studio work separately. Leave the option to delete application data unchecked during removal of the old version. Never use your only profile for preview testing.

## Your first album

1. Create a local album and choose a small backed-up folder. JPEG, PNG, WebP and the primary JPEG of an MPO are supported. RAW, TIFF, HEIF and links are skipped. Some large files cannot be previewed.
2. In 选片, filter, mark picks or exclude photos. Use 编排 to set the sequence, cover and Story chapters. These steps work offline.
3. Optional AI requires a separate Python environment and trusted local model files. In 设置 → AI 功能, select CPU or compatible NVIDIA hardware and run the environment and model checks. Review suggestions before accepting them. See [model terms](../../MODEL-LICENSES.md).
4. In 设置 → 备份与恢复, export a working copy before changing devices. Restore into isolation and check albums and selections. This does not back up original photos or the separate upload queue.

## Publish safely

Connect only to a server you control or are authorized to use. Sign in, pair the device and bind the correct library, site and gallery. Check every selected copy and its intended audience. Public is open to visitors. Friends requires a current grant. Private must stay out of visitor views. Submit the package for server review before publishing. Verify from a separate visitor session. After an interruption check the existing task before retrying. Cancellation support depends on the deployed server.

Use [community feedback](../../COMMUNITY.md) for redacted steps. Keep photos, credentials, databases and detailed logs private. Report vulnerabilities through [Security](../../SECURITY.md).
