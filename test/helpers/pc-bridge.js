// Мост для test/e2e_pc_bridge.py: строки JSON в stdin -> IPC настоящего main.js -> ответ и новые события в stdout.
'use strict';
const readline = require('readline');
const { createWorld } = require('./pc-world');

const out = process.stdout.write.bind(process.stdout);
console.log = console.error = (...a) => process.stderr.write(`${a.join(' ')}\n`);

const tree = {
  'D:\\': {
    Games: {
      'Hollow Knight': { 'Hollow Knight.exe': 500, 'hk_dx9.exe': 90 },
      'Игра_Ёж [repack]': { bin: { 'ёж.exe': 70 } },
    },
  },
  'E:\\': { More: { Celeste: { 'Celeste.exe': 30 } } },
  'F:\\': { Old: { Retro: { 'retro.exe': 3 } } },
};
const world = createWorld({ tree, roots: ['D:\\Games'] });
let cursor = 0;

async function control(cmd, a) {
  if (cmd === '__poll') return null;
  if (cmd === '__chosen') world.chosen = a;
  else if (cmd === '__spawnError') world.spawnError = a;
  else if (cmd === '__delete') { // путь вида D:\Games\Name
    const [drive, ...segs] = a.split('\\');
    let cur = tree[`${drive}\\`];
    for (const s of segs.slice(0, -1)) cur = cur[s];
    delete cur[segs.pop()];
  } else if (cmd === '__exit') { for (const c of world.children.splice(0)) c.emit('exit', a, null); }
  else if (cmd === '__spawns') return world.spawns.map((s) => [s.file, s.args, s.opts.cwd]);
  return null;
}

(async () => {
  await world.h.ready();
  const rl = readline.createInterface({ input: process.stdin });
  for await (const line of rl) {
    const { channel, args = [] } = JSON.parse(line);
    const reply = {};
    try {
      reply.result = channel.startsWith('__') ? await control(channel, args[0]) : await world.h.invoke(channel, ...args);
    } catch (e) { reply.error = e.message; }
    reply.events = world.h.sent.slice(cursor);
    cursor = world.h.sent.length;
    out(`${JSON.stringify(reply)}\n`);
  }
  await world.dispose();
  process.exit(0);
})();
