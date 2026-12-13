# Local Debugging Handoff — `ebay-shill-detector` (v0.3.2)

> **Purpose:** Hand off live browser DOM debugging on macOS (Firefox / Chrome / Safari) where eBay pages load cleanly on the user's residential IP without Akamai/Playwright blocks.

---

## 1. Current State (`v0.3.2`, commit `a21140b`)
- **Repo:** `https://github.com/BlissVibes/ebay-shill-detector` (local Mac path: `~/Documents/ebay-shill-detector`)
- **GitHub Pages Bookmarklet Install:** `https://blissvibes.github.io/ebay-shill-detector/bookmarklet/install.html`
- **Firebase Project (`ebayshilldetector`):**
  - Anonymous Auth + Cloud Firestore (`sellers/{sellerId}` + `sellers/{sellerId}/reports/{uid}`) are **live and verified (`HTTP 200`)**.
  - Security rules are in `firestore.rules` (already published in Firebase Console).
  - Current test seller in Firestore: **`ctptcg-50`** (`status: flagged`).
- **Key Files:**
  - `shared/detector.js` — Core shill-bidder + copy-paste review clustering engine + eBay Sep 2025+ auto-feedback exclusion + masked duplicate-review author tracking (`dupAuthors`: `a***b|score`) + overlay UI + `lookupSellerFlag()` (ignores hyphens/punctuation so `ctptcg50` ↔ `ctptcg-50`).
  - `extension/background.js` — CSP-exempt MV3 background script handling `ESD_FB_UPLOAD` and `ESD_FB_FETCH`.
  - `extension/content_ebay.js` — Runs on `/sch/`, `/itm/`, `/bfl/viewbids/`, `/fdbk/feedback_profile/`, `/str/*?_tab=feedback`. Includes on-page **Hide / Show Flagged** bar, 7×200 feedback deep fetch, cross-auction shill-bidder overlap check, and review-ring author cross-matching.
  - `extension/sweep.html` / `extension/sweep.js` — Hidden Admin 40-product Simplified Chinese Exclusives sweep (click popup title 5× to unlock, max 2/day, 0 eBay API calls, skips DB-verified sellers `<7d`, persistent Copy/Download log).
  - `scripts/build_bookmarklet.py` — Syncs `shared/detector.js` → `extension/detector.js` and rebuilds `bookmarklet/install.html` + `bookmarklet/bookmarklet_url.txt`.

---

## 2. Exact Things to Debug Locally in Firefox
Test against live known-bad seller **`ctptcg-50`** (Store slug: `ctptcg50`):
- **Search Page:** `https://www.ebay.com/sch/i.html?_nkw=chinese+cubone`
- **Item Page:** `https://www.ebay.com/itm/147722248801`
- **Feedback Page:** `https://www.ebay.com/fdbk/feedback_profile/ctptcg-50?filter=feedback_page%3ARECEIVED_AS_SELLER&sort=RELEVANCEV2&items=200`

### Checklist for Local Agent
1. **Verify `extension/content_ebay.js` loads on `/sch/` and `/itm/`:**
   - Open Firefox DevTools (`Cmd + Option + K`) on both pages and look for `[eBay Shill Detector v0.3.2] active on ...`.
2. **Verify `/sch/` Search-Card Seller DOM Selector (`extractCardSeller` in `extension/content_ebay.js`):**
   - Modern eBay `/sch/` sometimes omits seller usernames from search cards unless the user enables *"Show seller info"* in eBay's Customize View, OR uses a newer class name instead of `.s-item__seller-info-text` / `.s-card__seller-info`.
   - Inspect an actual `li.s-item` / `li.s-card` element on `ebay.com/sch/i.html?_nkw=chinese+cubone` and update `extractCardSeller(card)` to match the exact live DOM structure (or fetch seller from card metadata if present).
3. **Verify `/itm/` Real Seller Username Extraction (`getItemQuickLinks` in `shared/detector.js`):**
   - Confirm `EbayShillDetector.getItemQuickLinks(document)` returns `seller: "ctptcg-50"` (not `""` or a wrong string) on `https://www.ebay.com/itm/147722248801`.
4. **Verify `background.js` Firebase Upload & Fetch in Firefox MV3:**
   - Open `about:debugging#/runtime/this-firefox` → click **Inspect** on **eBay Shill & Fake-Review Detector** to check `background.js` console logs when clicking **☁️ Upload Flag to DB** or loading `/sch/`.
5. **Verify 7×200 Feedback Fetch (`deepFetchSellerFeedback` in `extension/content_ebay.js`):**
   - Confirm whether `fetch("https://www.ebay.com/fdbk/feedback_profile/ctptcg-50?...&items=200&page_id=1", { credentials: "include" })` returns SSR HTML containing review rows or if eBay renders feedback via an XHR JSON endpoint (if XHR/React-hydrated, intercept/call the JSON endpoint directly instead of `DOMParser`).

---

## 3. Rebuild & Commit Workflow
After editing `shared/detector.js`:
```bash
python3 scripts/build_bookmarklet.py
node --check shared/detector.js extension/detector.js extension/background.js extension/content_ebay.js extension/sweep.js extension/popup.js
```
Bump `"version"` in `extension/manifest.json` on each release so the popup badge confirms the reload in Firefox.
