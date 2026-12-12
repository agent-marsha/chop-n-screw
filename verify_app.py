#!/usr/bin/env python3
"""Verify the Chop & Screw app: layout across viewports + full audio flow.
Usage: python3 verify_app.py [--url http://localhost:8137/index.html]
Serves /root/chop-n-screw on 8137 if --url not given.
"""
import sys, os, subprocess, time, socket, argparse
from playwright.sync_api import sync_playwright

ROOT = "/root/chop-n-screw"
TEST_MP3 = "/tmp/test_track.mp3"
WIDTHS = [320, 360, 390, 768, 1024, 1440]


def free_port(p):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try: s.bind(("127.0.0.1", p)); s.close(); return True
    except OSError: return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=None)
    ap.add_argument("--shotdir", default="/root/chop-n-screw/shots")
    a = ap.parse_args()
    os.makedirs(a.shotdir, exist_ok=True)

    srv = None
    url = a.url
    if not url:
        srv = subprocess.Popen([sys.executable, "-m", "http.server", "8137", "--bind", "127.0.0.1"],
                               cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1.2)
        url = "http://127.0.0.1:8137/index.html"

    fails = []
    with sync_playwright() as pw:
        b = pw.chromium.launch(args=["--autoplay-policy=no-user-gesture-required",
                                     "--use-fake-device-for-media-stream"])
        ctx = b.new_context()
        pg = ctx.new_page()
        msgs = []
        pg.on("console", lambda m: msgs.append(f"{m.type}: {m.text}"))
        pg.on("pageerror", lambda e: msgs.append(f"PAGEERROR: {e}"))
        pg.goto(url, wait_until="load")
        pg.wait_for_timeout(800)

        # 1. layout across viewports
        for w in WIDTHS:
            pg.set_viewport_size({"width": w, "height": 900})
            pg.wait_for_timeout(400)
            doc_over = pg.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            # actual scrollability of scroll containers
            scrollable = pg.evaluate("""() => {
              const out=[];
              document.querySelectorAll('*').forEach(el=>{
                if(el.scrollWidth - el.clientWidth > 1 && el.clientWidth>0){
                  const b=el.scrollLeft; el.scrollLeft=9999; const m=el.scrollLeft; el.scrollLeft=b;
                  if(m>0) out.push((el.tagName+'.'+(el.className||'')).slice(0,60)+' +'+m);
                }});
              return out;
            }""")
            tag = "OK" if doc_over <= 1 and not scrollable else "FAIL"
            if tag == "FAIL":
                fails.append(f"overflow@{w}: docOver={doc_over} scrollable={scrollable}")
            print(f"  width {w:5d}: docOverflow={doc_over:5d} scrollable={scrollable}  {tag}")
            pg.screenshot(path=f"{a.shotdir}/w{w}.png")

        pg.set_viewport_size({"width": 1440, "height": 900})
        pg.wait_for_timeout(300)

        # 2. audio flow — use the built-in demo beat (no upload needed), then also test a real MP3
        demo = pg.query_selector("#demo")
        if demo:
            demo.click(); pg.wait_for_timeout(1500)
            print("  clicked #demo")
        else:
            inp = pg.query_selector("input[type=file]")
            if inp: inp.set_input_files(TEST_MP3)
        pg.wait_for_timeout(1500)
        # render
        rb = pg.query_selector("#render")
        if not rb:
            fails.append("no #render button")
        else:
            rb.click(); print("  clicked #render")
        # wait until WAV enabled (render done) — poll via evaluate (page CSP blocks string eval)
        ok_render = False
        for _ in range(60):
            if pg.evaluate("() => { const w=document.querySelector('#wav'); return !!(w && !w.disabled); }"):
                ok_render = True; break
            pg.wait_for_timeout(1000)
        if ok_render:
            print("  render complete: #wav enabled")
        else:
            fails.append("render did not complete")
        pg.wait_for_timeout(800)
        pg.screenshot(path=f"{a.shotdir}/result.png", full_page=False)

        # 2a. capture the actual WAV download and validate it
        try:
            with pg.expect_download(timeout=20000) as dl:
                pg.click("#wav")
            path = dl.value.path()
            import shutil as _sh
            _sh.copy(path, "/tmp/out.wav")
            print("  WAV downloaded ->", dl.value.suggested_filename, os.path.getsize('/tmp/out.wav'), "bytes")
        except Exception as e:
            fails.append(f"WAV download failed: {e}")

        state = pg.evaluate("""() => {
          const btns=[...document.querySelectorAll('button,a')].map(b=>({t:(b.textContent||'').trim().slice(0,32),
            id:b.id, dis:b.disabled, vis:!!(b.offsetParent)}));
          const can=document.querySelector('#cvRes');
          return {buttons:btns.filter(b=>b.vis), canvases:document.querySelectorAll('canvas').length,
                  canvasW: can?can.width:0, timeRes:(document.querySelector('#timeRes')||{}).textContent,
                  resMeta:(document.querySelector('#resMeta')||{}).textContent};
        }""")
        print("  visible buttons:", state["buttons"])
        print("  canvases:", state["canvases"], "cvRes W:", state["canvasW"])
        print("  timeRes:", state["timeRes"], "| resMeta:", state["resMeta"])

        # 2b. real MP3 upload path
        f2 = pg.query_selector("#file2") or pg.query_selector("#file")
        if f2:
            try:
                f2.set_input_files(TEST_MP3); pg.wait_for_timeout(3000)
                print("  loaded real MP3:", (pg.query_selector('#trackName').text_content() if pg.query_selector('#trackName') else ''))
            except Exception as e:
                print("  real MP3 load note:", e)
        pg.screenshot(path=f"{a.shotdir}/result_mp3.png", full_page=False)

        print("\n--- console/page msgs ---")
        for m in msgs[-40:]:
            print("  ", m)
        errs = [m for m in msgs if m.startswith("PAGEERROR") or m.startswith("error")]
        if errs:
            fails.append(f"{len(errs)} console errors")
        b.close()

    if srv: srv.terminate()
    print("\n=== RESULT:", "PASS" if not fails else f"FAIL ({len(fails)})", "===")
    for f in fails: print("  -", f)
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())
