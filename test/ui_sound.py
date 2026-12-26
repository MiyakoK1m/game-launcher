#!/usr/bin/env python3
"""UI-тест звуков интерфейса (docs/specs/sounds.md), Playwright + Chrome, заглушка window.api.
Шпион - хук GLSound.onPlay: имя реально проигранного звука.
Запуск: python3 test/ui_sound.py   (ONLY=bp_pad,normal - выборочно; код возврата != 0 при падении)"""
import asyncio, json, os, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

def mk(gid, title, **kw):
    d = dict(platform='steam', id=gid, title=title, installed=True, owned=True, launch={'type': 'url', 'url': 'x'})
    d.update(kw); return d

LIB = [mk(str(i), f'Game {i:02}', genres=['rpg'], lastPlayed=1_700_000_000_000 - i) for i in range(1, 13)]
LIB.append(mk('d1', 'Own', platform='pc', lastPlayed=1_600_000_000_000, pc={'manual': False}))

MOCK = r"""
window.__pad={buttons:Array.from({length:17},()=>({pressed:false,value:0})),axes:[0,0,0,0],id:'Xbox Controller',mapping:'standard',connected:true};
navigator.getGamepads=()=>[window.__pad]; window.__focus=true; document.hasFocus=()=>window.__focus;
window.__snd=[]; window.__soft=[]; window.__ctxs=[];
const Real=window.AudioContext;
window.AudioContext=class extends Real{constructor(){super(); window.__ctxs.push(this)}};
Object.defineProperty(window,'GLSound',{configurable:true,get(){return window.__gl},set(v){window.__gl=v; v.onPlay=(n,o)=>{window.__snd.push(n); window.__soft.push(!!o.soft)}}});
const games=__GAMES__;
const lib=()=>({games:games.map(g=>({...g})),notes:[],scannedAt:Date.now()});
window.api={getState:async()=>({library:lib(),settings:{steamApiKeySet:false,steamId:'',epicUser:null,extraGameDirs:[]}}),
 scan:async()=>{if(window.__scanFail) throw new Error('сбой'); return lib()}, saveSettings:async s=>s,
 run:async()=>{if(window.__runDelay) await new Promise(f=>setTimeout(f,window.__runDelay)); return window.__runRes||{ok:true}},
 getPcFolders:async()=>({folders:[],manual:[],excluded:[]}), onLibraryUpdated:cb=>{window.__cbLib=cb},
 // как main: библиотека обновляется раньше ответа
 hidePcGame:async()=>{await new Promise(f=>setTimeout(f,20)); const l=lib(); l.games=l.games.filter(g=>g.platform!=='pc'); window.__cbLib(l); await new Promise(f=>setTimeout(f,30)); return {ok:true}},
 onProgress:()=>{}, setFullScreen:async()=>true, onGameState:cb=>{window.__gs=cb} };
"""

A, B, X, Y, LB, RB, START, UP, DOWN, LEFT, RIGHT = 0, 1, 2, 3, 4, 5, 9, 12, 13, 14, 15

def check(c, m):
    if not c: raise AssertionError(m)

async def page(b, errs, pre='', bp=True):
    ctx = await b.new_context(viewport={'width': 1280, 'height': 800})
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    await pg.add_init_script(MOCK.replace('__GAMES__', json.dumps(LIB)) + pre)
    await pg.goto(URL)
    await pg.wait_for_timeout(500)
    if not bp:
        await pg.evaluate('bpExit()'); await pg.wait_for_timeout(100); await take(pg)
    return pg

async def take(pg):
    return await pg.evaluate('window.__snd.splice(0)')

async def expect(pg, want, what):
    await pg.wait_for_timeout(100)
    got = await take(pg)
    check(got == want, f'{what}: ждали {want}, получили {got}')

async def pad(pg, i, want=None, what=''):
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=true'); await pg.wait_for_timeout(50)
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=false'); await pg.wait_for_timeout(50)
    if want is not None: await expect(pg, want, what or f'кнопка {i}')

async def key(pg, k, want, what=''):
    await pg.keyboard.press(k); await expect(pg, want, what or k)

