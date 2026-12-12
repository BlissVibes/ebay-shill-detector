# 🛡️ eBay Shill & Fake-Review Detector

Browser-native **Bookmarklet** + **Cross-Browser WebExtension (Firefox, Chrome, Brave, Android Firefox, and iOS Safari-ready)** that runs inside your real, signed-in browser session — zero Akamai/bot-protection triggers.

## What It Detects
1. **Auction Shill Bidding (`/bfl/viewbids/<itemId>`):**
   - Multiple `(0)`–`(5)` low-feedback bidders or `>= 40%` of bids from `< 10` feedback accounts
   - Repeated incremental proxy-probing bids by the same low-feedback account
   - Bid retractions on the listing
2. **Copy-Paste Fake Seller Reviews (`/fdbk/feedback_profile/<seller>`):**
   - Exact normalized duplicate clusters (`>= 25%` of human reviews, or any `>= 20`-char review repeated `>= 3×`)
   - Near-duplicate template reviews (`>= 85%` Jaccard similarity)
   - **eBay Sep 2025+ Auto-Feedback Exclusion:** Automatically ignores eBay's legitimate auto-generated delivery feedback so normal sellers aren't false-flagged.
   - **Deep Scan (3 Pages):** Extension button that walks 3 pages of seller feedback with human-like delays.
3. **Search-Results Fraud Filter (`/sch/` — Extension):**
   - Badges, dims, or hides listings from zero-feedback sellers, classified ads, and previously flagged sellers.

---

## Install — Option A: Zero-Install Bookmarklet (Desktop, iOS Safari, Android)
1. Open `bookmarklet/install.html` in your browser.
2. **Desktop:** Drag **🛡️ eBay Shill Check** onto your bookmarks bar.
3. **iOS Safari / Android:** Tap **Copy Bookmarklet URL**, bookmark any page, edit its URL, and paste the `javascript:...` code.
4. Click/tap the bookmark on any `ebay.com` listing, Bid History, or Seller Feedback page.

---

## Install — Option B: WebExtension (Firefox, Chrome, Brave, Android, iOS)
- **Firefox (Desktop):** Go to `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `extension/manifest.json`.
- **Chrome / Brave (Desktop):** Go to `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select the `extension/` folder.
- **Android:** Install in **Firefox for Android** (signed `.xpi`) or **Kiwi / Lemur Browser** (unpacked `extension/`).
- **iOS Safari:** On macOS with Xcode installed, run:
  ```bash
  xcrun safari-web-extension-converter extension/
  ```
  and build/install to your iPhone via Xcode/TestFlight.

---

## Rebuild After Editing `shared/detector.js`
```bash
python3 scripts/build_bookmarklet.py
```
