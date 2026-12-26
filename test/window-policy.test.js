'use strict';
// Автомат окна консольного режима (src/window-policy.js): каждая строка таблицы ADR 0002 7.1 - отдельный тест.
const assert = require('assert');
const { createPolicy, LAUNCH_WAIT_MS, REFULLSCREEN_MS, GUARD_MS, REFOCUS_DELAYS_MS, STABLE_FOCUS_MS, FOCUS_CHECK_MS, MIN_ALIVE_RETURN_MS, MINIMIZE_CHECK_MS } = require('../src/window-policy');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('✓', name); } catch (e) { failed++; process.exitCode = 1; console.error('✗', name, '\n ', e); }
};
const names = (cmds) => cmds.map((c) => c.cmd + (c.value !== undefined ? ':' + c.value : '') + (c.state ? ':' + c.state : '') + (c.id ? ':' + c.id : ''));
const mk = (opts = {}) => {
  let t = 1000;
  const p = createPolicy({ now: () => t, ...opts });
  return { p, tick: (ms) => { t += ms; }, h: (e, d) => p.handle(e, d) };
};
// Окно в Big Picture, впереди и в фокусе.
const home = (opts) => { const x = mk(opts); x.h('start'); x.h('focus'); return x; };

test('Старт: bounds основного монитора, fullscreen, показ, фокус; до focus topmost нет', () => {
  const { p, h } = mk();
  assert.deepStrictEqual(names(h('start')), ['fullscreen', 'show', 'focus']);
  assert.strictEqual(p.state, 'away');
});
test('Фокус в Big Picture: topmost, состояние home', () => {
  const { p, h } = mk();
  h('start');
  assert.deepStrictEqual(names(h('focus')), ['fullscreen', 'topmost:true']);
  assert.strictEqual(p.state, 'home');
});
test('Потеря фокуса: topmost снимается сразу, состояние away', () => {
  const { p, h } = home();
  assert.deepStrictEqual(names(h('blur')), ['topmost:false']);
  assert.strictEqual(p.state, 'away');
});
test('Потеря и возврат фокуса без автозапуска: окно не отбирает фокус само', () => {
  const { h } = home();
  assert.deepStrictEqual(names(h('blur')), ['topmost:false']); // ни таймеров, ни bringToFront
});
test('Внешнее действие (игра): topmost снимается до действия, окно не сворачивается, состояние launching', () => {
  const { p, h } = home();
  assert.deepStrictEqual(names(h('externalAction', { kind: 'game', key: 'steam:1' })), ['topmost:false', 'timer:launch-wait']);
  assert.strictEqual(p.state, 'launching');
  assert.strictEqual(p.activeKey, 'steam:1');
});
test('Внешнее не игровое действие: за 3 с фокус не ушёл - minimize', () => {
  for (const kind of ['store', 'folder', 'releases', 'help', 'install', 'messenger']) {
    const { p, h } = home();
    assert.deepStrictEqual(names(h('externalAction', { kind })), ['topmost:false', 'timer:minimize-check'], kind);
    assert.strictEqual(h('externalAction', { kind }).find((c) => c.cmd === 'timer' && c.id === 'minimize-check').ms, MINIMIZE_CHECK_MS);
    assert.deepStrictEqual(names(h('timer', { id: 'minimize-check' })), ['topmost:false', 'minimize'], kind);
    assert.strictEqual(p.state, 'away');
  }
});
test('Внешнее не игровое действие: если фокус ушёл до таймера - не сворачиваем', () => {
  const { h } = home();
  h('externalAction', { kind: 'store' });
  assert.ok(names(h('blur')).includes('cancelTimer:minimize-check'));
  assert.deepStrictEqual(h('timer', { id: 'minimize-check' }), []);
});
test('Вход Epic (modal): только topmost:false, без сворачивания и без смены состояния', () => {
  const { p, h } = home();
  assert.deepStrictEqual(names(h('externalAction', { kind: 'modal' })), ['topmost:false']);
  assert.strictEqual(p.state, 'home');
});
test('Игра: потеря фокуса после запуска -> gameState away; возврат фокуса -> returned и topmost', () => {
  const { p, h } = home();
  h('externalAction', { kind: 'game', key: 'steam:7' });
  assert.deepStrictEqual(names(h('blur')), ['topmost:false', 'gameState:away', 'cancelTimer:launch-wait']);
  assert.deepStrictEqual(h('focus'), [{ cmd: 'gameState', key: 'steam:7', state: 'returned' }, { cmd: 'fullscreen' }, { cmd: 'topmost', value: true }]);
  assert.strictEqual(p.state, 'home'); assert.strictEqual(p.activeKey, null);
});
test('Прямой exe завершился, жил >= 30 с, окно не в фокусе: вернуть на передний план', () => {
  const { h } = home();
  h('externalAction', { kind: 'game', key: 'gog:1' }); h('blur');
  assert.deepStrictEqual(names(h('gameExit', { aliveMs: MIN_ALIVE_RETURN_MS })), ['timer:focus-check', 'bringToFront']);
});
test('Прямой exe завершился быстро (< 30 с): загрузчик/Galaxy, ничего не делаем', () => {
  const { h } = home();
  h('externalAction', { kind: 'game', key: 'gog:1' }); h('blur');
  assert.deepStrictEqual(h('gameExit', { aliveMs: MIN_ALIVE_RETURN_MS - 1 }), []);
  assert.deepStrictEqual(h('gameExit', {}), []);
});
test('Прямой exe завершился, окно уже в фокусе: ничего', () => {
  const { h } = home();
  assert.deepStrictEqual(h('gameExit', { aliveMs: 10 * 60000 }), []);
});
test('Автозапуск: потеря фокуса не по нашей команде - 6 попыток с паузами 1, 3, 6, 6, 6, 6 с в пределах 60 с', () => {
  const { p, h } = mk({ autostart: true });
  const st = h('start');
  assert.deepStrictEqual(names(st), ['fullscreen', 'show', 'focus', 'timer:refocus']);
  assert.deepStrictEqual(REFOCUS_DELAYS_MS, [1000, 3000, 6000, 6000, 6000, 6000]);
  assert.ok(REFOCUS_DELAYS_MS.reduce((a, b) => a + b) < GUARD_MS);
  assert.strictEqual(st[3].ms, REFOCUS_DELAYS_MS[0]);
  h('focus');                                   // в фокусе: таймер отменён
  const b = h('blur');                          // Steam забрал фокус
  assert.deepStrictEqual(names(b), ['topmost:false', 'timer:refocus']);
  assert.strictEqual(b.find((c) => c.cmd === 'timer').ms, 1000);
  for (let i = 1; i <= 6; i++) {
    const r = h('timer', { id: 'refocus' });
    assert.strictEqual(r.filter((c) => c.cmd === 'bringToFront' && c.force).length, 1, 'попытка ' + i);
    const next = r.find((c) => c.cmd === 'timer' && c.id === 'refocus');
    assert.strictEqual(next && next.ms, REFOCUS_DELAYS_MS[i], 'пауза после попытки ' + i);
  }
  assert.deepStrictEqual(h('timer', { id: 'refocus' }), [], 'седьмой нет');
  assert.strictEqual(p.state, 'away');
});