async def click(pg, sel, want, what=''):
    await pg.click(sel); await expect(pg, want, what or sel)

focused = lambda pg, sel: pg.evaluate(f"(document.querySelector('{sel} .focused')||{{}}).textContent")

async def pad_to(pg, sel, prefix):
    for _ in range(20):
        if (await focused(pg, sel) or '').startswith(prefix): break
        await pad(pg, DOWN)
    check((await focused(pg, sel) or '').startswith(prefix), f'нет пункта {prefix}')
    await take(pg)

async def t_bp_pad(b, errs):
    pg = await page(b, errs)
    await expect(pg, [], 'стартовый вход и фоновый скан')
    await pg.evaluate("window.dispatchEvent(Object.assign(new Event('gamepadconnected'),{gamepad:window.__pad}))")
    await expect(pg, [], 'подключение геймпада')
    await pad(pg, RIGHT, ['move']); await pad(pg, LEFT, ['move']); await pad(pg, LEFT, [], 'край списка')
    await pad(pg, B, [], 'B на главном экране')
    await pad(pg, RB, ['tab']); await pad(pg, LB, ['tab'])
    await pad(pg, A, ['open'], 'карточка'); await pad(pg, DOWN, ['move']); await pad(pg, B, ['back'])
    await pad(pg, Y, ['open'], 'поиск'); await pad(pg, A, ['key'], 'ввод'); await pad(pg, X, ['key'], 'стирание')
    await pad(pg, X, [], 'стирать нечего'); await pad(pg, RB, ['tab'], 'раскладка')
    await pad(pg, UP, ['move']); await pad(pg, UP, ['tab'], 'зона чипов')
    await pad(pg, A, ['select'], 'фильтр'); await pad(pg, B, ['tab'], 'к клавиатуре'); await pad(pg, B, ['back'], 'закрыть поиск')
    await pad(pg, START, ['open'], 'меню'); await pad(pg, DOWN, ['move'])
    await pad_to(pg, '.bp-menu-list', 'Звуки')
    check(await focused(pg, '.bp-menu-list') == 'Звуки: средне', 'по умолчанию средне')
    for label, want in (('громко', ['select']), ('выключены', []), ('тихо', ['select'])):
        await pad(pg, A, want, f'уровень {label}')
        check(await focused(pg, '.bp-menu-list') == f'Звуки: {label}', f'подпись: {await focused(pg, ".bp-menu-list")}')
    check(await pg.evaluate("localStorage.getItem('soundLevel')") == 'low', 'сохранено')
    await pad_to(pg, '.bp-menu-list', 'Игры без'); await pad(pg, A, ['open'], 'папки'); await pad(pg, B, ['back'], 'из папок в меню')
    await pad(pg, B, ['back'], 'закрыть меню')
    # удержание направления: автоповтор тише
    await pg.evaluate('window.__soft.length=0')
    await pg.evaluate(f'window.__pad.buttons[{RIGHT}].pressed=true'); await pg.wait_for_timeout(800)
    await pg.evaluate(f'window.__pad.buttons[{RIGHT}].pressed=false'); await pg.wait_for_timeout(100)
    soft = await pg.evaluate('window.__soft')
    check(len(soft) > 2 and soft[0] is False and all(soft[1:]), f'автоповтор: {soft}')
    await take(pg)

