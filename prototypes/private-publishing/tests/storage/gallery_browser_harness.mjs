import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(new URL('../../visitor-web/package.json', import.meta.url));
const { chromium } = require(process.env.FRAYO_PLAYWRIGHT ?? 'playwright-core');

export function launchBrowser() {
  const commonLocations = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean);
  const installedBrowser = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
    .flatMap(executable => commonLocations.map(directory => join(directory, executable)))
    .find(executable => existsSync(executable));
  return chromium.launch({
    executablePath: process.env.FRAYO_BROWSER ?? installedBrowser,
    args: ['--no-proxy-server'],
  });
}
