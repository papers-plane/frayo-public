# FRAYO Personal Preview Windows packaging

The preview bundle exposes FRAYO as the product name while retaining the 0.8.1 NSIS uninstall registry key, executable name, application identifier and Windows credential scope. The registry key selects the previous location for an in-place upgrade. Installation and normal uninstallation leave the local application data directory available for subsequent use. A first install uses the current Windows account and defaults to `%LOCALAPPDATA%\FRAYO`.

`installer.nsi` is the [Tauri CLI 2.13.1 NSIS template](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.13.1/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi), distributed here under the included MIT license. The upstream file SHA-256 is `E313B8AF98F5359F0008AEFF78138E3B29E905537D79A30F4C709EACCECF4C10`. The one functional change sets `UNINSTKEY` to the historical key. Refresh this template and reapply that change when upgrading the CLI. `hooks.nsh` migrates old default shortcuts only if they target the executable in the selected install directory.

The default WebView2 bootstrapper can use the internet if the runtime is missing. Studio can run offline after installation. The AI Worker files ship with the application and the optional Python runtime and model are managed separately.

See [isolated build instructions](../../../../BUILD.md). Never install over a daily profile.