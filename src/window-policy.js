'use strict';
// Политика окна консольного режима (ADR 0002, раздел 7): чистый автомат без Electron.
// Принимает события (handle(event, data)) и возвращает список команд для main; main только исполняет их.
// Таймеры тоже на стороне main: команда { cmd: 'timer', id, ms } -> по истечении main вызывает handle('timer', { id }).
//
// Состояния: home (Big Picture, окно впереди), launching (запрошено внешнее действие), away (впереди другое окно / нас нет в фокусе),
//            normal (обычный режим или окно скрыто в трее).
//
// Команды: { cmd: 'fullscreen' }       - bounds основного монитора + setFullScreen(true)
//          { cmd: 'show' } { cmd: 'restore' } { cmd: 'minimize' } { cmd: 'flashFrame' }
//          { cmd: 'focus', force }     - force: забрать передний план у системы (ADR 0003 5.2), пользователь ждёт лаунчер
//                                        (автозапуск, «Открыть», второй запуск, удержание Start на геймпаде)
//          { cmd: 'topmost', value }   - setAlwaysOnTop(value, 'screen-saver')
//          { cmd: 'bringToFront', force } - restore, topmost(true), show, focus. Активация асинхронна: проверяем через таймер 'focus-check';
//                                        события focus не было - topmost(false) и flashFrame (topmost вернёт событие focus)
//          { cmd: 'enterBigPicture' }  - сообщение renderer
//          { cmd: 'timer', id, ms } / { cmd: 'cancelTimer', id }
//          { cmd: 'gameState', key, state } - событие для renderer ('away' | 'returned' | 'timeout')

const GUARD_MS = 60 * 1000;                 // окно удержания фокуса при --autostart (после показа)
const REFOCUS_DELAYS_MS = [1000, 3000, 6000, 6000, 6000, 6000]; // паузы перед попытками вернуть фокус (сколько пауз, столько и попыток)
const STABLE_FOCUS_MS = 3000;               // столько окно держало фокус - дальнейший уход считаем выбором пользователя, удержание кончено
const MIN_ALIVE_RETURN_MS = 30 * 1000;      // игра жила меньше - считаем загрузчиком и не возвращаемся
const MINIMIZE_CHECK_MS = 3000;             // внешнее не игровое действие: если фокус не ушёл - сворачиваемся

const LAUNCH_WAIT_MS = 20 * 1000;           // игра так и не забрала фокус (оверлей закрыт кнопкой B или ждёт): возвращаем home и topmost
const REFULLSCREEN_MS = 1500;               // повторный вход в fullscreen после «чужого» выхода из него (ТВ, смена дисплея)
const FOCUS_CHECK_MS = 700;                 // через сколько после bringToFront проверить, пришёл ли фокус

const NON_GAME_KINDS = ['store', 'folder', 'releases', 'help', 'install', 'messenger']; // открылись под нами без фокуса (install: клиент платформы)
const GAME_KINDS = ['game'];                                    // launch/launchExe
const MODAL_KINDS = ['modal'];                                  // вход Epic: дочернее окно, ничего не сворачиваем

