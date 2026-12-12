"""video.py — record a <=3 min demo video of the dashboard via patchright.
Saves webm, then converts to mp4 with ffmpeg."""
import subprocess
import time
from pathlib import Path
from patchright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
CHROME = "/home/hatch/turnstile-route/browsers/chrome-linux64/chrome"
VID_DIR = ROOT / "screenshots" / "video"
VID_DIR.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    ctx = browser.new_context(
        viewport={"width": 1440, "height": 900},
        record_video_dir=str(VID_DIR),
        record_video_size={"width": 1440, "height": 900},
    )
    page = ctx.new_page()
    page.goto("file://" + str(ROOT / "index.html"))
    page.wait_for_timeout(2500)
    # Guided tour: hero -> backtester (change a control) -> rule grid -> graveyard -> LP planner -> method
    stops = [
        ("top", 4000),
        ("section 0 backtester", 7000),
        ("section 1 rule grid", 5000),
        ("section 2 graveyard", 5000),
        ("section 3 LP planner", 6000),
        ("section 4 trending + SOL", 5000),
        ("section 5 method", 4000),
    ]
    sections = page.query_selector_all("section")
    for i, (label, ms) in enumerate(stops):
        if i == 0:
            page.evaluate("window.scrollTo(0,0)")
        elif i - 1 < len(sections):
            page.evaluate(f"window.scrollTo(0, document.querySelectorAll('section')[{i-1}].offsetTop - 10)")
        if i == 1:
            # demo the interactivity: switch the hold to 30 minutes and watch the numbers move
            page.select_option("#ctl-hold", "30")
            page.wait_for_timeout(1200)
        page.wait_for_timeout(ms)
    page.evaluate("window.scrollTo(0,0)")
    page.wait_for_timeout(2000)
    ctx.close()
    browser.close()

webms = sorted(VID_DIR.glob("*.webm"))
print("recorded:", webms)
if webms:
    src = webms[-1]
    out = ROOT / "screenshots" / "demo.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(src), "-c:v", "libx264", "-pix_fmt", "yuv420p",
         "-movflags", "+faststart", str(out)],
        check=True, capture_output=True,
    )
    print("wrote", out, f"({out.stat().st_size/1e6:.1f} MB)")
