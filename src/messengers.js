'use strict';
// Кнопки связи (docs/specs/messengers.md): список приложений и выбор адреса. Без Electron: всё внешнее передаётся параметрами.
const path = require('path');

// Адреса зафиксированы здесь: renderer передаёт только id. storePackage - папка версии из Microsoft Store (она может не числиться обработчиком протокола).
const APPS = {
  discord: { name: 'Discord', appUrl: 'discord://-/channels/@me', webUrl: 'https://discord.com/app' },
  telegram: { name: 'Telegram', appUrl: 'tg://', webUrl: 'https://web.telegram.org/', storePackage: 'TelegramMessengerLLP.TelegramDesktop_t4vj0pshhgkwm' },
  whatsapp: { name: 'WhatsApp', appUrl: 'whatsapp://', webUrl: 'https://web.whatsapp.com/', storePackage: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm' },
};

const findMessenger = (id) => (typeof id === 'string' && Object.prototype.hasOwnProperty.call(APPS, id) ? APPS[id] : null);

function isInstalled(m, { protocolHandler, existsSync, env }) {
  try {
    if (protocolHandler(m.appUrl)) return true;
  } catch { return true; } // не удалось узнать - пробуем открыть приложение (как при запуске игр)
  return !!(m.storePackage && env.LOCALAPPDATA && existsSync(path.join(env.LOCALAPPDATA, 'Packages', m.storePackage)));
}

// Что открывать, по порядку: веб-версия - замена, если приложения нет или оно не открылось.
function openTargets(m, installed) {
  const web = { target: 'web', url: m.webUrl };
  return installed ? [{ target: 'app', url: m.appUrl }, web] : [web];
}

module.exports = { APPS, findMessenger, isInstalled, openTargets };
