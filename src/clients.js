// Клиенты Ubisoft Connect, EA app и Battle.net: белый список exe и поиск установленного клиента (спека install-games, IN-2, IN-3).
// Чистый модуль без Electron; обращения к диску - через fsApi.
'use strict';
const fs = require('fs');
const path = require('path');

const CLIENTS = {
  ubisoft: {
    name: 'Ubisoft Connect', exes: ['UbisoftConnect.exe', 'upc.exe'],
    protocols: ['uplay'], uninstall: /^(Ubisoft Connect|Uplay)$/i, subdirs: [''],
  },
  ea: {
    name: 'EA app', exes: ['EALauncher.exe', 'EADesktop.exe'],
    protocols: ['origin2', 'link2ea'], uninstall: /^(EA app|EA Desktop)$/i, subdirs: ['', 'EA Desktop', 'EA Desktop\\EA Desktop'],
  },
  battlenet: {
    name: 'Battle.net', exes: ['Battle.net.exe', 'Battle.net Launcher.exe'],
    protocols: ['battlenet'], uninstall: /^(Blizzard )?Battle\.net$/i, subdirs: [''],
  },
};
const hasClient = (platform) => Object.prototype.hasOwnProperty.call(CLIENTS, platform);

// Абсолютный локальный путь (буква диска) к существующему файлу с именем из белого списка этого магазина.
function isClientExe(platform, p, fsApi = fs) {
  if (!hasClient(platform) || typeof p !== 'string' || !/^[A-Za-z]:[\\/]/.test(p) || /["\u0000-\u001f]/.test(p)) return false;
  const name = path.win32.basename(p).toLowerCase();
  if (!CLIENTS[platform].exes.some((x) => x.toLowerCase() === name)) return false;
  try { return fsApi.statSync(p).isFile(); } catch { return false; }
}

// Папки клиента из записей Uninstall: InstallLocation и папка значка.
function uninstallDirs(platform, entries) {
  const out = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.DisplayName !== 'string' || !CLIENTS[platform].uninstall.test(e.DisplayName.trim())) continue;
    const clean = (v) => (typeof v === 'string' ? v.trim().replace(/^"+|"+$/g, '') : '');
    const dir = clean(e.InstallLocation);
    if (dir) out.push(dir);
    const icon = clean(clean(e.DisplayIcon).replace(/,\s*-?\d+$/, ''));
    if (/\.exe$/i.test(icon)) out.push(path.win32.dirname(icon));
  }
  return out;
}

// Сначала обработчик протокола, затем папка из Uninstall. null - клиента нет.
function findClient(platform, registry, fsApi) {
  const { launcherExeFromCommand } = require('./scanners/epic'); // при загрузке модуля - цикл: epic -> actions -> clients
  const commands = (registry && registry.clientCommands) || {};
  for (const protocol of CLIENTS[platform].protocols) {
    const exe = launcherExeFromCommand(commands[protocol], (p) => isClientExe(platform, p, fsApi));
    if (exe) return exe;
  }
  for (const dir of uninstallDirs(platform, registry && registry.uninstall)) {
    for (const sub of CLIENTS[platform].subdirs) {
      for (const name of CLIENTS[platform].exes) {
        const exe = path.win32.join(dir, sub, name);
        if (isClientExe(platform, exe, fsApi)) return exe;
      }
    }
  }
  return null;
}

// { ubisoft?: exe, ea?: exe, battlenet?: exe } - только найденные.
function findClients(registry, fsApi = fs) {
  const out = {};
  for (const platform of Object.keys(CLIENTS)) {
    const exe = findClient(platform, registry, fsApi);
    if (exe) out[platform] = exe;
  }
  return out;
}

module.exports = { CLIENTS, hasClient, isClientExe, findClients };