// Один перехват: окно получает фокус, держит его ms и теряет. Возвращает команды на blur.
const grab = (x, ms) => { x.h('focus'); x.tick(ms); return x.h('blur'); };
const retry = (x) => x.h('timer', { id: 'refocus' }).filter((c) => c.cmd === 'bringToFront').length;

test('Перехваты Steam, Discord и обновляторов (фокус < 3 с): 5 подряд отбиваются с force', () => {
  const x = mk({ autostart: true }); x.h('start');
  for (let i = 0; i < 5; i++) {
    assert.ok(names(grab(x, i % 2 ? STABLE_FOCUS_MS - 1 : 200)).includes('timer:refocus'), 'перехват ' + (i + 1));
    x.tick(REFOCUS_DELAYS_MS[i]);
    assert.strictEqual(retry(x), 1, 'возврат ' + (i + 1));
  }
});
test('Перехваты: лимит 6 за окно удержания, на седьмой возврата нет', () => {
  const x = mk({ autostart: true }); x.h('start');
  for (let i = 0; i < 6; i++) { grab(x, 100); x.tick(REFOCUS_DELAYS_MS[i]); assert.strictEqual(retry(x), 1, String(i + 1)); }
  assert.deepStrictEqual(names(grab(x, 100)), ['topmost:false']);
  assert.strictEqual(retry(x), 0);
});
test('Фокус держался >= 3 с и ушёл: пользователь переключился сам, удержание кончено навсегда', () => {
  for (const ms of [STABLE_FOCUS_MS, 10000]) {
    const x = mk({ autostart: true }); x.h('start');
    assert.deepStrictEqual(names(grab(x, ms)), ['topmost:false']);
    assert.strictEqual(retry(x), 0);
    assert.deepStrictEqual(names(grab(x, 100)), ['topmost:false'], 'и следующие быстрые перехваты не отбиваются');
    assert.strictEqual(retry(x), 0);
  }
});
test('Отбитый перехват, затем >= 3 с фокуса: следующий уход уже не отбивается', () => {
  const x = mk({ autostart: true }); x.h('start');
  grab(x, 100); x.tick(1000); assert.strictEqual(retry(x), 1);
  assert.deepStrictEqual(names(grab(x, STABLE_FOCUS_MS)), ['topmost:false']);
  assert.strictEqual(retry(x), 0);
});
test('Повторное событие focus без blur не обнуляет отсчёт 3 с', () => {
  const x = mk({ autostart: true }); x.h('start'); x.h('focus'); x.tick(2000);
  assert.deepStrictEqual(names(grab(x, 1000)), ['topmost:false']);
});
test('Обычный режим и сворачивание (кнопкой или средствами Windows) кончают удержание', () => {
  for (const [name, leave] of [['обычный режим', (x) => { x.h('mode', { bigPicture: false }); x.h('mode', { bigPicture: true }); }],
    ['кнопка', (x) => x.h('minimize')], ['Windows', (x) => x.h('osMinimize')]]) {
    const x = mk({ autostart: true }); x.h('start'); x.h('focus'); x.h('blur');
    leave(x);
    assert.strictEqual(retry(x), 0, name);
    grab(x, 100);
    assert.strictEqual(retry(x), 0, name);
  }
});
test('Автозапуск: фокус вернулся сам - таймер отменяется, попыток не тратим', () => {
  const { h } = mk({ autostart: true });
  h('start'); h('focus'); h('blur');
  assert.ok(names(h('focus')).includes('topmost:true'));
  assert.deepStrictEqual(h('timer', { id: 'refocus' }), []);
});
test('Автозапуск: через 60 с защита не действует', () => {
  const { h, tick } = mk({ autostart: true });
  h('start'); h('focus'); tick(GUARD_MS + 1);
  assert.deepStrictEqual(names(h('blur')), ['topmost:false']);
});
test('Автозапуск: первое внешнее действие снимает защиту (игра - не помеха)', () => {
  const { h } = mk({ autostart: true });
  h('start'); h('focus');
  h('externalAction', { kind: 'game', key: 'steam:1' });
  assert.deepStrictEqual(names(h('blur')), ['topmost:false', 'gameState:away', 'cancelTimer:launch-wait']);
  assert.deepStrictEqual(h('timer', { id: 'refocus' }), []);
});
test('Без --autostart потеря фокуса никогда не запускает возврат', () => {
  const { h } = mk();
  h('start'); h('focus'); h('blur');
  assert.deepStrictEqual(h('timer', { id: 'refocus' }), []);
});
test('second-instance (обычный): показать, fullscreen, фокус, Big Picture', () => {
  const { h } = home(); h('blur');
  assert.deepStrictEqual(names(h('secondInstance', { autostart: false })), ['restore', 'fullscreen', 'show', 'focus', 'enterBigPicture']);
});
test('second-instance с --autostart, окно не в фокусе (away/launching): ничего (AC-29)', () => {
  const a = home(); a.h('blur');
  assert.deepStrictEqual(a.h('secondInstance', { autostart: true }), []);
  const b = home(); b.h('externalAction', { kind: 'game', key: 'x:1' }); b.h('blur');
  assert.strictEqual(b.p.state, 'away');
  const c = home(); c.h('externalAction', { kind: 'game', key: 'x:1' });
  assert.strictEqual(c.p.state, 'launching');
  assert.deepStrictEqual(c.h('secondInstance', { autostart: true }).length, 6, 'launching, но окно ещё в фокусе - показываем');
  assert.deepStrictEqual(b.h('secondInstance', { autostart: true }), []);
});
test('second-instance с --autostart, окно в трее (normal): показываем', () => {
  const { h } = home(); h('hidden');
  assert.ok(names(h('secondInstance', { autostart: true })).includes('enterBigPicture'));
});
test('second-instance при запущенной игре без --autostart: окно возвращается (AC-28)', () => {
  const { p, h } = home(); h('externalAction', { kind: 'game', key: 'x:1' }); h('blur');
  assert.ok(names(h('secondInstance', { autostart: false })).includes('focus'));
  assert.strictEqual(p.activeKey, null);
});
test('resume / unlock-screen: bounds; фокус возвращаем только если были впереди', () => {
  const a = home();
  assert.deepStrictEqual(names(a.h('resume')), ['fullscreen', 'timer:focus-check', 'bringToFront']);
  assert.deepStrictEqual(names(a.h('unlockScreen')), ['fullscreen', 'cancelTimer:focus-check', 'timer:focus-check', 'bringToFront']);
  // сон/блокировка забрали фокус (blur из home): после пробуждения возвращаем
  const b = home(); b.h('blur');
  assert.deepStrictEqual(names(b.h('resume')), ['fullscreen', 'timer:focus-check', 'bringToFront']);
  // игра на переднем плане: окно и фокус не трогаем
  const c = home(); c.h('externalAction', { kind: 'game', key: 'steam:1' }); c.h('blur');
  assert.deepStrictEqual(c.h('resume'), []);
  assert.deepStrictEqual(c.h('unlockScreen'), []);
});
test('Смена мониторов: только bounds и fullscreen, фокус не трогаем', () => {
  const { h } = home();
  assert.deepStrictEqual(names(h('displayChange')), ['fullscreen']);
});
test('Окно скрыто или обычный режим: resume и смена мониторов ничего не делают', () => {
  const a = home(); a.h('hidden');
  assert.deepStrictEqual(a.h('resume'), []); assert.deepStrictEqual(a.h('displayChange'), []);
  const b = home(); b.h('mode', { bigPicture: false });
  assert.deepStrictEqual(b.h('resume'), []);
});
test('Обычный режим: topmost снят, состояние normal, фокус topmost не включает', () => {
  const { p, h } = home();
  assert.deepStrictEqual(names(h('mode', { bigPicture: false })), ['topmost:false']);
  assert.strictEqual(p.state, 'normal');
  assert.deepStrictEqual(h('focus'), []);
  assert.deepStrictEqual(names(h('blur')), []);
});
test('Возврат в Big Picture из обычного режима: если окно в фокусе - сразу topmost', () => {
  const { p, h } = home(); h('mode', { bigPicture: false }); h('focus');
  assert.deepStrictEqual(names(h('mode', { bigPicture: true })), ['topmost:true']);
  assert.strictEqual(p.state, 'home');
});
test('Сворачивание в трей: topmost снят, normal; «Открыть» возвращает Big Picture', () => {
  const { p, h } = home();
  assert.deepStrictEqual(names(h('hidden')), ['topmost:false']);
  assert.strictEqual(p.state, 'normal');
  assert.deepStrictEqual(names(h('open')), ['restore', 'fullscreen', 'show', 'focus', 'enterBigPicture']);
  assert.deepStrictEqual(names(h('focus')), ['fullscreen', 'topmost:true']);
});
test('Кнопка «Свернуть лаунчер»: topmost снят, minimize, состояние away', () => {
  const { p, h } = home();
  assert.deepStrictEqual(names(h('minimize')), ['topmost:false', 'minimize']);
  assert.strictEqual(p.state, 'away');
});
test('Ошибка внешнего действия: окно остаётся впереди, topmost возвращается', () => {
  const { p, h } = home();
  h('externalAction', { kind: 'game', key: 'x:1' });
  assert.deepStrictEqual(names(h('externalCancel')), ['cancelTimer:launch-wait', 'topmost:true']);
  assert.strictEqual(p.state, 'home'); assert.strictEqual(p.activeKey, null);
  // фокус уже ушёл — состояние не трогаем
  const b = home(); b.h('externalAction', { kind: 'game', key: 'x:1' }); b.h('blur');
  assert.deepStrictEqual(b.h('externalCancel'), []);
});
test('Установка (install): не игровое действие - activeKey нет, «returned» не шлём', () => {
  const { p, h } = home();
  h('externalAction', { kind: 'install', key: 'steam:5' });
  assert.strictEqual(p.state, 'launching'); assert.strictEqual(p.activeKey, null);
  h('blur');
  assert.ok(!names(h('focus')).some((n) => n.startsWith('gameState')));
});
test('Оверлей закрыт кнопкой B, игра не появилась: через LAUNCH_WAIT_MS автомат возвращается в home с topmost', () => {
  const { p, h } = home();
  const t = h('externalAction', { kind: 'game', key: 'x:1' }).find((c) => c.cmd === 'timer' && c.id === 'launch-wait');
  assert.strictEqual(t.ms, LAUNCH_WAIT_MS);
  assert.deepStrictEqual(names(h('timer', { id: 'launch-wait' })), ['topmost:true', 'gameState:timeout']);
  assert.strictEqual(p.state, 'home'); assert.strictEqual(p.activeKey, null);
});
test('launch-wait: если игра уже забрала фокус (away) или окно скрыто - таймер ничего не делает', () => {
  const a = home(); a.h('externalAction', { kind: 'game', key: 'x:1' }); a.h('blur');
  assert.deepStrictEqual(a.h('timer', { id: 'launch-wait' }), []); assert.strictEqual(a.p.state, 'away');
  const b = home(); b.h('externalAction', { kind: 'game', key: 'x:1' }); b.h('hidden');
  assert.deepStrictEqual(b.h('timer', { id: 'launch-wait' }), []); assert.strictEqual(b.p.state, 'normal');
});
test('Выход из fullscreen не по воле пользователя (ТВ, смена дисплея): fullscreen возвращается, Big Picture остаётся', () => {
  const { p, h } = home();
  const cmds = h('leaveFullscreen', { minimized: false });
  assert.deepStrictEqual(names(cmds), ['fullscreen', 'timer:refullscreen']);
  assert.strictEqual(cmds[1].ms, REFULLSCREEN_MS);
  assert.strictEqual(p.bigPicture, true); assert.strictEqual(p.state, 'home');
  assert.deepStrictEqual(names(h('timer', { id: 'refullscreen' })), ['fullscreen']); // повтор на случай, когда система ещё не успокоилась
  // после этого displayChange (500 мс спустя) делает свою часть
  assert.deepStrictEqual(names(h('displayChange')), ['fullscreen']);
});
test('Осознанный выход (mode{bigPicture:false} раньше события) и скрытое/свёрнутое окно: fullscreen не возвращается', () => {
  const a = home(); a.h('mode', { bigPicture: false });
  assert.strictEqual(a.p.bigPicture, false);
  assert.deepStrictEqual(a.h('leaveFullscreen'), []);
  const b = home(); b.h('hidden');
  assert.deepStrictEqual(b.h('leaveFullscreen'), []);
  const c = home();
  assert.deepStrictEqual(c.h('leaveFullscreen', { minimized: true }), []);
  // отложенный повтор отменяется при переходе в обычный режим
  const d = home(); d.h('leaveFullscreen');
  assert.ok(names(d.h('mode', { bigPicture: false })).includes('cancelTimer:refullscreen'));
  assert.deepStrictEqual(d.h('timer', { id: 'refullscreen' }), []);
});
test('Неизвестное событие - ошибка (опечатки в main не молчат)', () => {
  assert.throws(() => mk().h('nope'), /Неизвестное/);
  assert.throws(() => mk().h('constructor'), /Неизвестное/);
});

