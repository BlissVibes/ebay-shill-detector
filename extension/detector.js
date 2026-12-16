/* eBay Shill-Bidder & Copy-Paste Fake Review Detector — Shared Engine */
(function (global) {
  'use strict';

  const AUTO_FEEDBACK_PATTERNS = [
    /^order\s+(was\s+)?delivered\s+on\s+time/i,
    /^item\s+(was\s+)?delivered\s+on\s+time/i,
    /^automated\s+feedback/i,
    /^ebay\s+automated\s+feedback/i,
    /^delivery\s+confirmed\s+on\s+time/i,
    /^arrived\s+on\s+time[\s.!]*$/i,
  ];

  function normalizeText(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isAutoFeedback(text, rowEl) {
    if (rowEl) {
      const full = (rowEl.innerText || '').toLowerCase();
      if (full.includes('automated feedback') || full.includes('verified delivery')) {
        if (AUTO_FEEDBACK_PATTERNS.some((re) => re.test(text.trim()))) return true;
      }
      if (rowEl.querySelector('[data-testid*="auto"], .auto-feedback, .fdbk-auto')) {
        return true;
      }
    }
    return AUTO_FEEDBACK_PATTERNS.some((re) => re.test(String(text || '').trim()));
  }

  function jaccardSimilarity(a, b) {
    const sa = new Set(a.split(' ').filter((w) => w.length > 2));
    const sb = new Set(b.split(' ').filter((w) => w.length > 2));
    if (!sa.size || !sb.size) return 0;
    let inter = 0;
    for (const w of sa) if (sb.has(w)) inter++;
    return inter / (sa.size + sb.size - inter);
  }

  function extractSellerFromUrl() {
    const m = location.pathname.match(/\/(?:fdbk\/feedback_profile|str|usr)\/([^/?#]+)/i);
    if (m) return decodeURIComponent(m[1]);
    const u = new URLSearchParams(location.search).get('userid');
    return u || '';
  }

  function isFeedbackPage() {
    const p = location.pathname.toLowerCase();
    const s = location.search.toLowerCase();
    const h = location.hash.toLowerCase();
    return (
      p.includes('/fdbk/feedback_profile/') ||
      ((p.includes('/str/') || p.includes('/usr/')) && (s.includes('feedback') || h.includes('feedback')))
    );
  }

  function analyzeBidHistory(doc, knownRingAuthors) {
    doc = doc || document;
    const rows = Array.from(
      doc.querySelectorAll('table tr, [data-testid="bid-history-row"], .ui-bid-history-row')
    );
    const bids = [];
    for (const r of rows) {
      const txt = (r.textContent || r.innerText || '').replace(/\s+/g, ' ').trim();
      if (!txt) continue;
      // Match anonymized bidder like a***b (0) or a***b ( 12 )
      const bm = txt.match(/([a-z0-9][*]{2,}[a-z0-9])\s*\(\s*(\d+)\s*\)/i);
      if (!bm) continue;
      const bidder = bm[1].toLowerCase();
      const score = parseInt(bm[2], 10);
      const pm = txt.match(/\$\s*([\d,]+\.\d{2})/);
      const amount = pm ? parseFloat(pm[1].replace(/,/g, '')) : null;
      bids.push({ bidder, score, amount, raw: txt });
    }

    const pageText = (doc.body ? (doc.body.textContent || doc.body.innerText || '') : '').toLowerCase();
    const retractionsMatch = pageText.match(/(\d+)\s+retract/i);
    const retractions = retractionsMatch ? parseInt(retractionsMatch[1], 10) : 0;

    const reasons = [];
    let risk = 0;

    // Cross-check against known copy-paste review-ring authors (exact masked ID + score within ±3)
    const ringPool = Array.isArray(knownRingAuthors) ? knownRingAuthors : loadRingAuthors();
    if (ringPool.length && bids.length) {
      const matched = new Set();
      for (const b of bids) {
        for (const a of ringPool) {
          if (!a || !a.id) continue;
          if (a.id.toLowerCase() === b.bidder && Math.abs((a.score ?? -999) - b.score) <= 3) {
            matched.add(`${b.bidder}(${b.score})${a.seller ? ' from ' + a.seller : ''}`);
          }
        }
      }
      if (matched.size) {
        risk += 4;
        reasons.push(`🚨 REVIEW-RING SHILL MATCH: Bidder(s) ${Array.from(matched).slice(0, 3).join(', ')} match known copy-paste review authors!`);
      }
    }

    const uniqueLow = new Set(bids.filter((b) => b.score <= 5).map((b) => b.bidder));
    const lowBids = bids.filter((b) => b.score < 10);
    const lowRatio = bids.length ? lowBids.length / bids.length : 0;

    if (uniqueLow.size >= 2) {
      risk += 2;
      reasons.push(`${uniqueLow.size} unique low-feedback bidders (≤5)`);
    } else if (uniqueLow.size === 1 && lowBids.length >= 3) {
      risk += 2;
      reasons.push(`1 low-feedback bidder placed ${lowBids.length} bids`);
    }

    if (bids.length >= 4 && lowRatio >= 0.4) {
      risk += 2;
      reasons.push(`${Math.round(lowRatio * 100)}% of bids (${lowBids.length}/${bids.length}) from <10 feedback accounts`);
    }

    // Check rapid/repeated incremental bidding by same low-feedback bidder
    const bidderCounts = {};
    for (const b of lowBids) bidderCounts[b.bidder] = (bidderCounts[b.bidder] || 0) + 1;
    for (const [bidder, cnt] of Object.entries(bidderCounts)) {
      if (cnt >= 3) {
        risk += 1;
        reasons.push(`Bidder ${bidder} placed ${cnt} incremental bids`);
      }
    }

    if (retractions >= 1) {
      risk += 1;
      reasons.push(`${retractions} bid retraction(s) on this listing`);
    }

    const status = risk >= 3 ? 'flagged' : risk >= 1 ? 'suspicious' : 'clean';
    return {
      pageType: 'bid_history',
      status,
      risk,
      totalBids: bids.length,
      reasons: reasons.length ? reasons : [`${bids.length} bids scanned — no shill patterns triggered`],
      samples: [],
      checkedAt: new Date().toISOString(),
    };
  }

  function extractFeedbackRows(doc) {
    doc = doc || document;
    const selectors = [
      '.card__comment span',
      '[data-testid="feedback-cards"] .card__comment',
      'table.FbOuterAddComm td:nth-child(2)',
      '.fdbk-container__details__comment span',
      '.fdbk-container__details__comment',
    ];
    let nodes = [];
    for (const sel of selectors) {
      const found = Array.from(doc.querySelectorAll(sel));
      if (found.length >= 2) {
        nodes = found;
        break;
      }
    }
    const reviews = [];
    let autoSkipped = 0;
    for (const el of nodes) {
      const text = (el.textContent || el.innerText || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length < 3) continue;
      const rowEl = el.closest('tr, li, .card, [data-testid="feedback-card"]');
      if (isAutoFeedback(text, rowEl)) {
        autoSkipped++;
        continue;
      }
      const rowTxt = rowEl ? (rowEl.textContent || rowEl.innerText || '').replace(/\s+/g, ' ') : '';
      const am = rowTxt.match(/([a-z0-9][*]{2,}[a-z0-9])\s*\(\s*(\d+)\s*\)/i);
      const author = am ? am[1].toLowerCase() : '';
      const authorScore = am ? parseInt(am[2], 10) : null;
      reviews.push({ text, norm: normalizeText(text), el: rowEl || el, author, authorScore });
    }
    return { reviews, autoSkipped };
  }

  const RING_AUTHORS_KEY = 'esd_ring_authors_v1';
  function loadRingAuthors() {
    try { return JSON.parse(localStorage.getItem(RING_AUTHORS_KEY) || '[]'); } catch (_) { return []; }
  }
  function saveRingAuthors(list) {
    if (!Array.isArray(list) || !list.length) return;
    try {
      const cur = loadRingAuthors();
      const map = new Map(cur.map((a) => [`${a.id}|${a.score}`, a]));
      for (const a of list) {
        if (a && a.id && a.score != null) map.set(`${a.id.toLowerCase()}|${a.score}`, a);
      }
      localStorage.setItem(RING_AUTHORS_KEY, JSON.stringify(Array.from(map.values()).slice(-500)));
    } catch (_) {}
  }

  function scoreReviews(reviews, autoSkipped, seller) {
    const groups = {};
    for (const r of reviews) {
      if (!r.norm) continue;
      if (!groups[r.norm]) groups[r.norm] = { text: r.text, count: 0, els: [], authors: [] };
      groups[r.norm].count++;
      if (r.el) groups[r.norm].els.push(r.el);
      if (r.author && r.authorScore != null) {
        groups[r.norm].authors.push({ id: r.author, score: r.authorScore });
      }
    }

    let dupCount = 0;
    const exactClusters = [];
    const dupEls = [];
    const dupAuthorMap = new Map();
    const resolvedSeller = seller || extractSellerFromUrl();
    for (const [norm, g] of Object.entries(groups)) {
      if (g.count < 2) continue;
      const isUltraShort = norm.length <= 12;
      if (isUltraShort && g.count < 8) continue;
      dupCount += g.count;
      const longExact = norm.length >= 20 && g.count >= 3;
      exactClusters.push({ text: g.text, count: g.count, longExact, els: g.els });
      for (const el of g.els) dupEls.push({ el, text: g.text, count: g.count });
      for (const a of g.authors) {
        const ak = `${a.id}|${a.score}`;
        const prev = dupAuthorMap.get(ak) || { id: a.id, score: a.score, seller: resolvedSeller, count: 0 };
        prev.count++;
        dupAuthorMap.set(ak, prev);
      }
    }
    exactClusters.sort((a, b) => b.count - a.count);
    const dupAuthors = Array.from(dupAuthorMap.values()).sort((a, b) => b.count - a.count);
    if (dupAuthors.length) saveRingAuthors(dupAuthors);

    // Highlight all duplicated review rows directly on the page
    exactClusters.forEach((c, idx) => {
      c.els.forEach((el) => {
        if (!el || !el.style) return;
        el.style.outline = '2px solid #ef4444';
        el.style.outlineOffset = '2px';
        el.style.borderRadius = '6px';
        el.dataset.esdDupGroup = String(idx + 1);
      });
    });

    // Near-duplicate check on unique long reviews (>= 20 chars)
    const longUniques = Object.keys(groups).filter((k) => k.length >= 20).slice(0, 80);
    let nearDupPairs = 0;
    for (let i = 0; i < longUniques.length; i++) {
      for (let j = i + 1; j < longUniques.length; j++) {
        if (jaccardSimilarity(longUniques[i], longUniques[j]) >= 0.85) {
          nearDupPairs++;
        }
      }
    }

    const total = reviews.length;
    const distinctDups = exactClusters.length;
    const dupRate = total ? dupCount / total : 0;
    const reasons = [];
    let risk = 0;

    if (distinctDups > 0) {
      reasons.push(`${distinctDups} distinct duplicated message(s) · ${dupCount}/${total} (${Math.round(dupRate * 100)}%) visible human reviews`);
    }
    if (dupAuthors.length > 0) {
      const topA = dupAuthors.slice(0, 4).map((a) => `${a.id}(${a.score})`).join(', ');
      reasons.push(`Tracked ${dupAuthors.length} duplicate-review author signature(s) for shill cross-check: ${topA}`);
    }
    if (total >= 5 && dupRate >= 0.25) {
      risk += 3;
    }
    const longExactHits = exactClusters.filter((c) => c.longExact);
    if (longExactHits.length) {
      risk += 3;
      reasons.push(`${longExactHits.length} long review(s) (≥20 chars) repeated ≥3× verbatim`);
    }
    if (nearDupPairs >= 3) {
      risk += 1;
      reasons.push(`${nearDupPairs} near-duplicate template review pairs (≥85% similarity)`);
    }
    if (autoSkipped > 0) {
      reasons.push(`Excluded ${autoSkipped} eBay auto-generated delivery review(s)`);
    }

    const status = risk >= 3 ? 'flagged' : risk >= 1 ? 'suspicious' : 'clean';
    return {
      pageType: 'feedback_profile',
      seller: resolvedSeller,
      status,
      risk,
      totalReviews: total,
      distinctDups,
      dupCount,
      dupAuthors,
      autoSkipped,
      reasons: reasons.length ? reasons : [`${total} visible human reviews scanned — 0 duplicates found`],
      samples: exactClusters.map((c) => `"${c.text.slice(0, 90)}" (${c.count}×)`),
      dupEls,
      checkedAt: new Date().toISOString(),
    };
  }

  function analyzeFeedbackProfile(doc, sellerOverride) {
    const { reviews, autoSkipped } = extractFeedbackRows(doc || document);
    return scoreReviews(reviews, autoSkipped, sellerOverride || extractSellerFromUrl());
  }

  function getItemQuickLinks(doc) {
    doc = doc || document;
    const m = location.pathname.match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/);
    const itemId = m ? m[1] : '';
    let seller = '';
    // Priority 1: feedback_profile/ or _ssn= or /usr/ or userid= (always the real eBay username, not store slug)
    const fdbkLink = doc.querySelector('a[href*="feedback_profile/"]');
    const ssnLink = doc.querySelector('a[href*="_ssn="]');
    const usrLink = doc.querySelector('a[href*="/usr/"]');
    const uidLink = doc.querySelector('a[href*="userid="]');
    if (fdbkLink && fdbkLink.href) {
      const sm = fdbkLink.href.match(/feedback_profile\/([^/?#]+)/i);
      if (sm) seller = decodeURIComponent(sm[1]);
    }
    if (!seller && ssnLink && ssnLink.href) {
      const sm = ssnLink.href.match(/[?&]_ssn=([^&#]+)/i);
      if (sm) seller = decodeURIComponent(sm[1]);
    }
    if (!seller && usrLink && usrLink.href) {
      const sm = usrLink.href.match(/\/usr\/([^/?#]+)/i);
      if (sm) seller = decodeURIComponent(sm[1]);
    }
    if (!seller && uidLink && uidLink.href) {
      const sm = uidLink.href.match(/[?&]userid=([^&#]+)/i);
      if (sm) seller = decodeURIComponent(sm[1]);
    }
    // Priority 2: inline JSON sellerUsername in page HTML
    if (!seller && doc.documentElement) {
      const html = doc.documentElement.innerHTML || '';
      const jm = html.match(/"(?:sellerUsername|sellerUserName|sellerId)"\s*:\s*"([a-z0-9._-]{3,40})"/i);
      if (jm) seller = jm[1];
    }
    // Priority 3: fallback to /str/ store slug
    if (!seller) {
      const strLink = doc.querySelector('a[href*="/str/"]');
      if (strLink && strLink.href) {
        const sm = strLink.href.match(/\/str\/([^/?#]+)/i);
        if (sm) seller = decodeURIComponent(sm[1]);
      }
    }
    return {
      itemId,
      seller,
      bidsUrl: itemId ? `https://www.ebay.com/bfl/viewbids/${itemId}` : '',
      fdbkUrl: seller ? `https://www.ebay.com/fdbk/feedback_profile/${encodeURIComponent(seller)}?filter=feedback_page%3ARECEIVED_AS_SELLER&sort=RELEVANCEV2&items=200` : '',
    };
  }

  function normSellerKey(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function lookupSellerFlag(flagsMap, seller) {
    if (!flagsMap || !seller) return null;
    const exact = flagsMap[seller.toLowerCase()];
    if (exact) return exact;
    const norm = normSellerKey(seller);
    if (!norm) return null;
    for (const [k, v] of Object.entries(flagsMap)) {
      if (normSellerKey(k) === norm || normSellerKey(v && v.seller) === norm) return v;
    }
    return null;
  }

  function renderOverlay(result, opts) {
    opts = opts || {};
    const existing = document.getElementById('ebay-shill-detector-overlay');
    if (existing) existing.remove();

    const colors = {
      flagged: { border: '#ef4444', badge: '#991b1b', label: '🚩 FLAGGED — High Risk' },
      suspicious: { border: '#f59e0b', badge: '#92400e', label: '🟡 SUSPICIOUS' },
      clean: { border: '#10b981', badge: '#065f46', label: '✅ CLEAN' },
      info: { border: '#38bdf8', badge: '#075985', label: '🔍 eBay Shill Detector' },
    };
    const cfg = colors[result.status] || colors.info;

    const box = document.createElement('div');
    box.id = 'ebay-shill-detector-overlay';
    box.style.cssText = [
      'position:fixed', 'top:16px', 'right:16px', 'z-index:2147483647',
      'width:330px', 'max-width:92vw', 'background:#0f172a', 'color:#f8fafc',
      `border:2px solid ${cfg.border}`, 'border-radius:12px', 'padding:12px 14px',
      'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif',
      'font-size:12px', 'line-height:1.45', 'box-shadow:0 12px 32px rgba(0,0,0,0.55)',
    ].join(';');

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;';
    header.innerHTML = `<span style="background:${cfg.badge};color:#fff;padding:2px 8px;border-radius:6px;font-weight:700;font-size:11px;">${cfg.label}</span>`;
    const closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'background:transparent;border:none;color:#94a3b8;cursor:pointer;font-size:14px;padding:0 4px;';
    closeBtn.onclick = () => box.remove();
    header.appendChild(closeBtn);
    box.appendChild(header);

    if (result.seller) {
      const sDiv = document.createElement('div');
      sDiv.style.cssText = 'color:#94a3b8;font-size:11px;margin-bottom:6px;';
      sDiv.textContent = `Seller: ${result.seller}`;
      box.appendChild(sDiv);
    }

    if (result.reasons && result.reasons.length) {
      const ul = document.createElement('ul');
      ul.style.cssText = 'margin:0 0 8px 16px;padding:0;';
      for (const r of result.reasons) {
        const li = document.createElement('li');
        li.textContent = r;
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }

    if (result.samples && result.samples.length) {
      const samp = document.createElement('div');
      samp.style.cssText = 'background:#1e293b;border-radius:6px;padding:6px 8px;margin-bottom:8px;font-size:11px;color:#cbd5e1;max-height:140px;overflow-y:auto;';
      samp.innerHTML = `<div style="font-weight:600;margin-bottom:3px;color:#f8fafc;">Duplicated Messages (${result.samples.length} distinct):</div>` +
        result.samples.map((s) => `<div style="margin-bottom:2px;">• ${s.replace(/</g, '&lt;')}</div>`).join('');
      box.appendChild(samp);
    }

    if (result.dupEls && result.dupEls.length) {
      let curIdx = -1;
      const nav = document.createElement('div');
      nav.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;background:#1e293b;border-radius:6px;padding:5px 8px;margin-bottom:8px;';
      const prevBtn = document.createElement('button');
      prevBtn.textContent = '◀ Prev Dup';
      prevBtn.style.cssText = 'background:#334155;color:#f8fafc;border:none;border-radius:5px;padding:3px 7px;font-size:11px;font-weight:600;cursor:pointer;';
      const counter = document.createElement('span');
      counter.textContent = `0 / ${result.dupEls.length} dups`;
      counter.style.cssText = 'font-size:11px;color:#fbbf24;font-weight:700;';
      const nextBtn = document.createElement('button');
      nextBtn.textContent = 'Next Dup ▶';
      nextBtn.style.cssText = 'background:#334155;color:#f8fafc;border:none;border-radius:5px;padding:3px 7px;font-size:11px;font-weight:600;cursor:pointer;';

      const jump = (delta) => {
        if (curIdx >= 0 && result.dupEls[curIdx]?.el) {
          result.dupEls[curIdx].el.style.outline = '2px solid #ef4444';
          result.dupEls[curIdx].el.style.backgroundColor = '';
        }
        curIdx = (curIdx + delta + result.dupEls.length) % result.dupEls.length;
        const target = result.dupEls[curIdx].el;
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.style.outline = '3px solid #fbbf24';
          target.style.backgroundColor = 'rgba(251, 191, 36, 0.15)';
        }
        counter.textContent = `${curIdx + 1} / ${result.dupEls.length} dups`;
      };
      prevBtn.onclick = () => jump(-1);
      nextBtn.onclick = () => jump(1);
      nav.appendChild(prevBtn);
      nav.appendChild(counter);
      nav.appendChild(nextBtn);
      box.appendChild(nav);
    }

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;';

    if (opts.digFn) {
      const digBtn = document.createElement('button');
      digBtn.textContent = '🔎 Check Seller & Bids';
      digBtn.style.cssText = 'background:#7c3aed;color:#fff;border:none;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:700;cursor:pointer;';
      digBtn.onclick = () => { digBtn.disabled = true; digBtn.textContent = 'Checking...'; opts.digFn(); };
      actions.appendChild(digBtn);
    }

    if (opts.deepScanFn) {
      const dsBtn = document.createElement('button');
      dsBtn.textContent = '🔎 Deep Scan (7×200)';
      dsBtn.style.cssText = 'background:#2563eb;color:#fff;border:none;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:600;cursor:pointer;';
      dsBtn.onclick = () => { dsBtn.disabled = true; dsBtn.textContent = 'Deep Scanning...'; opts.deepScanFn(); };
      actions.appendChild(dsBtn);
    }

    if (result.links) {
      if (result.links.bidsUrl) {
        const a = document.createElement('a');
        a.href = result.links.bidsUrl;
        a.target = '_blank';
        a.textContent = '📊 Bid History';
        a.style.cssText = 'background:#0ea5e9;color:#fff;text-decoration:none;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:600;';
        actions.appendChild(a);
      }
      if (result.links.fdbkUrl) {
        const a = document.createElement('a');
        a.href = result.links.fdbkUrl;
        a.target = '_blank';
        a.textContent = '💬 Seller Feedback';
        a.style.cssText = 'background:#10b981;color:#fff;text-decoration:none;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:600;';
        actions.appendChild(a);
      }
    }

    if (opts.calcItemUrl) {
      const ca = document.createElement('a');
      ca.href = opts.calcItemUrl;
      ca.target = '_blank';
      ca.rel = 'noopener';
      ca.textContent = '🧮 + Crossgrade Calc';
      ca.style.cssText = 'background:#059669;color:#fff;text-decoration:none;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:700;';
      actions.appendChild(ca);
    }

    if (result.seller && (result.status === 'flagged' || result.status === 'suspicious')) {
      const upBtn = document.createElement('button');
      upBtn.textContent = '☁️ Upload Flag to DB';
      upBtn.style.cssText = 'background:#dc2626;color:#fff;border:none;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:600;cursor:pointer;';
      upBtn.onclick = async () => {
        upBtn.disabled = true;
        upBtn.textContent = 'Uploading...';
        const resUp = await uploadSellerFlag(result);
        if (resUp === true || (resUp && resUp.ok)) {
          upBtn.textContent = '✓ Uploaded to DB!';
        } else {
          upBtn.disabled = false;
          upBtn.textContent = '⚠️ Upload Failed';
          upBtn.title = (resUp && resUp.error) ? resUp.error : 'Check console';
        }
      };
      actions.appendChild(upBtn);
    }

    const copyBtn = document.createElement('button');
    copyBtn.textContent = '📋 Copy Flag JSON';
    copyBtn.style.cssText = 'background:#334155;color:#f8fafc;border:none;border-radius:6px;padding:5px 9px;font-size:11px;cursor:pointer;';
    copyBtn.onclick = () => {
      navigator.clipboard?.writeText(JSON.stringify(result, null, 2));
      copyBtn.textContent = '✓ Copied';
      setTimeout(() => (copyBtn.textContent = '📋 Copy Flag JSON'), 1500);
    };
    actions.appendChild(copyBtn);

    box.appendChild(actions);
    document.body.appendChild(box);
  }

  const FB_API_KEY = 'AIzaSyD4O-ArXWP7N7qg6eEG00zOnsLQl2hiqpU';
  const FB_PROJECT = 'ebayshilldetector';
  const FB_BASE = `https://firestore.googleapis.com/v1/projects/${FB_PROJECT}/databases/(default)/documents`;
  const FB_AUTH_KEY = 'esd_fb_auth_v1';
  const FB_CACHE_KEY = 'esd_fb_cache_v1';

  function sendBgMessage(msg) {
    const extApi = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);
    if (!extApi || !extApi.runtime || !extApi.runtime.sendMessage) return Promise.resolve(null);
    if (typeof browser !== 'undefined') {
      return extApi.runtime.sendMessage(msg).catch(() => null);
    }
    return new Promise((resolve) => {
      try {
        extApi.runtime.sendMessage(msg, (resp) => {
          if (extApi.runtime.lastError) resolve(null);
          else resolve(resp || null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function fbGetAuth() {
    try {
      const cached = JSON.parse(localStorage.getItem(FB_AUTH_KEY) || 'null');
      if (cached && cached.idToken && cached.expiresAt > Date.now() + 60000) return cached;
    } catch (_) {}
    try {
      const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FB_API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnSecureToken: true }),
      });
      if (!r.ok) return null;
      const d = await r.json();
      const auth = { idToken: d.idToken, localId: d.localId, expiresAt: Date.now() + (Number(d.expiresIn || 3600) * 1000) };
      try { localStorage.setItem(FB_AUTH_KEY, JSON.stringify(auth)); } catch (_) {}
      return auth;
    } catch (_) {
      return null;
    }
  }

  async function uploadSellerFlag(res) {
    if (!res || !res.seller) return false;
    const dupAuthorStrs = (res.dupAuthors || []).slice(0, 50).map((a) => `${a.id}|${a.score}`);
    // Prefer extension background script (exempt from eBay page CSP)
    const bgResp = await sendBgMessage({
      type: 'ESD_FB_UPLOAD',
      payload: {
        seller: res.seller,
        status: res.status || 'flagged',
        reasons: (res.reasons || []).slice(0, 10),
        dupAuthors: dupAuthorStrs,
        checkedAt: res.checkedAt || new Date().toISOString(),
      },
    });
    if (bgResp) {
      if (!bgResp.ok) console.error('[eBay Shill Detector] BG upload error:', bgResp.error);
      try { localStorage.removeItem(FB_CACHE_KEY); } catch (_) {}
      return bgResp.ok ? true : bgResp;
    }
    const auth = await fbGetAuth();
    if (!auth) return false;
    const sid = encodeURIComponent(res.seller.toLowerCase().replace(/[^a-z0-9._-]/g, '_'));
    const reasonsArr = (res.reasons || []).slice(0, 10).map((s) => ({ stringValue: String(s) }));
    const dupArr = dupAuthorStrs.map((s) => ({ stringValue: String(s) }));
    const body = {
      fields: {
        seller: { stringValue: String(res.seller) },
        status: { stringValue: String(res.status || 'flagged') },
        reasons: { arrayValue: { values: reasonsArr } },
        dupAuthors: { arrayValue: { values: dupArr } },
        checkedAt: { stringValue: res.checkedAt || new Date().toISOString() },
      },
    };
    try {
      const hdrs = { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.idToken}` };
      const r1 = await fetch(`${FB_BASE}/sellers/${sid}`, { method: 'PATCH', headers: hdrs, body: JSON.stringify(body) });
      await fetch(`${FB_BASE}/sellers/${sid}/reports/${encodeURIComponent(auth.localId)}`, {
        method: 'PATCH',
        headers: hdrs,
        body: JSON.stringify({ fields: { status: body.fields.status, reasons: body.fields.reasons } }),
      }).catch(() => {});
      try { localStorage.removeItem(FB_CACHE_KEY); } catch (_) {}
      return r1.ok;
    } catch (e) {
      console.error('[eBay Shill Detector] Direct upload error:', e);
      return false;
    }
  }

  function collectRingAuthorsFromFlags(flagsMap) {
    const map = new Map();
    for (const a of loadRingAuthors()) {
      if (a && a.id && a.score != null) map.set(`${a.id}|${a.score}`, a);
    }
    for (const entry of Object.values(flagsMap || {})) {
      const seller = entry.seller || '';
      for (const item of entry.dupAuthors || []) {
        if (typeof item === 'string' && item.includes('|')) {
          const [id, sc] = item.split('|');
          const score = parseInt(sc, 10);
          if (id && !isNaN(score)) map.set(`${id}|${score}`, { id, score, seller });
        } else if (item && item.id && item.score != null) {
          map.set(`${item.id}|${item.score}`, { id: item.id, score: item.score, seller: item.seller || seller });
        }
      }
    }
    return Array.from(map.values());
  }

  async function fetchCommunityFlags(force) {
    const bgResp = await sendBgMessage({ type: 'ESD_FB_FETCH', force: !!force });
    if (bgResp && bgResp.ok && bgResp.flags) return bgResp.flags;
    if (!force) {
      try {
        const c = JSON.parse(localStorage.getItem(FB_CACHE_KEY) || 'null');
        if (c && c.ts && Date.now() - c.ts < 600000 && c.flags) return c.flags;
      } catch (_) {}
    }
    try {
      const r = await fetch(`${FB_BASE}/sellers?pageSize=200`);
      if (!r.ok) return {};
      const data = await r.json();
      const flags = {};
      for (const doc of data.documents || []) {
        const f = doc.fields || {};
        const seller = f.seller?.stringValue || '';
        if (!seller) continue;
        flags[seller.toLowerCase()] = {
          seller,
          status: f.status?.stringValue || 'flagged',
          reasons: (f.reasons?.arrayValue?.values || []).map((v) => v.stringValue).filter(Boolean),
          checkedAt: f.checkedAt?.stringValue || '',
          source: 'community',
        };
      }
      try { localStorage.setItem(FB_CACHE_KEY, JSON.stringify({ ts: Date.now(), flags })); } catch (_) {}
      return flags;
    } catch (_) {
      return {};
    }
  }

  const LOCAL_FLAGS_KEY = 'esd_seller_flags_v1';
  function loadLocalFlags() {
    try { return JSON.parse(localStorage.getItem(LOCAL_FLAGS_KEY) || '{}'); } catch (_) { return {}; }
  }
  function saveLocalFlag(seller, res) {
    if (!seller) return;
    try {
      const flags = loadLocalFlags();
      flags[seller.toLowerCase()] = {
        seller,
        status: res.status,
        reasons: res.reasons || [],
        checkedAt: res.checkedAt || new Date().toISOString(),
      };
      localStorage.setItem(LOCAL_FLAGS_KEY, JSON.stringify(flags));
    } catch (_) {}
  }

  function scanSearchResults(doc, extraFlags) {
    doc = doc || document;
    const flags = Object.assign({}, loadLocalFlags(), extraFlags || {});
    const cards = Array.from(doc.querySelectorAll('li.s-item, li.s-card, [data-viewport]'));
    let flaggedCount = 0;
    let zeroCount = 0;
    let classifiedCount = 0;

    for (const card of cards) {
      if (card.dataset.esdBmChecked) continue;
      card.dataset.esdBmChecked = '1';
      const txt = (card.innerText || '').toLowerCase();
      let reason = '';

      if (txt.includes('classified ad')) {
        reason = '⚠️ Classified Ad (no Buyer Protection)';
        classifiedCount++;
      } else {
        const sm = txt.match(/([a-z0-9._-]{3,35})\s*\((\d+)\)/i);
        if (sm) {
          const sName = sm[1].toLowerCase();
          const sScore = parseInt(sm[2], 10);
          if (flags[sName] && flags[sName].status === 'flagged') {
            const tag = flags[sName].source === 'community' ? '☁️ Community Flagged' : '🚩 Known Bad Seller';
            reason = `${tag} (${sName}): ${(flags[sName].reasons || [])[0] || 'Flagged'}`;
            flaggedCount++;
          } else if (sScore === 0) {
            reason = '⚠️ Zero-Feedback Seller (0)';
            zeroCount++;
          }
        }
      }

      if (!reason) continue;
      card.style.opacity = '0.45';
      card.style.border = '2px solid #ef4444';
      card.style.borderRadius = '8px';
      const badge = doc.createElement('div');
      badge.textContent = reason;
      badge.style.cssText = 'background:#991b1b;color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:6px;margin:4px;display:inline-block;';
      card.prepend(badge);
    }

    const totalHits = flaggedCount + zeroCount + classifiedCount;
    const reasons = [];
    if (flaggedCount) reasons.push(`${flaggedCount} listing(s) from flagged bad sellers (local + community DB)`);
    if (zeroCount) reasons.push(`${zeroCount} listing(s) from zero-feedback (0) sellers`);
    if (classifiedCount) reasons.push(`${classifiedCount} classified ad listing(s)`);
    if (!reasons.length) reasons.push(`Scanned ${cards.length} search cards — no known bad or 0-feedback sellers found`);

    return {
      pageType: 'search',
      status: totalHits > 0 ? 'flagged' : 'clean',
      reasons,
      checkedAt: new Date().toISOString(),
    };
  }

  async function runAuto(opts) {
    const p = location.pathname.toLowerCase();
    let res;
    if (p.includes('/sch/')) {
      const commFlags = await fetchCommunityFlags();
      res = scanSearchResults(document, commFlags);
    } else if (p.includes('/bfl/viewbids/')) {
      res = analyzeBidHistory(document);
    } else if (isFeedbackPage()) {
      res = analyzeFeedbackProfile(document);
      if (res && res.seller) saveLocalFlag(res.seller, res);
    } else if (p.includes('/itm/')) {
      const links = getItemQuickLinks(document);
      const commFlags = await fetchCommunityFlags();
      const allFlags = Object.assign({}, commFlags, loadLocalFlags());
      const cached = links.seller ? allFlags[links.seller.toLowerCase()] : null;
      res = cached && (cached.status === 'flagged' || cached.status === 'suspicious')
        ? Object.assign({}, cached, { links })
        : {
            pageType: 'item',
            seller: links.seller,
            status: 'info',
            reasons: ['Open Bid History or Seller Feedback to run full shill & copy-paste analysis.'],
            links,
            checkedAt: new Date().toISOString(),
          };
    } else {
      res = {
        pageType: 'other',
        status: 'info',
        reasons: ['Open an eBay search (/sch/), listing (/itm/), Bid History (/bfl/viewbids/), or Seller Feedback page.'],
      };
    }
    renderOverlay(res, opts);
    return res;
  }

  global.EbayShillDetector = {
    analyzeBidHistory,
    extractFeedbackRows,
    scoreReviews,
    analyzeFeedbackProfile,
    getItemQuickLinks,
    lookupSellerFlag,
    scanSearchResults,
    loadLocalFlags,
    saveLocalFlag,
    loadRingAuthors,
    saveRingAuthors,
    collectRingAuthorsFromFlags,
    fetchCommunityFlags,
    uploadSellerFlag,
    renderOverlay,
    runAuto,
  };
})(typeof window !== 'undefined' ? window : globalThis);
