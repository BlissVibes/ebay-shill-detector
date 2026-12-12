# eBay Shill & Fake-Review Detector — Handoff Plan (Bookmarklet + Cross-Browser WebExtension)

> **Status:** Handoff Plan (Brainstorm / Ready to Build)  
> **Browsers Supported:** **Firefox**, **Chrome**, and **Brave** (Bookmarklet works in all browsers; Extension uses standard WebExtensions Manifest V3 with `browser_specific_settings.gecko` for Firefox).  
> **Why No Playwright:** eBay's Akamai bot protection flags Playwright/Puppeteer Chromium binaries immediately (`navigator.webdriver`), even on a residential IP. Running inside the user's **already-open, signed-in browser** avoids bot detection completely.

---

## 1. Shared Detection Engine (Used by Both Options)

### A. Auction Shill-Bidder Heuristics (`ebay.com/bfl/viewbids/<itemId>`)
Parse each row in the bid history table (`bidder_id`, `feedback_score`, `bid_amount`, `bid_time`):
- **Low-Feedback Bidder Ratio:** Flag if `>= 2` unique bidders have `(0)`–`(5)` feedback, or if `>= 40%` of bids come from `< 10` feedback accounts.
- **Rapid Incremental Bidding:** Flag if a single low-feedback bidder (`< 10`) places `>= 3` consecutive or rapid bids within 10 minutes to walk up the price.
- **Bid Retractions:** Flag if the page reports `>= 1` recent bid retractions.

### B. Copy-Paste Fake Seller Review Clustering (`ebay.com/fdbk/feedback_profile/<seller>`)
Parse visible seller reviews (`review_text`, `buyer_id`, `date`, `rating`):
- **eBay Auto-Feedback Exclusion (Sep 2025+):** Starting September 3, 2025, eBay began automatically posting generic positive feedback for tracked, on-time deliveries when buyers don't leave a review. Exclude any review flagged by eBay's DOM/badge as automated feedback or matching eBay's known auto-generated boilerplate strings so legitimate sellers are never false-flagged.
- **Normalization:** `text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()`.
- **Exact Duplicate Cluster:** Ignore ultra-short generic strings (`<= 12` chars like `"great"`, `"a+++"`, `"thanks"`) unless repeated `>= 8` times. Flag if:
  - `>= 25%` of sampled human reviews are exact normalized duplicates, **OR**
  - Any single human review `>= 20` characters long appears `>= 3` times verbatim.
- **Near-Duplicate / Template Detection:** Token Jaccard similarity `>= 0.85` across reviews `>= 20` chars long.
- **Output:** Risk badge (`✅ Clean`, `🟡 Suspicious`, `🚩 Likely Fake/Shill`) + top repeated review snippets & counts.

---

## 2. Option A — Zero-Install Bookmarklet (Fastest / Manual)

**Best for:** Immediate use with zero extension setup. Click once whenever you open a Bid History or Feedback page.

### Architecture
- Single self-contained minified `javascript:(function(){...})();` snippet (built from a readable source file `tools/ebay_shill_bookmarklet.js`).
- **Auto-detects page type** via `location.pathname`:
  - `/bfl/viewbids/` → Runs **Shill-Bidder Heuristics** on the current page DOM.
  - `/fdbk/feedback_profile/` → Runs **Copy-Paste Review Clustering** on the currently loaded reviews.
  - `/itm/` → Displays a quick floating button bar with 1-click links to the listing's **Bid History** and **Seller Feedback** pages.
- **UI:** Injects a dismissible dark-mode floating summary card in the top-right corner of the eBay tab showing:
  - Verdict (`Clean` / `Suspicious` / `Flagged`)
  - Bullet list of triggered rules + exact duplicated review quotes
  - Optional **"Copy Flag JSON"** button to paste into `candidates.html` or notes.

### Limitations
- Only scans the currently visible page (does not auto-paginate through multiple feedback pages).
- Requires 1 click per page.

---

