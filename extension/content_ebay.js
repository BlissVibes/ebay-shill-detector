/* Content script for eBay pages (/sch/, /itm/, /bfl/viewbids/, /fdbk/feedback_profile/) */
(function () {
  'use strict';

  const api = typeof browser !== 'undefined' ? browser : chrome;
  const isPromiseApi = typeof browser !== 'undefined';
  const D = window.EbayShillDetector;
  if (!D) return;

  const DEFAULT_SETTINGS = {
    filterMode: 'dim', // 'badge' | 'dim' | 'hide'
    flagZeroFeedback: true,
    flagClassifieds: true,
    autoOverlay: true,
  };

  function storageGet(keys) {
    if (isPromiseApi) return api.storage.local.get(keys);
    return new Promise((resolve) => api.storage.local.get(keys, resolve));
  }
  function storageSet(obj) {
    if (isPromiseApi) return api.storage.local.set(obj);
    return new Promise((resolve) => api.storage.local.set(obj, resolve));
  }

  const DEFAULT_CALC_BASE = 'https://pokebounty.vercel.app/candidates';
  let calcBaseUrlCache = DEFAULT_CALC_BASE;
  let cartBarDismissed = false;
  let cartObserverAttached = false;

  async function getCalcBaseUrl() {
    try {
      const res = await storageGet(['calcBaseUrl']);
      if (res && res.calcBaseUrl) {
        calcBaseUrlCache = res.calcBaseUrl;
        return calcBaseUrlCache;
      }
    } catch (_) {}
    return DEFAULT_CALC_BASE;
  }

  function isCartPage() {
    const h = (location.hostname || '').toLowerCase();
    const p = (location.pathname || '').toLowerCase();
    return h.startsWith('cart.') || /^\/(cart|sc)(\/|$)/.test(p);
  }

  function extractActiveCartItems(doc) {
    doc = doc || document;
    const exRe = /saved[-_]?for[-_]?later|savedforlater|similar[-_]?items|merch[-_]?module|sponsored[-_]?items|recently[-_]?viewed|related[-_]?items/i;
    const hdRe = /^(?:saved for later|sponsored|similar|recently viewed|related|you may also like|frequently bought)/i;

    function directHdText(c) {
      if (c.children && c.children.length) {
        for (const ch of c.children) {
          const ct = (ch.tagName || '').toUpperCase();
          if (ct === 'H1' || ct === 'H2' || ct === 'H3') return (ch.textContent || '').trim();
        }
      }
      try {
        const d = c.querySelector(':scope > h1, :scope > h2, :scope > h3');
        if (d) return (d.textContent || '').trim();
      } catch (_) {}
      return '';
    }

    function isEx(el) {
      let c = el;
      while (c && c.nodeType === 1) {
        const t = (c.tagName || '').toUpperCase();
        const idv = c.id || '';
        const cls = typeof c.className === 'string' ? c.className : '';
        if (t === 'BODY' || t === 'HTML' || t === 'MAIN' || idv === 'mainContent' || /(^|\s)app-cart(\s|$)/i.test(cls)) {
          return false;
        }
        if (t === 'HEADER' || t === 'FOOTER' || t === 'NAV' || t === 'ASIDE') return true;
        const h1 = c.querySelector ? c.querySelector('h1') : null;
        if (h1 && /shopping cart/i.test(h1.textContent || '')) return false;
        const cta = c.querySelector ? c.querySelector('[data-test-id="cta-top"], button[data-test-id*="checkout" i]') : null;
        if (cta) return false;
        const mk = `${idv} ${cls} ${c.getAttribute('data-test-id') || ''} ${c.getAttribute('data-testid') || ''}`;
        if (exRe.test(mk)) return true;
        if (t === 'SECTION' || t === 'DIV') {
          const dht = directHdText(c);
          if (dht && hdRe.test(dht)) return true;
        }
        c = c.parentElement;
      }
      return false;
    }

    function getIdFromNode(node) {
      if (!node) return '';
      const candidates = [];
      if (node.tagName && node.tagName.toUpperCase() === 'A') {
        candidates.push(node);
      } else if (node.querySelectorAll) {
        for (const a of node.querySelectorAll('a[href*="/itm/"], a[href*="item="], a[href*="itemId="]')) {
          candidates.push(a);
        }
      }
      candidates.push(node);
      for (const el of candidates) {
        const hr = String((el.getAttribute && el.getAttribute('href')) || el.href || '');
        const m1 = hr.match(/\/itm\/(?:[^/?#"']+\/)?(\d{9,15})/i);
        if (m1) return m1[1];
        const m2 = hr.match(/[?&](?:item|itemId|itm)=(\d{9,15})\b/i);
        if (m2) return m2[1];
        if (el.getAttribute) {
          for (const attr of ['data-itemid', 'data-item-id', 'data-listing-id']) {
            const av = String(el.getAttribute(attr) || '').trim();
            if (/^\d{9,15}$/.test(av)) return av;
          }
        }
      }
      return '';
    }

    const seen = new Set();
    const items = [];
    const pushItem = (id, qty) => {
      if (!id || seen.has(id) || items.length >= 40) return;
      seen.add(id);
      const q = parseInt(qty, 10);
      items.push({ id, qty: q >= 1 && q <= 99 ? q : 1 });
    };

    const rows = doc.querySelectorAll('.cart-bucket-lineitem, [data-test-id="cart-item"], [data-testid="cart-item"], [data-test-id="cart-line-item"], [data-testid="cart-line-item"], .cart-bucket .listsummary, [data-test-id="cart-bucket"] li, [data-testid="cart-bucket"] li');
    for (const row of rows) {
      if (isEx(row)) continue;
      const rid = getIdFromNode(row);
      if (!rid) continue;
      const sel = row.querySelector ? row.querySelector('select[data-test-id="qty-dropdown"], select[aria-label*="Quantity" i], select[name*="qty" i], select') : null;
      pushItem(rid, sel ? sel.value : 1);
    }

    const btns = doc.querySelectorAll('button, a, [role="button"], [data-test-id*="save-for-later" i]');
    for (const btn of btns) {
      const bt = (btn.textContent || '').trim();
      const dtid = String((btn.getAttribute && (btn.getAttribute('data-test-id') || btn.getAttribute('data-testid'))) || '');
      if (!(/^save for later$/i.test(bt) || /save[-_]?for[-_]?later/i.test(dtid))) continue;
      let cur = btn.parentElement;
      let step = 0;
      while (cur && step < 8) {
        if (isEx(cur)) break;
        const cid = getIdFromNode(cur);
        const linkCnt = cur.querySelectorAll ? cur.querySelectorAll('a[href*="/itm/"]').length : 0;
        if (cid && linkCnt <= 6) {
          const csel = cur.querySelector ? cur.querySelector('select[data-test-id="qty-dropdown"], select[aria-label*="Quantity" i], select[name*="qty" i], select') : null;
          pushItem(cid, csel ? csel.value : 1);
          break;
        }
        cur = cur.parentElement;
        step++;
      }
    }

    if (!items.length) {
      let cutHeading = null;
      for (const h of doc.querySelectorAll('h2, h3')) {
        if (hdRe.test((h.textContent || '').trim())) {
          cutHeading = h;
          break;
        }
      }
      const links = doc.querySelectorAll('main a[href*="/itm/"], #mainContent a[href*="/itm/"], .app-cart a[href*="/itm/"], a[href*="/itm/"], main a[href*="item="], #mainContent a[href*="item="], a[href*="item="]');
      for (const lk of links) {
        if (isEx(lk)) continue;
        if (cutHeading && cutHeading.compareDocumentPosition && (cutHeading.compareDocumentPosition(lk) & 4)) continue;
        const lid = getIdFromNode(lk);
        if (lid) pushItem(lid, 1);
      }
    }

    if (!items.length) {
      for (const flk of doc.querySelectorAll('a[href*="/itm/"], a[href*="item="]')) {
        let p = flk;
        let skipFb = false;
        while (p && p.nodeType === 1) {
          const pt = (p.tagName || '').toUpperCase();
          if (pt === 'HEADER' || pt === 'FOOTER' || pt === 'NAV' || pt === 'ASIDE') { skipFb = true; break; }
          const pcls = typeof p.className === 'string' ? p.className : '';
          const pmk = `${p.id || ''} ${pcls} ${p.getAttribute('data-test-id') || ''} ${p.getAttribute('data-testid') || ''}`;
          if (/saved[-_]?for[-_]?later|savedforlater/i.test(pmk)) { skipFb = true; break; }
          p = p.parentElement;
        }
        if (skipFb) continue;
        const fid = getIdFromNode(flk);
        if (fid) pushItem(fid, 1);
      }
    }

    return items;
  }

  function renderCartCalcBar() {
    let bar = document.getElementById('esd-cart-calc-bar');
    if (cartBarDismissed) {
      if (bar) bar.remove();
      return;
    }
    const items = extractActiveCartItems(document);
    if (!items.length) {
      if (bar) bar.remove();
      return;
    }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'esd-cart-calc-bar';
      bar.style.cssText = [
        'position:fixed', 'bottom:16px', 'right:16px', 'z-index:2147483647',
        'background:#0f172a', 'color:#f8fafc', 'border:2px solid #10b981',
        'border-radius:10px', 'padding:8px 12px', 'display:flex', 'align-items:center',
        'gap:10px', 'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif',
        'font-size:12px', 'box-shadow:0 8px 24px rgba(0,0,0,0.55)',
      ].join(';');
      document.body.appendChild(bar);
    }
    bar.innerHTML = '';

    const label = document.createElement('span');
    label.style.cssText = 'font-weight:700;color:#6ee7b7;';
    label.textContent = `🛒 ${items.length} Cart Item${items.length === 1 ? '' : 's'}`;
    bar.appendChild(label);

    const sendBtn = document.createElement('button');
    sendBtn.textContent = '🧮 Send to Crossgrade Calc';
    sendBtn.style.cssText = 'background:#059669;color:#fff;border:none;border-radius:6px;padding:6px 10px;font-size:11px;font-weight:700;cursor:pointer;';
    sendBtn.onclick = () => {
      const latest = extractActiveCartItems(document);
      if (!latest.length) return;
      const payload = latest.map((x) => `${x.id}:${x.qty}`).join(',');
      const url = `${calcBaseUrlCache}?import_cart=${encodeURIComponent(payload)}`;
      const w = window.open(url, '_blank', 'noopener');
      if (!w) location.href = url;
    };
    bar.appendChild(sendBtn);

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.title = 'Dismiss bar';
    closeBtn.style.cssText = 'background:transparent;border:none;color:#94a3b8;cursor:pointer;font-size:14px;padding:0 4px;';
    closeBtn.onclick = () => {
      cartBarDismissed = true;
      bar.remove();
    };
    bar.appendChild(closeBtn);
  }

  async function getStore() {
    const res = await storageGet(['sellerFlags', 'settings']);
    return {
      sellerFlags: (res && res.sellerFlags) || {},
      settings: Object.assign({}, DEFAULT_SETTINGS, (res && res.settings) || {}),
    };
  }

  async function saveSellerFlag(seller, result) {
    if (!seller) return;
    const key = seller.toLowerCase();
    const res = await storageGet(['sellerFlags']);
    const flags = (res && res.sellerFlags) || {};
    flags[key] = {
      seller,
      status: result.status,
      reasons: result.reasons || [],
      samples: result.samples || [],
      checkedAt: result.checkedAt || new Date().toISOString(),
    };
    await storageSet({ sellerFlags: flags });
  }

  function updateFlaggedVisibility(settings) {
    const flaggedCards = document.querySelectorAll('[data-esd-flagged="1"]');
    const isHidden = settings.filterMode === 'hide';
    for (const card of flaggedCards) {
      if (isHidden) {
        card.style.display = 'none';
      } else {
        card.style.display = '';
        if (settings.filterMode === 'dim') {
          card.style.opacity = '0.45';
          card.style.border = '1px solid #ef4444';
          card.style.borderRadius = '8px';
        } else {
          card.style.opacity = '';
          card.style.border = '';
        }
      }
    }
    renderSearchToggleBar(flaggedCards.length, settings);
  }

  function renderSearchToggleBar(count, settings) {
    let bar = document.getElementById('esd-search-toggle-bar');
    if (!count) {
      if (bar) bar.remove();
      return;
    }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'esd-search-toggle-bar';
      bar.style.cssText = [
        'position:fixed', 'bottom:16px', 'right:16px', 'z-index:2147483647',
        'background:#0f172a', 'color:#f8fafc', 'border:2px solid #ef4444',
        'border-radius:10px', 'padding:8px 12px', 'display:flex', 'align-items:center',
        'gap:10px', 'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif',
        'font-size:12px', 'box-shadow:0 8px 24px rgba(0,0,0,0.5)',
      ].join(';');
      document.body.appendChild(bar);
    }
    const isHidden = settings.filterMode === 'hide';
    bar.innerHTML = `<span style="font-weight:700;color:#fca5a5;">🚨 ${count} Flagged</span>`;
    const btn = document.createElement('button');
    btn.textContent = isHidden ? '👁️ Show Flagged' : '🙈 Hide Flagged';
    btn.style.cssText = `background:${isHidden ? '#10b981' : '#dc2626'};color:#fff;border:none;border-radius:6px;padding:5px 10px;font-size:11px;font-weight:700;cursor:pointer;`;
    btn.onclick = () => {
      settings.filterMode = isHidden ? 'dim' : 'hide';
      api.storage.local.set({ settings });
      updateFlaggedVisibility(settings);
    };
    bar.appendChild(btn);
  }

  function applySearchFilter(sellerFlags, settings) {
    const cards = document.querySelectorAll('li.s-item, li.s-card, [data-viewport]');
    let foundNew = false;
    for (const card of cards) {
      if (card.dataset.esdChecked) continue;
      card.dataset.esdChecked = '1';
      const txt = (card.innerText || '').toLowerCase();

      let hitReason = '';
      if (settings.flagClassifieds && txt.includes('classified ad')) {
        hitReason = 'Classified Ad (no eBay Buyer Protection)';
      }

      const info = extractCardSeller(card);
      if (info) {
        const hitFlag = D.lookupSellerFlag(sellerFlags, info.seller);
        if (hitFlag && hitFlag.status === 'flagged') {
          hitReason = `🚩 Flagged Seller (${info.seller}): ${(hitFlag.reasons || [])[0] || 'Fake/Shill risk'}`;
        } else if (settings.flagZeroFeedback && info.score === 0) {
          hitReason = `⚠️ Zero-Feedback Seller (${info.seller}: 0)`;
        }
      }

      if (!hitReason) continue;
      foundNew = true;
      card.dataset.esdFlagged = '1';
      if (!card.querySelector('.esd-flag-badge')) {
        const badge = document.createElement('div');
        badge.className = 'esd-flag-badge';
        badge.textContent = hitReason;
        badge.style.cssText = 'background:#991b1b;color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:6px;margin:4px 0;display:inline-block;';
        card.prepend(badge);
      }
    }
    if (foundNew || document.querySelector('[data-esd-flagged="1"]')) {
      updateFlaggedVisibility(settings);
    }
  }

  async function deepFetchSellerFeedback(seller, maxPages) {
    maxPages = maxPages || 7;
    const parser = new DOMParser();
    const allReviews = [];
    let totalAuto = 0;
    let pagesFetched = 0;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    for (let page = 1; page <= maxPages; page++) {
      const url = `https://www.ebay.com/fdbk/feedback_profile/${encodeURIComponent(seller)}?filter=feedback_page%3ARECEIVED_AS_SELLER&sort=RELEVANCEV2&items=200&page_id=${page}`;
      const r = await fetch(url, { credentials: 'include' });
      if (!r.ok) break;
      const html = await r.text();
      const doc = parser.parseFromString(html, 'text/html');
      const { reviews, autoSkipped } = D.extractFeedbackRows(doc);
      pagesFetched++;
      if (!reviews.length && !autoSkipped) break;
      allReviews.push(...reviews);
      totalAuto += autoSkipped;
      // Stop early if this page wasn't full (no more pages)
      if ((reviews.length + autoSkipped) < 150) break;
      if (page < maxPages) await sleep(900 + Math.floor(Math.random() * 500));
    }

    const res = D.scoreReviews(allReviews, totalAuto, seller);
    res.pagesFetched = pagesFetched;
    res.reasons.unshift(`Deep-scanned ${allReviews.length} human reviews across ${pagesFetched} page(s) (200/page)`);
    return res;
  }

  async function deepScanFeedbackPages(maxPages) {
    const seller = ((location.pathname.match(/\/(?:fdbk\/feedback_profile|str|usr)\/([^/?#]+)/i) || [])[1]) || '';
    const decoded = decodeURIComponent(seller);
    const res = await deepFetchSellerFeedback(decoded, maxPages || 7);
    await saveSellerFlag(res.seller, res);
    D.saveLocalFlag(res.seller, res);
    D.renderOverlay(res);
    return res;
  }

  function isChineseExclusiveListing() {
    const title = ((document.querySelector('h1') || {}).innerText || document.title || '').toLowerCase();
    if (!title) return false;
    if (/\bcbb[1-7]c\b|gem\s*pack|collect\s*151|\b151c\b|captain\s*pikachu|003\/sv-p|081\/s-p|17[0-3]\/151/.test(title)) {
      return true;
    }
    if (title.includes('chinese') && /exclusive|anniversary|gift\s*box|30th|csv\d/.test(title)) {
      return true;
    }
    return false;
  }

  async function auditSellerCrossAuctions(seller, currentItemId, extraRingAuthors) {
    const parser = new DOMParser();
    const itemIds = [];
    if (currentItemId) itemIds.push(currentItemId);

    // Fetch seller's active auctions to detect cross-auction shill-bidder overlap
    if (seller) {
      try {
        const sUrl = `https://www.ebay.com/sch/i.html?_ssn=${encodeURIComponent(seller)}&LH_Auction=1&_sop=1`;
        const r = await fetch(sUrl, { credentials: 'include' });
        if (r.ok) {
          const doc = parser.parseFromString(await r.text(), 'text/html');
          const links = Array.from(doc.querySelectorAll('a[href*="/itm/"]'));
          for (const a of links) {
            const m = (a.href || '').match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/);
            if (m && !itemIds.includes(m[1])) {
              itemIds.push(m[1]);
              if (itemIds.length >= 5) break;
            }
          }
        }
      } catch (_) {}
    }

    const commFlags = await D.fetchCommunityFlags().catch(() => ({}));
    const ringPool = D.collectRingAuthorsFromFlags(commFlags).concat(extraRingAuthors || []);

    const bidderToItems = {};
    const bidderScores = {};
    const reasons = [];
    let worstRisk = 0;
    let auctionsChecked = 0;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    for (const iid of itemIds.slice(0, 5)) {
      try {
        const r = await fetch(`https://www.ebay.com/bfl/viewbids/${encodeURIComponent(iid)}`, { credentials: 'include' });
        if (!r.ok) continue;
        const html = await r.text();
        const doc = parser.parseFromString(html, 'text/html');
        const bres = D.analyzeBidHistory(doc, ringPool);
        if (bres.totalBids > 0) auctionsChecked++;
        worstRisk = Math.max(worstRisk, bres.risk || 0);
        if (bres.risk > 0 && bres.reasons && bres.reasons.length) {
          reasons.push(`[Bids #${iid}] ${bres.reasons[0]}`);
        }
        // Extract anonymized bidder IDs for cross-auction overlap
        const rows = Array.from(doc.querySelectorAll('table tr, [data-testid="bid-history-row"], .ui-bid-history-row'));
        for (const row of rows) {
          const txt = (row.textContent || row.innerText || '').replace(/\s+/g, ' ');
          const bm = txt.match(/([a-z0-9][*]{2,}[a-z0-9])\s*\(\s*(\d+)\s*\)/i);
          if (!bm) continue;
          const bid = bm[1].toLowerCase();
          const sc = parseInt(bm[2], 10);
          if (!bidderToItems[bid]) bidderToItems[bid] = new Set();
          bidderToItems[bid].add(iid);
          bidderScores[bid] = sc;
        }
      } catch (_) {}
      await sleep(700);
    }

    // Flag bidders appearing across >= 2 different auctions by this same seller
    const repeatBidders = Object.entries(bidderToItems).filter(([, set]) => set.size >= 2);
    const lowRepeat = repeatBidders.filter(([bid]) => (bidderScores[bid] || 0) <= 15);
    if (lowRepeat.length >= 1) {
      worstRisk += 3;
      const summary = lowRepeat.slice(0, 3).map(([b, s]) => `${b}(${bidderScores[b]}) on ${s.size} auctions`).join(', ');
      reasons.push(`[Cross-Auction Shill] Low-feedback bidder(s) active across multiple auctions: ${summary}`);
    } else if (repeatBidders.length >= 2) {
      worstRisk += 2;
      reasons.push(`[Cross-Auction] ${repeatBidders.length} same bidder(s) active across multiple auctions of ${seller}`);
    }

    return { auctionsChecked, risk: worstRisk, reasons };
  }

  function isFreshVerification(entry) {
    if (!entry || !entry.checkedAt) return false;
    const ts = Date.parse(entry.checkedAt);
    return !isNaN(ts) && (Date.now() - ts) < 7 * 24 * 3600 * 1000;
  }

  async function digItemSellerAndBids(links, maxPages, autoUpload) {
    maxPages = maxPages || 7;
    const combinedReasons = [];
    let combinedSamples = [];
    let dupAuthors = [];
    let worstRisk = 0;

    // 1. Deep Seller Feedback profile (200/page x up to 7 pages = 1,400 reviews)
    if (links.seller) {
      try {
        const fres = await deepFetchSellerFeedback(links.seller, maxPages);
        worstRisk = Math.max(worstRisk, fres.risk || 0);
        combinedReasons.push(...(fres.reasons || []).map((x) => `[Feedback] ${x}`));
        combinedSamples = fres.samples || [];
        dupAuthors = fres.dupAuthors || [];
      } catch (e) {
        combinedReasons.push(`[Feedback] Could not fetch: ${e.message}`);
      }
    }

    // 2. Deep Cross-Auction Bid-History Shill Check (cross-checked against all known review-ring authors!)
    try {
      const cres = await auditSellerCrossAuctions(links.seller, links.itemId, dupAuthors);
      worstRisk = Math.max(worstRisk, cres.risk || 0);
      if (cres.reasons.length) {
        combinedReasons.push(...cres.reasons);
      } else if (cres.auctionsChecked > 0) {
        combinedReasons.push(`[Bids] Checked ${cres.auctionsChecked} seller auction(s) — no shill or review-ring overlap detected`);
      }
    } catch (e) {
      combinedReasons.push(`[Bids] Could not audit: ${e.message}`);
    }

    const status = worstRisk >= 3 ? 'flagged' : worstRisk >= 1 ? 'suspicious' : 'clean';
    const result = {
      pageType: 'item_dig',
      seller: links.seller,
      status,
      risk: worstRisk,
      reasons: combinedReasons.length ? combinedReasons : ['No seller feedback or bid anomalies detected'],
      samples: combinedSamples,
      dupAuthors,
      links,
      checkedAt: new Date().toISOString(),
    };
    if (links.seller) {
      await saveSellerFlag(links.seller, result);
      D.saveLocalFlag(links.seller, result);
      if (autoUpload !== false) {
        await D.uploadSellerFlag(result).catch(() => {});
      }
    }
    const calcItemUrl = links.itemId ? `${calcBaseUrlCache}?import_cart=${encodeURIComponent(links.itemId + ':1')}` : '';
    D.renderOverlay(result, { digFn: () => digItemSellerAndBids(links, 7, true), calcItemUrl });
    return result;
  }

  async function init(forceManual) {
    await getCalcBaseUrl();
    const { sellerFlags, settings } = await getStore();
    const commFlags = await D.fetchCommunityFlags();
    const mergedFlags = Object.assign({}, commFlags, sellerFlags);
    const p = location.pathname.toLowerCase();

    if (isCartPage()) {
      renderCartCalcBar();
      if (!cartObserverAttached && document.body) {
        cartObserverAttached = true;
        let t = null;
        const obs = new MutationObserver(() => {
          if (t) clearTimeout(t);
          t = setTimeout(renderCartCalcBar, 250);
        });
        obs.observe(document.body, { childList: true, subtree: true });
      }
      return;
    }

    if (p.includes('/sch/')) {
      applySearchFilter(mergedFlags, settings);
      if (forceManual) {
        const res = D.scanSearchResults(document, mergedFlags);
        D.renderOverlay(res);
      } else {
        const obs = new MutationObserver(() => applySearchFilter(mergedFlags, settings));
        obs.observe(document.body, { childList: true, subtree: true });
      }
      return;
    }

    if (!settings.autoOverlay && !forceManual) return;

    if (p.includes('/bfl/viewbids/')) {
      await D.runAuto();
    } else if (p.includes('/fdbk/feedback_profile/') || ((p.includes('/str/') || p.includes('/usr/')) && location.search.toLowerCase().includes('feedback'))) {
      const res = await D.runAuto({ deepScanFn: () => deepScanFeedbackPages(7) });
      if (res && res.seller) await saveSellerFlag(res.seller, res);
    } else if (p.includes('/itm/')) {
      const links = D.getItemQuickLinks(document);
      const cached = D.lookupSellerFlag(mergedFlags, links.seller);
      const verifiedInDb = isFreshVerification(cached);
      const calcItemUrl = links.itemId ? `${calcBaseUrlCache}?import_cart=${encodeURIComponent(links.itemId + ':1')}` : '';

      if (forceManual) {
        D.renderOverlay({
          pageType: 'item',
          seller: links.seller,
          status: 'info',
          reasons: ['🔎 Running deep feedback (7×200) + cross-auction shill research...'],
          links,
        }, { calcItemUrl });
        await digItemSellerAndBids(links, 7, true);
      } else if (!verifiedInDb && isChineseExclusiveListing()) {
        D.renderOverlay({
          pageType: 'item',
          seller: links.seller,
          status: 'info',
          reasons: ['🇨🇳 New unverified Chinese Exclusive seller — running deep feedback (7×200) + cross-auction bid audit...'],
          links,
        }, { calcItemUrl });
        await digItemSellerAndBids(links, 7, true);
      } else if (verifiedInDb) {
        D.renderOverlay(Object.assign({}, cached, { links }), { digFn: () => digItemSellerAndBids(links, 7, true), calcItemUrl });
      } else {
        D.renderOverlay({
          pageType: 'item',
          seller: links.seller,
          status: 'info',
          reasons: ['Seller not yet in DB. Click "Check Seller & Bids" for deep feedback (7×200) + cross-auction bid research.'],
          links,
          checkedAt: new Date().toISOString(),
        }, { digFn: () => digItemSellerAndBids(links, 7, true), calcItemUrl });
      }
    } else if (forceManual) {
      await D.runAuto();
    }
  }

  const BAD_SELLER_WORDS = new Set(['seller', 'feedback', 'ratings', 'rating', 'reviews', 'review', 'bids', 'bid', 'watchers', 'sold', 'shipping', 'free', 'new', 'used', 'psa', 'cgc', 'bgs', 'tag', 'pokemon', 'chinese', 'japanese', 'english', 'box', 'pack', 'card', 'booster', 'edition', 'holo', 'mint', 'gem', 'lot', 'set', 'from', 'more', 'items']);

  function extractCardSeller(card) {
    const infoEl = card.querySelector('.s-item__seller-info-text, .s-card__seller-info, [class*="seller-info"]');
    const pool = infoEl ? (infoEl.innerText || '') : (card.innerText || '');
    const cleaned = pool.replace(/\s+/g, ' ');
    let m = cleaned.match(/\b([a-z0-9][a-z0-9._-]{2,34})\s*\(\s*([\d,]+)\s*\)\s*([\d.]+)%/i);
    if (!m && infoEl) {
      m = cleaned.match(/\b([a-z0-9][a-z0-9._-]{2,34})\s*\(\s*([\d,]+)\s*\)/i);
    }
    if (!m) return null;
    const seller = m[1];
    if (BAD_SELLER_WORDS.has(seller.toLowerCase())) return null;
    const score = parseInt(m[2].replace(/,/g, ''), 10);
    const pct = m[3] ? parseFloat(m[3]) : null;
    return { seller, score, pct };
  }

  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'ESD_SEND_CART_TO_CALC') {
      (async () => {
        const calcBaseUrl = await getCalcBaseUrl();
        if (isCartPage()) {
          const items = extractActiveCartItems(document);
          sendResponse({ ok: items.length > 0, mode: 'cart', items, calcBaseUrl });
          return;
        }
        const m = (location.pathname || '').match(/\/itm\/(?:[^/?#]+\/)?(\d{9,15})/i);
        if (m) {
          sendResponse({ ok: true, mode: 'item', items: [{ id: m[1], qty: 1 }], calcBaseUrl });
          return;
        }
        sendResponse({ ok: false, reason: 'not_cart_or_item', calcBaseUrl });
      })();
      return true;
    }
    if (msg.type === 'ESD_RUN_MANUAL_SCAN') {
      init(true).then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === 'ESD_DEEP_AUDIT_SELLER') {
      (async () => {
        const fres = await deepFetchSellerFeedback(msg.seller, msg.maxPages || 7);
        const cres = await auditSellerCrossAuctions(msg.seller, null, fres.dupAuthors || []);
        const risk = Math.max(fres.risk || 0, cres.risk || 0);
        const status = risk >= 3 ? 'flagged' : risk >= 1 ? 'suspicious' : 'clean';
        const reasons = [...(fres.reasons || []), ...(cres.reasons || [])];
        if (!cres.reasons.length && cres.auctionsChecked > 0) {
          reasons.push(`Checked ${cres.auctionsChecked} seller auction(s) — no shill or review-ring overlap`);
        }
        sendResponse({
          ok: true,
          result: {
            seller: fres.seller || msg.seller,
            status,
            risk,
            totalReviews: fres.totalReviews,
            distinctDups: fres.distinctDups,
            dupCount: fres.dupCount,
            dupAuthors: fres.dupAuthors || [],
            pagesFetched: fres.pagesFetched,
            auctionsChecked: cres.auctionsChecked,
            reasons,
            samples: fres.samples,
            checkedAt: new Date().toISOString(),
          },
        });
      })().catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === 'ESD_AUDIT_BIDS') {
      fetch(`https://www.ebay.com/bfl/viewbids/${encodeURIComponent(msg.itemId)}`, { credentials: 'include' })
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((html) => {
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const res = D.analyzeBidHistory(doc);
          sendResponse({ ok: true, result: res });
        })
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type !== 'ESD_SCAN_SEARCH') return;
    const cards = Array.from(document.querySelectorAll('li.s-item, li.s-card, [data-viewport]'));
    const sellers = [];
    const auctions = [];
    const seen = new Set();
    const seenAuc = new Set();
    for (const card of cards) {
      const txt = (card.innerText || '').replace(/\s+/g, ' ');
      const isClassified = txt.toLowerCase().includes('classified ad');
      const info = extractCardSeller(card);
      const link = card.querySelector('a[href*="/itm/"]');
      const im = link && link.href ? link.href.match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/) : null;
      const itemId = im ? im[1] : '';
      if (itemId && /\b[1-9]\d*\s+bids?\b/i.test(txt) && !seenAuc.has(itemId)) {
        seenAuc.add(itemId);
        auctions.push({ itemId, seller: info ? info.seller : '' });
      }
      if (!info) continue;
      const key = info.seller.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      sellers.push({
        seller: info.seller,
        score: info.score,
        pct: info.pct,
        isClassified,
      });
    }
    sendResponse({ ok: true, cards: cards.length, sellers, auctions });
    return true;
  });

  const extVer = (api.runtime && api.runtime.getManifest) ? api.runtime.getManifest().version : '?';
  console.info(`[eBay Shill Detector v${extVer}] active on ${location.pathname}`);
  init(false);
})();