async def t_bp_actions(b, errs):
    pg = await page(b, errs)
    await take(pg)
    await pad(pg, X, ['launch'], 'запуск'); await pad(pg, B, ['back'], 'закрыть оверлей')
    await pg.evaluate("window.__runDelay=150; window.__runRes={ok:false,message:'нет'}")
    await pg.evaluate(f'window.__pad.buttons[{X}].pressed=true'); await pg.wait_for_timeout(50)
    await pg.evaluate(f'window.__pad.buttons[{X}].pressed=false'); await pg.wait_for_timeout(250)
    await expect(pg, ['launch', 'error'], 'ошибка запуска')
    await pad(pg, B, ['back'])
    await pg.evaluate("window.__runDelay=0; window.__runRes=null")
    await pad(pg, X, ['launch'])
    await pg.evaluate("window.__gs({key:bp.launch.key,state:'exited',code:1})")
    await expect(pg, ['error'], 'игра упала'); await pad(pg, A, ['back'])
    await pad(pg, A, ['open'])
    await pad_to(pg, '.bp-d-actions', '☆'); await pad(pg, A, ['on'], 'в избранное'); await pad(pg, A, ['select'], 'отметка снята')
    await pad(pg, START, ['open'], 'меню поверх карточки'); await pad(pg, START, ['back'])
    await pad(pg, B, ['back'])
    await pad(pg, START, ['open']); await pad_to(pg, '.bp-menu-list', 'Обновить'); await pg.evaluate("window.__scanFail=false")
    await pg.evaluate("window.api.scan=(s=>async()=>{await new Promise(f=>setTimeout(f,200)); return s()})(window.api.scan)")
    await pad(pg, A); await pg.wait_for_timeout(300)
    await expect(pg, ['back', 'done'], 'обновление из меню')
    await pad(pg, START, ['open']); await pad_to(pg, '.bp-menu-list', 'Обычный'); await pad(pg, A, ['back'], 'выход из Big Picture')
    await pad(pg, START, ['open'], 'вход по Start')

async def t_bp_kbd_mouse(b, errs):
    pg = await page(b, errs)
    await take(pg)
    await key(pg, 'ArrowRight', ['move']); await key(pg, 'Backspace', [], 'Backspace на главном экране')
    await key(pg, 'Enter', ['open']); await key(pg, 'Escape', ['back'])
    await key(pg, 'Escape', ['open'], 'меню'); await key(pg, 'Escape', ['back'])
    await key(pg, 'e', ['tab']); await key(pg, 'q', ['tab'])
    await key(pg, '/', ['open'], 'поиск'); await key(pg, 'g', ['key']); await key(pg, 'Backspace', ['key']); await key(pg, 'Escape', ['back'])
    await click(pg, '#bpGrid .bp-card[data-i="3"]', ['open'], 'клик по карточке')
    await click(pg, '.bp-d-actions .bp-btn:has-text("Назад")', ['back'])
    await click(pg, '#bpTabs .bp-tab[data-tab="2"]', ['tab'])
    await click(pg, '#bpExitBtn', ['back'], 'крестик')
    await click(pg, '#btnBigPicture', ['open'], 'кнопка Big Picture')
    await key(pg, 'F11', ['back']); await key(pg, 'F11', ['open'])

async def t_search_values(b, errs):  # значение важнее зоны
    pg = await page(b, errs)
    await key(pg, '/', ['open'])
    await click(pg, '#bpSChips [data-f=installed]', ['select'], 'чип мышью')
    await click(pg, '#bpKb .bp-key', ['key'], 'экранная клавиша мышью')
    await key(pg, 'Delete', ['key']); await key(pg, 'Tab', ['tab']); await key(pg, 'g', ['key'], 'печать при фокусе на чипах')

async def t_pc_hide(b, errs):
    pg = await page(b, errs)
    await click(pg, '#bpGrid .bp-card:has-text("Own")', ['open'])
    await click(pg, '.bp-d-actions .bp-btn:has-text("Это не игра")', ['open'])
    await pad(pg, DOWN, ['move']); await pad(pg, A); await pg.wait_for_timeout(100); await expect(pg, ['back'], 'скрыть игру «ПК»')
    check(await pg.evaluate('bp.screen') == 'library', 'вернулись к списку')

