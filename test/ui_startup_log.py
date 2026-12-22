#!/usr/bin/env python3
"""Журнал старта на стороне renderer (ADR 0003 5.4, AC-77/78; docs/qa/gamepad-at-login.md): что renderer передаёт в
window.api.logStartup и что сбой журнала не мешает геймпаду. Запуск: python3 test/ui_startup_log.py"""
import asyncio, os, sys, traceback, types
from playwright.async_api import async_playwright

# ui_console_qa запускает свой прогон при импорте, поэтому берём из него только определения (до main).
_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ui_console_qa.py')
_src = open(_path, encoding='utf8').read()
q = types.ModuleType('qa_helpers'); q.__file__ = _path
exec(compile(_src[:_src.index('\nasync def t_contract_names')], _path, 'exec'), q.__dict__)

# Добавка к заглушке ui_console_qa; имя MOCK нужно контрактному тесту (все методы заглушки есть в preload.js).
MOCK = r"""window.__log=[]; window.api=window.api||{}; window.api.logStartup=async(c,d)=>{window.__log.push([c,d])};"""
CONNECT = "(m)=>{window.__pad.mapping=m; const e=new Event('gamepadconnected'); e.gamepad=window.__pad; window.dispatchEvent(e)}"

async def t_once(b, errs):
    """Каждый код один раз; только разрешённые поля, без id устройства."""
    pg = await q.new_page(b, q.lib(), errs, MOCK)
    for _ in range(3):
        await pg.evaluate(CONNECT, 'standard'); await pg.wait_for_timeout(100)
    log = await pg.evaluate("window.__log")
    q.check(sorted(c for c, _ in log) == ['first-poll', 'gamepad-connected'], f'коды: {log}')
    d = dict(log)
    q.check(d['gamepad-connected'] == {'mapping': 'standard'}, str(d))
    q.check(d['first-poll'] == {'hasFocus': True, 'visible': True}, str(d))
    q.check('Xbox' not in str(log), 'в журнал ушло имя устройства')
    await pg.close()

async def t_nonstandard(b, errs):
    pg = await q.new_page(b, q.lib(), errs, MOCK + "window.__nopad=true;")
    await pg.evaluate(CONNECT, '')
    log = await pg.evaluate("window.__log")
    q.check(log == [['gamepad-connected', {'mapping': False}]], str(log))
    await pg.close()

async def t_first_poll_unfocused(b, errs):
    """Без фокуса окна в журнале hasFocus=false (по этому различаются H1 и H2)."""
    pg = await q.new_page(b, q.lib(), errs, MOCK + "window.__focus=false;")
    await pg.evaluate(CONNECT, 'standard'); await pg.wait_for_timeout(100)
    d = dict(await pg.evaluate("window.__log"))
    q.check(d['first-poll']['hasFocus'] is False, str(d))
    await pg.close()

async def t_log_failure(b, errs):
    """logStartup отсутствует, бросает или отклоняет промис - геймпад работает, необработанных ошибок нет."""
    for pre in ('', "window.api.logStartup=()=>{throw new Error('x')};", "window.api.logStartup=()=>Promise.reject(new Error('x'));"):
        pg = await q.new_page(b, q.lib(), errs, pre)
        await pg.evaluate(CONNECT, 'standard'); await pg.wait_for_timeout(100)
        await q.pad(pg, q.Y)
        q.check(await q.screen(pg) == 'search', f'геймпад не работает при {pre!r}')
        await pg.close()

async def t_dummy_key(b, errs):
    """BUG-GP1, AC-79: клавиша без назначения (VK 0xE8, key='Unidentified') - не ввод: подсказка про геймпад остаётся."""
    pg = await q.new_page(b, q.lib(), errs, "window.__nopad=true;")
    q.check(await q.active(pg) or await pg.evaluate("(bpEnter(), bp.active)"), 'не в Big Picture')
    q.check(await pg.evaluate("bp.noticeOff") is False, 'подсказка скрыта ещё до нажатия')
    for init in ("{key:'Unidentified'}", "{key:'Unidentified',keyCode:232}", "{keyCode:232}"):
        await pg.evaluate(f"document.body.dispatchEvent(new KeyboardEvent('keydown',{{...{init},bubbles:true}}))")
        q.check(await pg.evaluate("bp.noticeOff") is False, f'подсказка скрыта после {init}')
        q.check(await q.screen(pg) == 'library', f'экран изменился после {init}')
    await pg.evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Shift',bubbles:true}))")
    q.check(await pg.evaluate("bp.noticeOff") is True, 'настоящая клавиша должна скрывать подсказку')
    await pg.close()

async def main():
    failed = 0
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=q.CHROME, args=['--no-sandbox'])
        for t in (t_once, t_nonstandard, t_first_poll_unfocused, t_log_failure, t_dummy_key):
            errs = []
            try:
                await t(b, errs); q.check(not errs, f'ошибки страницы: {errs}'); print('✓', t.__name__)
            except Exception:
                failed += 1; print('✗', t.__name__); traceback.print_exc()
        await b.close()
    print(f'\n{5 - failed} passed, {failed} failed (ui_startup_log.py)')
    sys.exit(1 if failed else 0)

asyncio.run(main())
