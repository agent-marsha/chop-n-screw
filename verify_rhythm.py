#!/usr/bin/env python3
"""End-to-end rhythm verification: load a real MP3 into the app, read its detected grid,
render, download the result, and report. Usage: verify_rhythm.py [mp3] [outprefix]"""
import sys, os, time, subprocess, shutil
from playwright.sync_api import sync_playwright

mp3 = sys.argv[1] if len(sys.argv) > 1 else '/tmp/beat90.mp3'
pre = sys.argv[2] if len(sys.argv) > 2 else '/tmp/r4'
INTENS = float(sys.argv[3]) if len(sys.argv) > 3 else None
srv = subprocess.Popen([sys.executable,'-m','http.server','8149','--bind','127.0.0.1'],
                       cwd='/root/chop-n-screw',stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
time.sleep(1.2)
errs=[]
with sync_playwright() as pw:
    b=pw.chromium.launch(); ctx=b.new_context(accept_downloads=True); pg=ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append('console:'+m.type+':'+m.text) if m.type=='error' else None)
    pg.goto('http://127.0.0.1:8149/index.html', wait_until='load'); pg.wait_for_timeout(500)
    # load the real MP3
    inp = pg.query_selector('#file')
    inp.set_input_files(mp3)
    pg.wait_for_timeout(2500)
    info = pg.evaluate('''() => {
      const g = id => (document.getElementById(id)||{});
      return {name:(g('trackName').textContent||'').trim(),
              meta:(g('trackMeta').textContent||'').trim(),
              bpmOut:(g('bpmOut').textContent||'').trim(),
              bpmHint:(g('bpmHint').textContent||'').trim()};
    }''')
    print('LOADED:', info)
    # grid offset control, if present
    for sel in ['#gridOffset','#offset','#phase']:
        el=pg.query_selector(sel)
        if el: print('  offset control present:', sel, el.get_attribute('min'), el.get_attribute('max'))
    # optional: set chop intensity via slider then dispatch input
    if INTENS is not None:
        pg.evaluate('''(v) => { const el=document.getElementById('chop'); el.value=String(v);
            el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); }''', INTENS)
        pg.wait_for_timeout(300)
    pg.click('#render')
    for _ in range(40):
        if pg.evaluate('() => {const w=document.querySelector("#wav");return !!(w&&!w.disabled);}'): break
        pg.wait_for_timeout(1000)
    st = pg.evaluate('() => (document.getElementById("resMeta")||{}).textContent')
    print('RESULT META:', st)
    with pg.expect_download(timeout=60000) as dl:
        pg.click('#wav')
    shutil.copy(dl.value.path(), pre+'_result.wav')
    print('SAVED', pre+'_result.wav', os.path.getsize(pre+'_result.wav'), 'bytes')
    b.close()
srv.terminate()
print('page errors:', errs if errs else 'none')
