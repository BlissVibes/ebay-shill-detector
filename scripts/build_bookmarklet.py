#!/usr/bin/env python3
"""Syncs shared/detector.js -> extension/detector.js and builds the Bookmarklet + install.html."""
import html
import re
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHARED = ROOT / "shared" / "detector.js"
EXT_DETECTOR = ROOT / "extension" / "detector.js"
BM_DIR = ROOT / "bookmarklet"
BM_DIR.mkdir(exist_ok=True)

src = SHARED.read_text(encoding="utf-8")
EXT_DETECTOR.write_text(src, encoding="utf-8")

# Build self-running bookmarklet payload
bm_src = src + "\nwindow.EbayShillDetector.runAuto();"
# Safe light minification (strip /* */ comments and collapse blank lines/indentation)
bm_min = re.sub(r"/\*[\s\S]*?\*/", "", bm_src)
bm_min = "\n".join(line.strip() for line in bm_min.splitlines() if line.strip() and not line.strip().startswith("//"))
bm_url = "javascript:" + urllib.parse.quote(f"(function(){{{bm_min}}})();", safe="();:,'\"[]{}!=+-*/<>?&|._$#@")

(BM_DIR / "bookmarklet_url.txt").write_text(bm_url, encoding="utf-8")

install_html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Install eBay Shill Detector Bookmarklet</title>
  <style>
    body {{ max-width: 680px; margin: 40px auto; padding: 0 16px; background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.6; }}
    .card {{ background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; margin-bottom: 20px; }}
    a.bm {{ display: inline-block; background: #10b981; color: #052e16; font-weight: 700; text-decoration: none; padding: 10px 18px; border-radius: 8px; margin-right: 10px; }}
    button {{ background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 10px 16px; font-weight: 600; cursor: pointer; }}
    code {{ background: #0f172a; padding: 2px 6px; border-radius: 4px; font-size: 12px; }}
  </style>
</head>
<body>
  <h1>🛡️ eBay Shill &amp; Fake-Review Detector — Bookmarklet</h1>
  <div class="card">
    <h2>Desktop (Firefox, Chrome, Brave, Safari)</h2>
    <p>Drag this button straight onto your bookmarks bar:</p>
    <a class="bm" href="{html.escape(bm_url, quote=True)}">🛡️ eBay Shill Check</a>
    <button id="copyBtn">📋 Copy Bookmarklet URL (for iOS / Android)</button>
  </div>
  <div class="card">
    <h2>iOS Safari &amp; Android Chrome / Firefox</h2>
    <ol>
      <li>Tap <strong>Copy Bookmarklet URL</strong> above.</li>
      <li>Bookmark any page in Safari or Chrome and name it <code>eBay Shill Check</code>.</li>
      <li>Edit that bookmark, delete the URL, and paste the copied <code>javascript:...</code> code.</li>
      <li>Open any eBay listing, Bid History, or Seller Feedback page on <code>ebay.com</code> and tap the bookmark!</li>
    </ol>
  </div>
  <script>
    const BM = {bm_url!r};
    document.getElementById('copyBtn').addEventListener('click', async () => {{
      await navigator.clipboard.writeText(BM);
      document.getElementById('copyBtn').textContent = '✓ Copied to Clipboard!';
    }});
  </script>
</body>
</html>
"""
(BM_DIR / "install.html").write_text(install_html, encoding="utf-8")
print(f"Synced extension/detector.js ({len(src)} bytes) and built bookmarklet/install.html ({len(bm_url)} chars)")