async def t_normal(b, errs):
    pg = await page(b, errs, bp=False)
    await pg.hover('#grid .card'); await expect(pg, [], 'наведение')
    await pg.focus('#search'); await expect(pg, [], 'фокус в поле')
    await key(pg, 'ArrowDown', ['move']); await key(pg, 'ArrowRight', ['move']); await key(pg, 'ArrowLeft', ['move'])
    await key(pg, 'ArrowLeft', [], 'край сетки'); await key(pg, 'ArrowUp', ['move'], 'вверх в поиск')
    await click(pg, '#grid .card', ['open'], 'карточка'); await key(pg, 'Escape', ['back'])
    await click(pg, '#grid .card', ['open'])
    await click(pg, '#dActions [data-act=fav]', ['on']); await click(pg, '#dActions [data-act=fav]', ['select'])
    await click(pg, '#dActions [data-act=launch]', ['launch'])
    await click(pg, '#dActions [data-act=mark-hide]', ['back'], 'скрыть закрывает карточку')
    await click(pg, '#statusFilters [data-status=installed]', ['select']); await click(pg, '#statusFilters [data-status=installed]', [], 'тот же статус')
    await click(pg, '#platformFilters [data-platform=steam]', ['select'])
    await click(pg, '#btnResetFilters', ['select'])
    await click(pg, '#filterBar .chip[data-group=genre]', ['select'])
    await pg.select_option('#sort', 'size'); await expect(pg, ['select'], 'сортировка')
    await click(pg, '#viewList', ['select']); await click(pg, '#viewList', [], 'тот же вид')
    await click(pg, '#btnScan', ['done']); await key(pg, 'F5', ['done'])
    await pg.evaluate('window.__scanFail=true'); await click(pg, '#btnScan', ['error'])
    await pg.evaluate('scan(true)'); await expect(pg, [], 'фоновая ошибка сканирования'); await pg.evaluate('window.__scanFail=false')
    await pg.evaluate("window.__focus=false"); await click(pg, '#btnSettings', [], 'окно без фокуса'); await pg.evaluate("window.__focus=true")
    await key(pg, 'Escape', ['back'])
    # настройка: оба места, перезапуск, off
    await click(pg, '#btnSettings', ['open'])
    check(await pg.input_value('#sSound') == 'mid', 'значение по умолчанию')
    await pg.select_option('#sSound', 'high'); await expect(pg, ['select'], 'образец')
    await pg.reload(); await pg.wait_for_timeout(500)
    await expect(pg, [], 'перезапуск')
    await pg.evaluate('bpOpenMenu()')
    check('Звуки: громко' in await pg.text_content('.bp-menu-list'), 'в Big Picture то же значение')
    await pg.evaluate('bpExit()'); await take(pg)
    await click(pg, '#btnSettings', ['open'])
    check(await pg.input_value('#sSound') == 'high', 'после перезапуска')
    await pg.select_option('#sSound', 'off'); await expect(pg, [], 'выключение без образца')
    await pg.reload(); await pg.wait_for_timeout(500)
    await pg.keyboard.press('ArrowRight'); await pad(pg, A); await pg.evaluate('bpExit()'); await pg.click('#btnScan')
    await expect(pg, [], 'off')
    check(await pg.evaluate('window.__ctxs.length') == 0, 'off не создаёт AudioContext')
    await pg.evaluate("localStorage.setItem('soundLevel','мусор')"); await pg.reload(); await pg.wait_for_timeout(500)
    check(await pg.evaluate('GLSound.level()') == 'mid', 'повреждённое значение')

async def t_idle(b, errs):
    pg = await page(b, errs)
    await pad(pg, RIGHT, ['move'])
    check(await pg.evaluate('window.__ctxs.length') == 1, 'один AudioContext')
    await pg.wait_for_timeout(5600)
    check(await pg.evaluate('window.__ctxs[0].state') == 'suspended', 'не уснул')
    await pad(pg, RIGHT, ['move'], 'после сна')
    check(await pg.evaluate('window.__ctxs[0].state') == 'running', 'не проснулся')
    # долгое пробуждение: звук пропускается
    await pg.wait_for_timeout(5600)
    await pg.evaluate("const c=window.__ctxs[0], r=c.resume.bind(c); c.resume=()=>new Promise(f=>setTimeout(f,400)).then(r); 0")
    await pad(pg, RIGHT); await pg.wait_for_timeout(600)
    await expect(pg, [], 'опоздавший звук')
    await pg.wait_for_timeout(5300)
    check(await pg.evaluate('window.__ctxs[0].state') == 'suspended', 'не уснул после опоздавшего звука')
    # два запроса за время пробуждения: звучит один
    await pg.evaluate("const c=window.__ctxs[0]; delete c.resume; const r=c.resume.bind(c); c.resume=()=>new Promise(f=>setTimeout(f,150)).then(r); 0")
    await pg.evaluate("GLSound.play('open'); setTimeout(()=>GLSound.play('back'),60)"); await pg.wait_for_timeout(300)
    await expect(pg, ['open'], 'пробуждение')