test('Игра запущена из лаунчера: displayChange / resume / refullscreen / leaveFullscreen окно не трогают; после возврата - как обычно', () => {
  const { h } = home();
  h('externalAction', { kind: 'game', key: 'steam:1' }); h('blur');
  for (const e of ['displayChange', 'resume', 'unlockScreen', 'leaveFullscreen']) assert.deepStrictEqual(h(e), [], e);
  assert.deepStrictEqual(h('timer', { id: 'refullscreen' }), []);
  // игра закрыта, лаунчер снова в фокусе: пропущенная смена разрешения компенсируется fullscreen до topmost
  assert.deepStrictEqual(names(h('focus')), ['gameState:returned', 'fullscreen', 'topmost:true']);
  assert.deepStrictEqual(names(h('displayChange')), ['fullscreen']);
});
test('Свёрнутое окно развернули кнопкой панели задач: focus -> fullscreen до topmost', () => {
  const { h } = home(); h('minimize'); h('blur');
  assert.deepStrictEqual(names(h('focus')), ['fullscreen', 'topmost:true']);
});
test('Фокус в уже home (повторный focus без ухода): fullscreen не дублируется', () => {
  const { h } = home();
  assert.deepStrictEqual(names(h('focus')), ['topmost:true']);
});
test('Потеря фокуса не из игры (home -> away): resume по-прежнему возвращает окно', () => {
  const { h } = home(); h('blur');
  assert.deepStrictEqual(names(h('displayChange')), ['fullscreen']);
});
test('Окно свёрнуто (кнопка / minimize-check): displayChange, resume и refullscreen его не трогают, пока не откроют', () => {
  const a = home(); a.h('minimize'); a.h('blur');
  for (const e of ['displayChange', 'resume', 'unlockScreen', 'leaveFullscreen']) assert.deepStrictEqual(a.h(e), [], e);
  assert.deepStrictEqual(a.h('timer', { id: 'refullscreen' }), []);
  assert.ok(names(a.h('open')).includes('fullscreen')); // «Открыть» возвращает весь экран
  assert.deepStrictEqual(names(a.h('displayChange')), ['fullscreen']);
  const b = home(); b.h('externalAction', { kind: 'store' }); b.h('timer', { id: 'minimize-check' });
  assert.deepStrictEqual(b.h('displayChange'), []);
});
test('launch-wait: возврат home шлёт gameState timeout для этой игры', () => {
  const { h } = home();
  h('externalAction', { kind: 'game', key: 'x:9' });
  assert.deepStrictEqual(h('timer', { id: 'launch-wait' }), [{ cmd: 'topmost', value: true }, { cmd: 'gameState', key: 'x:9', state: 'timeout' }]);
  const b = home(); b.h('externalAction', { kind: 'store' });
  assert.ok(!names(b.h('externalCancel')).some((n) => n.startsWith('gameState')));
});