## 3. Option B — Lightweight Unpacked WebExtension (Firefox + Chrome/Brave)

**Best for:** Hands-free scanning, search-results filtering, multi-page feedback analysis, and syncing flagged sellers directly back to `candidates.html`.

### Folder Structure (`extension/`)
```text
extension/
├── manifest.json        # Manifest V3 + browser_specific_settings.gecko (Firefox)
├── detector.js          # Shared shill + copy-paste clustering engine
├── content_ebay.js      # Auto-runs on /sch/, /itm/, /bfl/viewbids/, /fdbk/feedback_profile/
├── content_site.js      # Reads/writes seller flags into candidates.html localStorage
└── popup.html / popup.js # Toggle dim/hide rules, view flagged sellers, export/clear
```

### Capabilities
1. **Search-Results Fraud Filter (`/sch/`):** Like ZeroBlock/SusFlag, optionally dims or hides search cards from **zero/low-feedback sellers**, **classified ads**, or **previously flagged sellers** (configurable in popup: `Badge Only` / `Dim` / `Hide`).
2. **Auto-Scan on Visit:** Automatically injects a compact verdict pill next to the seller name on `/itm/`, `/bfl/viewbids/`, and `/fdbk/feedback_profile/` without clicking anything.
3. **Multi-Page Feedback Walk (User-Paced):**
   - Adds a **"Deep Scan (3 Pages)"** button on `feedback_profile` pages.
   - Clicks the native **"Received as a seller"** tab and paginates through 2–3 pages (~75–100 reviews) with human-like delays (`1.5–3s`) inside the real tab, excluding eBay's auto-generated positive feedback before computing duplicate clusters.
4. **Persistent Flag Store (`chrome.storage.local` / `browser.storage.local`):**
   - Caches `{ seller, status, reasons, checked_at }` locally (7-day TTL).
   - When you revisit `candidates.html` or browse eBay search/listings by that seller, `content_site.js` / `content_ebay.js` automatically displays a `🚩 Flagged Seller` badge (or dims/hides the listing).
5. **Optional Oracle VM Sync (Future):**
   - Optional "Push Flags to Dashboard" button that POSTs `seller_flags.json` to `serve_candidates.py` (admin-gated) so Discord alerts also warn on flagged sellers.

### Install Flow
- **Firefox:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `extension/manifest.json` (or self-distribute signed `.xpi` via Mozilla AMO for permanent install).
- **Chrome / Brave:** `chrome://extensions` → Enable **Developer mode** → **Load unpacked** → select `extension/`.

---

## 4. Pillar 1 Complement — Oracle VM Seller API Gate (Zero Bot Risk)
Independent of the browser tools, `candidates_scanner.py` can read fields already returned by eBay's Browse API:
- `seller.username`, `seller.feedbackScore`, `seller.feedbackPercentage`
- Store in `candidates.json` and show a `⚠️ Low Feedback` badge in `candidates.html` when `feedbackScore < 20` or `feedbackPercentage < 98.0`.
- Add a 1-click **Bids** link (`https://www.ebay.com/bfl/viewbids/<itemId>`) and **Fdbk** link (`https://www.ebay.com/fdbk/feedback_profile/<seller>`) next to `eBay · PC` in `candidates.html`.

---

## 5. Phased Implementation Plan
- **Phase 1 (Quick Win — Oracle VM + `candidates.html`):** Expose `seller_name`, `seller_score`, `seller_pct` from the eBay API + add 1-click `Bids` and `Fdbk` links on `candidates.html`.
- **Phase 2 (Bookmarklet):** Build `tools/ebay_shill_bookmarklet.js` + a 1-click draggable install link on `candidates.html` (or copyable bookmark URL) for instant on-page shill + copy-paste checks.
- **Phase 3 (Unpacked Chrome Extension):** Wrap the same `detector.js` into `tools/ebay-shill-extension/` with auto-badges, 3-page feedback click-through, and automatic `candidates.html` flag syncing.