function createPolicy({ now = () => Date.now(), autostart = false } = {}) {
  let state = 'normal';
  let bigPicture = false;
  let focused = false;
  let focusedAt = 0;        // когда получили фокус (первое событие focus подряд)
  let visible = false;
  let guardUntil = 0;
  let attempts = 0;
  let awayFrom = null;      // из какого состояния ушли в away: 'home' (потеряли фокус) или 'launching' (запустили игру)
  let activeKey = null;     // ключ игры, которую запустили из лаунчера (для 'away'/'returned')
  let minimized = false;    // мы сами свернули окно (кнопка / minimize-check): fullscreen не возвращаем, пока не покажут или не дадут фокус
  const timers = new Set(); // активные id таймеров

  const out = [];
  const emit = (c) => out.push(c);
  const setTimer = (id, ms) => { if (timers.has(id)) emit({ cmd: 'cancelTimer', id }); timers.add(id); emit({ cmd: 'timer', id, ms }); };
  const cancel = (id) => { if (timers.delete(id)) emit({ cmd: 'cancelTimer', id }); };
  const REFOCUS_DELAYS = REFOCUS_DELAYS_MS;
  const guardLive = () => autostart && guardUntil > 0 && now() < guardUntil && attempts < REFOCUS_DELAYS.length;
  const endGuard = () => { guardUntil = 0; cancel('refocus'); };
  const gameOnScreen = () => state === 'away' && awayFrom === 'launching' && !!activeKey; // игра, запущенная из лаунчера, на экране
  const endLaunchTimers = () => { cancel('minimize-check'); cancel('launch-wait'); };

  // force: true только там, где пользователь явно ждёт лаунчер: автозапуск, удержание после него, «Открыть», второй запуск.
  // Таймер ставим ДО команды: событие focus может прийти прямо во время неё и должно его отменить.
  // Окно выводим вперёд - оно больше не «свёрнутое нами», иначе focus-check промолчит и topmost без фокуса останется (BUG-1).
  function bringToFront(force) { minimized = false; setTimer('focus-check', FOCUS_CHECK_MS); emit({ cmd: 'bringToFront', force }); }

  function show() { emit({ cmd: 'restore' }); emit({ cmd: 'fullscreen' }); emit({ cmd: 'show' }); emit({ cmd: 'focus', force: true }); emit({ cmd: 'enterBigPicture' }); bigPicture = true; visible = true; minimized = false; }

  const handlers = {
    // Старт (любой способ): окно сразу на весь основной монитор; фокус и topmost придут событием focus.
    start() {
      bigPicture = true; visible = true; state = 'away';
      emit({ cmd: 'fullscreen' }); emit({ cmd: 'show' }); emit({ cmd: 'focus', force: autostart });
      if (autostart) { guardUntil = now() + GUARD_MS; attempts = 0; setTimer('refocus', REFOCUS_DELAYS[0]); } // фокус мог уйти, не успев прийти
    },
    focus() {
      const wasMinimized = minimized, wasState = state;
      if (!focused) focusedAt = now();
      focused = true; minimized = false;
      cancel('refocus');
      cancel('focus-check');
      cancel('launch-wait');
      if (!bigPicture) { state = 'normal'; return; }
      if (state === 'away' && activeKey) { emit({ cmd: 'gameState', key: activeKey, state: 'returned' }); }
      activeKey = null;
      awayFrom = null;
      // Пока мы были в away/свёрнуты, displayChange/leaveFullscreen/resume игнорировались (игра, свёрнутое окно): возврат всегда гарантирует fullscreen.
      // main.goFullscreen идемпотентен: если окно уже на весь основной монитор, ничего не делает.
      if (wasMinimized || wasState !== 'home') emit({ cmd: 'fullscreen' });
      emit({ cmd: 'topmost', value: true });
      state = 'home';
    },
    blur() {
      const was = state;
      // Фокус продержался и ушёл - пользователь сам переключился (пароль, браузер): больше не отбираем. Раньше - перехват автозагрузкой.
      if (focused && now() - focusedAt >= STABLE_FOCUS_MS) endGuard();
      focused = false;
      if (!bigPicture) return;
      if (was === 'home' || was === 'away' || was === 'launching') {
        emit({ cmd: 'topmost', value: false }); // видимое окно, забравшее фокус, не остаётся под нами
        if (was === 'launching' && activeKey) emit({ cmd: 'gameState', key: activeKey, state: 'away' });
        if (was === 'launching') endLaunchTimers();
        awayFrom = was === 'away' ? awayFrom : was;
        state = 'away';
        // Защита от окон автозагрузки (Steam, Discord, OneDrive): вернуть фокус, не больше 6 раз.
        if (was !== 'launching' && guardLive() && !timers.has('refocus')) setTimer('refocus', REFOCUS_DELAYS[attempts]);
      }
    },
    timer({ id } = {}) {
      const armed = timers.delete(id);
      if (id === 'focus-check') { // armed: отменённый таймер, успевший дойти, не в счёт
        if (armed && !focused && bigPicture && visible && !minimized) { emit({ cmd: 'topmost', value: false }); emit({ cmd: 'flashFrame' }); }
      } else if (id === 'refocus') {
        if (focused || !bigPicture || !visible || !guardLive()) return;
        attempts++;
        bringToFront(true);
        if (attempts < REFOCUS_DELAYS.length) setTimer('refocus', REFOCUS_DELAYS[attempts]);
      } else if (id === 'minimize-check') {
        if (state === 'launching' && focused) { emit({ cmd: 'topmost', value: false }); emit({ cmd: 'minimize' }); minimized = true; state = 'away'; }
      } else if (id === 'launch-wait') {
        // Игра не забрала фокус (или пользователь закрыл оверлей кнопкой B): возвращаем home и topmost, иначе окно остаётся под чужими.
        if (state === 'launching' && focused && bigPicture) {
          emit({ cmd: 'topmost', value: true }); state = 'home';
          if (activeKey) emit({ cmd: 'gameState', key: activeKey, state: 'timeout' }); // renderer сразу покажет «Игра не появилась?»
          activeKey = null;
        }
      } else if (id === 'refullscreen') {
        if (bigPicture && visible && !minimized && !gameOnScreen()) emit({ cmd: 'fullscreen' });
      }
    },
    // Внешнее действие из лаунчера. kind: 'game' | 'store' | 'folder' | 'releases' | 'help' | 'messenger' | 'modal'.
    externalAction({ kind, key } = {}) {
      endGuard();
      cancel('focus-check');
      emit({ cmd: 'topmost', value: false });
      if (!bigPicture) return;
      if (MODAL_KINDS.includes(kind)) return; // состояние не меняем: окно входа - дочернее
      endLaunchTimers();
      state = 'launching';
      activeKey = GAME_KINDS.includes(kind) && typeof key === 'string' ? key : null;
      if (NON_GAME_KINDS.includes(kind)) setTimer('minimize-check', MINIMIZE_CHECK_MS);
      else if (GAME_KINDS.includes(kind)) setTimer('launch-wait', LAUNCH_WAIT_MS);
    },
    // Внешнее действие не удалось (ошибка запуска): окно остаётся у нас, возвращаем topmost.
    externalCancel() {
      endLaunchTimers(); activeKey = null;
      if (state === 'launching' && focused && bigPicture) { emit({ cmd: 'topmost', value: true }); state = 'home'; }
    },
    // Прямой exe игры завершился. aliveMs - сколько он жил.
    gameExit({ aliveMs } = {}) {
      if (!bigPicture || !visible || focused || state === 'normal') return;
      if (!(aliveMs >= MIN_ALIVE_RETURN_MS)) return; // загрузчик или клиент (Galaxy): ничего не делаем
      bringToFront(false);
    },
    // Повторный запуск файла. autostart - в argv есть --autostart.
    secondInstance({ autostart: viaAutostart = false } = {}) {
      if (viaAutostart && (state === 'away' || state === 'launching') && !focused) return;
      handlers.open();
    },
    // «Открыть» из трея / второй экземпляр: показать, вернуть весь экран, фокус, Big Picture.
    open() { endGuard(); endLaunchTimers(); state = 'away'; activeKey = null; show(); },
    // Удержание Start на геймпаде (ADR 0005 5.5): пользователь сам зовёт лаунчер поверх чужого окна.
    // activeKey не сбрасываем: событие focus отправит 'returned' для игры на экране.
    padHotkey() {
      endGuard(); endLaunchTimers();
      if (focused) return;
      if (state === 'normal') state = 'away';
      emit({ cmd: 'restore' }); emit({ cmd: 'fullscreen' }); bringToFront(true); emit({ cmd: 'enterBigPicture' });
      bigPicture = true; visible = true;
    },
    // Пробуждение, разблокировка, смена мониторов: вернуть bounds; фокус - только если мы были впереди.
    refresh({ wasHome } = {}) {
      if (!visible || !bigPicture || minimized || gameOnScreen()) return; // свёрнуто или идёт игра: окно не трогаем
      emit({ cmd: 'fullscreen' });
      if (wasHome !== undefined ? wasHome : state === 'home') bringToFront(false);
    },
    // После сна/блокировки Windows сама забирает фокус (экран входа), поэтому «были впереди» = home или ушли в away прямо из home (не в игру).
    resume() { handlers.refresh({ wasHome: state === 'home' || (state === 'away' && awayFrom === 'home') }); },
    unlockScreen() { handlers.resume(); },
    displayChange() { handlers.refresh({ wasHome: false }); },
    // Окно вышло из fullscreen, хотя пользователь выйти не просил (ТВ выключен, сменился дисплей): Big Picture остаётся, возвращаем весь экран.
    // Осознанный выход (меню «Обычный режим», F11, ✕) идёт через renderer -> mode{bigPicture:false} раньше самого события, поэтому сюда не попадает.
    leaveFullscreen({ minimized: winMin = false } = {}) {
      if (!bigPicture || !visible || winMin || minimized || gameOnScreen()) return; // игра на экране; свёрнутое окно вернёт fullscreen при «Открыть»/resume
      emit({ cmd: 'fullscreen' });
      setTimer('refullscreen', REFULLSCREEN_MS); // системные события дисплея могут прийти позже, чем это
    },
    // Режим интерфейса: true - Big Picture, false - обычный режим.
    mode({ bigPicture: bp } = {}) {
      bigPicture = bp === true;
      if (!bigPicture) { endGuard(); endLaunchTimers(); cancel('refullscreen'); cancel('focus-check'); activeKey = null; emit({ cmd: 'topmost', value: false }); state = 'normal'; return; }
      if (focused) { emit({ cmd: 'topmost', value: true }); state = 'home'; } else state = 'away';
    },
    // Окно скрыто в трей.
    hidden() { minimized = false; endGuard(); endLaunchTimers(); cancel('refullscreen'); cancel('focus-check'); visible = false; focused = false; activeKey = null; emit({ cmd: 'topmost', value: false }); state = 'normal'; },
    // Окно свернули средствами Windows (Win+D, панель задач): удержание кончено, обратно не разворачиваем.
    osMinimize() { endGuard(); cancel('focus-check'); emit({ cmd: 'topmost', value: false }); },
    // Кнопка «Свернуть лаунчер» (renderer).
    minimize() { endGuard(); endLaunchTimers(); cancel('focus-check'); emit({ cmd: 'topmost', value: false }); emit({ cmd: 'minimize' }); minimized = true; if (bigPicture) state = 'away'; },
  };

  return {
    handle(event, data) {
      const h = Object.prototype.hasOwnProperty.call(handlers, event) ? handlers[event] : null;
      if (!h) throw new Error('Неизвестное событие окна: ' + event);
      out.length = 0;
      h(data);
      return out.splice(0);
    },
    get state() { return state; },
    get focused() { return focused; },
    get activeKey() { return activeKey; },
    get bigPicture() { return bigPicture; },
  };
}

module.exports = { createPolicy, LAUNCH_WAIT_MS, REFULLSCREEN_MS, GUARD_MS, FOCUS_CHECK_MS, REFOCUS_DELAYS_MS, STABLE_FOCUS_MS, MIN_ALIVE_RETURN_MS, MINIMIZE_CHECK_MS };