// ---- ADR 0003 5.2: force и отложенная проверка фокуса ----
const forced = (cmds) => cmds.filter((c) => c.cmd === 'focus' || c.cmd === 'bringToFront').map((c) => c.force);

test('force: старт при автозапуске, refocus, «Открыть», второй запуск', () => {
  assert.deepStrictEqual(forced(mk({ autostart: true }).h('start')), [true]);
  assert.deepStrictEqual(forced(mk().h('start')), [false]);
  const a = mk({ autostart: true }); a.h('start');
  for (let i = 0; i < 6; i++) assert.deepStrictEqual(forced(a.h('timer', { id: 'refocus' })), [true]);
  const b = home(); b.h('hidden');
  assert.deepStrictEqual(forced(b.h('open')), [true]);
  b.h('blur');
  assert.deepStrictEqual(forced(b.h('secondInstance', { autostart: false })), [true]);
});
test('force: никогда в gameExit / refresh / resume / unlockScreen / displayChange (и при автозапуске)', () => {
  for (const autostart of [false, true]) {
    const g = home({ autostart }); g.h('externalAction', { kind: 'game', key: 'x:1' }); g.h('blur');
    assert.deepStrictEqual(forced(g.h('gameExit', { aliveMs: 60000 })), [false]);
    const x = home({ autostart });
    for (const e of ['resume', 'unlockScreen']) assert.deepStrictEqual(forced(x.h(e)), [false], e);
    assert.deepStrictEqual(forced(x.h('refresh', { wasHome: true })), [false]);
    assert.deepStrictEqual(forced(x.h('displayChange')), []);
  }
});
test('focus-check без focus: topmost снят и мигание; таймер 700 мс ставится раньше bringToFront', () => {
  const { h } = home(); h('blur');
  const cmds = h('resume');
  assert.strictEqual(cmds.find((c) => c.id === 'focus-check').ms, FOCUS_CHECK_MS);
  assert.strictEqual(FOCUS_CHECK_MS, 700);
  assert.deepStrictEqual(names(h('timer', { id: 'focus-check' })), ['topmost:false', 'flashFrame']);
});
test('focus до таймера: focus-check отменён; опоздавшее срабатывание ничего не делает', () => {
  const { h } = home(); h('blur'); h('resume');
  assert.ok(names(h('focus')).includes('cancelTimer:focus-check'));
  h('blur');
  assert.deepStrictEqual(h('timer', { id: 'focus-check' }), []);
});
test('focus-check отменяется внешним действием, сворачиванием, треем и обычным режимом; в фокусе - не мигает', () => {
  for (const [e, d] of [['externalAction', { kind: 'game', key: 'x:1' }], ['minimize'], ['hidden'], ['mode', { bigPicture: false }]]) {
    const x = home(); x.h('blur'); x.h('resume');
    assert.ok(names(x.h(e, d)).includes('cancelTimer:focus-check'), e);
    assert.deepStrictEqual(x.h('timer', { id: 'focus-check' }), [], e);
  }
  const y = home(); y.h('resume'); // уже в фокусе: событие focus не придёт
  assert.deepStrictEqual(y.h('timer', { id: 'focus-check' }), []);
});

