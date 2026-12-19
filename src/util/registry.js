// Reads every registry location the scanners need in one PowerShell call.
// PowerShell + JSON keeps Cyrillic names intact (reg.exe output uses the OEM code page).
'use strict';
const { execFile } = require('child_process');

const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Props($path) {
  if (Test-Path $path) {
    Get-ChildItem $path | ForEach-Object {
      $o = @{ _key = $_.PSChildName }
      $p = Get-ItemProperty $_.PSPath
      if ($p) { $p.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object { $o[$_.Name] = "$($_.Value)" } }
      $o
    }
  }
}
$r = @{}
$r.steamPath = (Get-ItemProperty 'HKCU:\Software\Valve\Steam').SteamPath
$r.gog = @(Props 'HKLM:\SOFTWARE\WOW6432Node\GOG.com\Games') + @(Props 'HKLM:\SOFTWARE\GOG.com\Games')
$r.ubisoft = @(Props 'HKLM:\SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs') + @(Props 'HKLM:\SOFTWARE\Ubisoft\Launcher\Installs')
$r.uninstall = @(Props 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall') + @(Props 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall') + @(Props 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')
$r | ConvertTo-Json -Depth 4 -Compress
`;

function readRegistry() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ gog: [], ubisoft: [], uninstall: [] });
    const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 60000 },
      (err, stdout) => {
        if (err && !stdout) return resolve({ gog: [], ubisoft: [], uninstall: [], error: String(err) });
        try {
          const data = JSON.parse(stdout.replace(/^\uFEFF/, '').trim() || '{}');
          const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
          resolve({ steamPath: data.steamPath || null, gog: arr(data.gog), ubisoft: arr(data.ubisoft), uninstall: arr(data.uninstall) });
        } catch (e) {
          resolve({ gog: [], ubisoft: [], uninstall: [], error: String(e) });
        }
      }
    );
  });
}

module.exports = { readRegistry };