async def t_no_audio(b, errs):
    for pre in ('window.AudioContext=undefined; window.webkitAudioContext=undefined;',
                "window.AudioContext=class{constructor(){throw new Error('нет устройства')}};"):
        pg = await page(b, errs, pre=pre)
        await pad(pg, RIGHT); check(await pg.evaluate('bp.focus') == 1, 'ввод сломан')
        await pad(pg, A); check(await pg.evaluate('bp.screen') == 'detail', 'ввод сломан')
        await pad(pg, B); await pg.keyboard.press('Escape'); check(await pg.evaluate('bp.screen') == 'menu', 'клавиатура сломана')
        await expect(pg, [], 'без Web Audio')
    pg = await page(b, errs)
    await pg.evaluate("() => { GLSound.soundForChange = () => { throw new Error('сбой') } }")
    await pad(pg, RIGHT); check(await pg.evaluate('bp.focus') == 1, 'ошибка звука сломала ввод')

async def t_render(b, errs):  # критерий 5
    pg = await page(b, errs)
    res = await pg.evaluate("""async () => {
      const out = {};
      for (const name of Object.keys(GLSound.SOUNDS)) {
        const sr = 44100, c = new OfflineAudioContext(1, sr, sr);
        GLSound.render(c, name, { level: 'high', at: 0 });
        const d = (await c.startRendering()).getChannelData(0);
        let peak = 0, last = 0, edge = 0;
        for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; if (v > 0.0002) last = i; }
        for (let i = 0; i < 22; i++) edge = Math.max(edge, Math.abs(d[i]), Math.abs(d[last - i]));
        out[name] = { peak, ms: last / sr * 1000, edge, tail: Math.abs(d[d.length - 1]) };
      }
      return out;
    }""")
    want = {'move': 45, 'key': 30, 'tab': 70, 'select': 80, 'on': 130, 'open': 130, 'back': 130, 'launch': 500, 'done': 350, 'error': 300}
    for name, r in res.items():
        print(f"    {name}: пик {r['peak']:.3f}, {r['ms']:.0f} мс, край {r['edge']:.4f}")
        check(0.01 < r['peak'] <= 10 ** (-9 / 20), f'{name}: пик {r}')
        check(abs(r['ms'] - want[name]) <= 20, f'{name}: длина {r}')
        check(r['edge'] < 0.05 and r['tail'] < 1e-5, f'{name}: щелчок {r}')
    pk = {n: r['peak'] for n, r in res.items()}
    check(max(pk['move'], pk['key']) < 0.6 * min(v for n, v in pk.items() if n not in ('move', 'key')), f'move/key тише: {pk}')
    check(pk['back'] < pk['open'] and pk['error'] <= pk['open'], f'back/error тише open: {pk}')

async def main():
    only = [x for x in os.environ.get('ONLY', '').split(',') if x]
    tests = [t for t in (t_bp_pad, t_bp_actions, t_bp_kbd_mouse, t_search_values, t_pc_hide, t_normal, t_idle, t_no_audio, t_render) if not only or t.__name__[2:] in only]
    failed = 0
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--autoplay-policy=no-user-gesture-required'])
        for t in tests:
            errs = []
            try:
                await t(b, errs)
                check(not errs, f'ошибки страницы: {errs}')
                print('PASS', t.__name__)
            except Exception as e:
                failed += 1
                print('FAIL', t.__name__, e); traceback.print_exc()
            for c in b.contexts: await c.close()
        await b.close()
    print(f'{len(tests) - failed}/{len(tests)} прошло')
    sys.exit(1 if failed else 0)

asyncio.run(main())