// ---- ADR 0005 5.5: удержание Start на геймпаде ----
const PAD = ['restore', 'fullscreen', 'timer:focus-check', 'bringToFront', 'enterBigPicture'];

test('padHotkey в фокусе: команд окна нет', () => {
  const { p, h } = home();
  assert.deepStrictEqual(h('padHotkey'), []);
  assert.strictEqual(p.state, 'home');
});
test('padHotkey из away, трея, свёрнутого и обычного режима: на весь экран, bringToFront(force), Big Picture', () => {
  for (const [name, prepare] of [
    ['away', (x) => x.h('blur')],
    ['трей', (x) => x.h('hidden')],
    ['свёрнуто', (x) => { x.h('minimize'); x.h('blur'); }],
    ['обычный режим', (x) => { x.h('mode', { bigPicture: false }); x.h('blur'); }],
  ]) {
    const x = home(); prepare(x);
    const cmds = x.h('padHotkey');
    assert.deepStrictEqual(names(cmds), PAD, name);
    assert.strictEqual(cmds.find((c) => c.cmd === 'bringToFront').force, true);
    assert.strictEqual(x.p.state, 'away');
    assert.strictEqual(x.p.bigPicture, true);
    x.h('focus');
    assert.strictEqual(x.p.state, 'home', name);
  }
});
test('padHotkey поверх игры из лаунчера: activeKey сохранён, по focus уходит returned', () => {
  const { p, h } = home();
  h('externalAction', { kind: 'game', key: 'steam:7' }); h('blur');
  h('padHotkey');
  assert.strictEqual(p.activeKey, 'steam:7');
  assert.deepStrictEqual(h('focus').find((c) => c.cmd === 'gameState'), { cmd: 'gameState', key: 'steam:7', state: 'returned' });
});
test('padHotkey: Windows не отдал фокус - topmost снят и мигание', () => {
  const { h } = home(); h('blur'); h('padHotkey');
  assert.deepStrictEqual(names(h('timer', { id: 'focus-check' })), ['topmost:false', 'flashFrame']);
});
test('padHotkey прекращает удержание автозапуска и таймеры запуска', () => {
  const a = mk({ autostart: true }); a.h('start');
  assert.ok(names(a.h('padHotkey')).includes('cancelTimer:refocus'));
  a.h('focus'); a.tick(100);
  assert.ok(!names(a.h('blur')).includes('timer:refocus'));
  assert.deepStrictEqual(a.h('timer', { id: 'refocus' }), []);
  for (const [kind, id] of [['game', 'launch-wait'], ['store', 'minimize-check']]) {
    const x = home(); x.h('externalAction', { kind, key: 'x:1' });
    assert.ok(names(x.h('padHotkey')).includes('cancelTimer:' + id), id);
  }
});

console.log(`\n${passed} passed, ${failed} failed (window-policy.test.js)`);
