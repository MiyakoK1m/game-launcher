// Дерево папок с пустыми .exe для ручной проверки на Windows и замера FS-46.
// node test/fixtures/make-pc-folders.js <новая пустая папка> [число игр, по умолчанию 200]
'use strict';
const fs = require('fs');
const path = require('path');

function make(dest, count = 200) {
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`Папка не пуста: ${dest}`);
  const put = (rel, size = 1) => { const f = path.join(dest, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(size)); };
  for (let i = 1; i <= count; i++) {
    const name = `Game ${String(i).padStart(3, '0')}`;
    const kind = i % 4;
    if (kind === 0) { put(`${name}/${name}.exe`, 100); put(`${name}/${name}_Data/level0`); put(`${name}/UnityCrashHandler64.exe`, 200); }
    if (kind === 1) { put(`${name}/${name}.exe`, 50); put(`${name}/Engine/Binaries/Win64/CrashReportClient.exe`); put(`${name}/Proj/Binaries/Win64/Proj-Win64-Shipping.exe`, 500); }
    if (kind === 2) { put(`${name}/game.exe`, 100); put(`${name}/unins000.exe`, 300); put(`${name}/_CommonRedist/vcredist_x64.exe`, 300); put(`${name}/config.exe`, 400); }
    if (kind === 3) { put(`${name}/bin/x64/play.exe`, 100); put(`${name}/EasyAntiCheat/EasyAntiCheat_Setup.exe`, 100); }
    for (let d = 0; d < 28; d++) put(`${name}/data/d${d}/file.bin`);
  }
  put('Игра_Ёж [repack]/ёж.exe');
  put('Только ярлыки/run.bat');
  put('loose-in-root.exe'); // FS-12: не игра
}

module.exports = { make };
if (require.main === module) {
  const [dest, n] = process.argv.slice(2);
  if (!dest) { console.error('Укажите новую пустую папку'); process.exit(1); }
  make(path.resolve(dest), Number(n) || 200);
  console.log('Готово:', path.resolve(dest));
}
