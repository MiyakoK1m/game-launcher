// Reads every registry location the scanners need in one PowerShell call.
// PowerShell + JSON keeps Cyrillic names intact (reg.exe output uses the OEM code page).
'use strict';
const { execFile } = require('child_process');
const path = require('path');

// Полный путь, чтобы не подхватить powershell.exe из текущего каталога / PATH.
const POWERSHELL = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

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
$r.rockstar = @(Props 'HKLM:\SOFTWARE\WOW6432Node\Rockstar Games')
$r.uninstall = @(Props 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall') + @(Props 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall') + @(Props 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')
$r.galaxyClient = (Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\GOG.com\GalaxyClient\paths').client
$r.epicCommand = (Get-Item 'Registry::HKEY_CLASSES_ROOT\com.epicgames.launcher\shell\open\command').GetValue('')
$r.clientCommands = @{}
foreach ($n in 'uplay','origin2','link2ea','battlenet') {
  $k = Get-Item "Registry::HKEY_CLASSES_ROOT\$n\shell\open\command"
  if ($k) { $r.clientCommands[$n] = "$($k.GetValue(''))" }
}
$r.drives = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $_.DeviceID })
$r | ConvertTo-Json -Depth 4 -Compress
`;

function readRegistry() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ gog: [], ubisoft: [], rockstar: [], uninstall: [], drives: [], epicCommand: null, galaxyClient: null, clientCommands: {} });
    const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
    execFile(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 60000 },
      (err, stdout) => {
        if (err && !stdout) return resolve({ gog: [], ubisoft: [], rockstar: [], uninstall: [], drives: [], epicCommand: null, galaxyClient: null, clientCommands: {}, error: String(err) });
        try {
          const data = JSON.parse(stdout.replace(/^\uFEFF/, '').trim() || '{}');
          const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
          const strings = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => typeof v === 'string' && v));
          resolve({ steamPath: data.steamPath || null, gog: arr(data.gog), ubisoft: arr(data.ubisoft), rockstar: arr(data.rockstar), uninstall: arr(data.uninstall), drives: arr(data.drives).filter((d) => typeof d === 'string'), epicCommand: typeof data.epicCommand === 'string' ? data.epicCommand : null, galaxyClient: typeof data.galaxyClient === 'string' ? data.galaxyClient : null, clientCommands: strings(data.clientCommands) });
        } catch (e) {
          resolve({ gog: [], ubisoft: [], rockstar: [], uninstall: [], drives: [], epicCommand: null, galaxyClient: null, clientCommands: {}, error: String(e) });
        }
      }
    );
  });
}

module.exports = { readRegistry, POWERSHELL };
