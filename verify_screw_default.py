#!/usr/bin/env python3
"""Verify the round-5 default-Screw behaviour against the measured 70-78 BPM band."""
import sys, subprocess, time
from playwright.sync_api import sync_playwright
srv = subprocess.Popen([sys.executable,'-m','http.server','8153','--bind','127.0.0.1'],cwd='/root/chop-n-screw',stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
time.sleep(1.2)
fails=[]
with sync_playwright() as pw:
    b=pw.chromium.launch(); pg=b.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:8153/index.html', wait_until='load'); pg.wait_for_timeout(500)
    read = lambda: pg.evaluate('''() => ({screw:document.getElementById('screw').value,
                                       out:(document.getElementById('screwOut')||{}).textContent})''')
    print('before load      :', read())
    pg.click('#demo'); pg.wait_for_timeout(1200)
    print('demo (92 BPM)    :', read())
    s = read()
    if abs(float(s['screw'])-0.80) > 0.03: fails.append('demo default rate not ~0.80: '+s['screw'])
    pg.click('#render')
    for _ in range(40):
        if pg.evaluate('() => {const w=document.querySelector("#wav");return !!(w&&!w.disabled);}'): break
        pg.wait_for_timeout(1000)
    print('demo result meta :', pg.evaluate('() => document.getElementById("resMeta").textContent'))
    if '74 BPM' not in pg.evaluate('() => document.getElementById("resMeta").textContent'):
        fails.append('demo result not ~74 BPM')
    # load a 90 BPM mp3 -> expect 74/90 = 0.82
    pg.query_selector('#file2').set_input_files('/tmp/beat90.mp3'); pg.wait_for_timeout(3000)
    print('90 BPM mp3 loaded:', read())
    s2 = read()
    if abs(float(s2['screw'])-0.822) > 0.04: fails.append('90BPM default not ~0.82: '+s2['screw'])
    # user moves the slider -> must be respected on re-load
    pg.evaluate('''() => { const el=document.getElementById('screw'); el.value='0.70';
        el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); }''')
    pg.wait_for_timeout(300)
    pg.query_selector('#file').set_input_files('/tmp/beat90.mp3'); pg.wait_for_timeout(2500)
    print('after user set 0.70, reload mp3:', read())
    if abs(float(read()['screw'])-0.70) > 0.01: fails.append('user slider value was overridden by auto-default')
    print('page errors:', errs if errs else 'none')
    if errs: fails.append('page errors: '+str(errs))
    b.close()
srv.terminate()
print('\n=== ROUND-5 CHECK:', 'PASS' if not fails else 'FAIL', '===')
for f in fails: print('  -', f)
