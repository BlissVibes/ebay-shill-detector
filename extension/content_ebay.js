/* Content script for eBay pages (/sch/, /itm/, /bfl/viewbids/, /fdbk/feedback_profile/) */
(function () {
  'use strict';

  const api = typeof browser !== 'undefined' ? browser : chrome;
  const D = window.EbayShillDetector;
  if (!D) return;

  const DEFAULT_SETTINGS = {
    filterMode: 'dim', // 'badge' | 'dim' | 'hide'
    flagZeroFeedback: true,
    flagClassifieds: true,
    autoOverlay: true,
  };

  function getStore() {
    return new Promise((resolve) => {
      api.storage.local.get(['sellerFlags', 'settings'], (res) => {
        resolve({
          sellerFlags: (res && res.sellerFlags) || {},
          settings: Object.assign({}, DEFAULT_SETTINGS, (res && res.settings) || {}),
        });
      });
    });
  }

  function saveSellerFlag(seller, result) {
    if (!seller) return;
    const key = seller.toLowerCase();
    api.storage.local.get(['sellerFlags'], (res) => {
      const flags = (res && res.sellerFlags) || {};
      flags[key] = {
        seller,
        status: result.status,
        reasons: result.reasons || [],
        samples: result.samples || [],
        checkedAt: result.checkedAt || new Date().toISOString(),
      };
      api.storage.local.set({ sellerFlags: flags });
    });
  }

  function applySearchFilter(sellerFlags, settings) {
    const cards = document.querySelectorAll('li.s-item, li.s-card, [data-viewport]');
    for (const card of cards) {
      if (card.dataset.esdChecked) continue;
      card.dataset.esdChecked = '1';
      const txt = (card.innerText || '').toLowerCase();

      let hitReason = '';
      if (settings.flagClassifieds && txt.includes('classified ad')) {
        hitReason = 'Classified Ad (no eBay Buyer Protection)';
      }

      // Check seller text like "sellername (0) 0%"
      const sm = txt.match(/([a-z0-9._-]{3,35})\s*\((\d+)\)/i);
      if (sm) {
        const sName = sm[1].toLowerCase();
        const sScore = parseInt(sm[2], 10);
        if (sellerFlags[sName] && sellerFlags[sName].status === 'flagged') {
          hitReason = `🚩 Flagged Seller (${sName}): ${(sellerFlags[sName].reasons || [])[0] || 'Fake/Shill risk'}`;
        } else if (settings.flagZeroFeedback && sScore === 0) {
          hitReason = '⚠️ Zero-Feedback Seller (0)';
        }
      }

      if (!hitReason) continue;

      if (settings.filterMode === 'hide') {
        card.style.display = 'none';
      } else {
        if (settings.filterMode === 'dim') {
          card.style.opacity = '0.45';
          card.style.border = '1px solid #ef4444';
          card.style.borderRadius = '8px';
        }
        const badge = document.createElement('div');
        badge.textContent = hitReason;
        badge.style.cssText = 'background:#991b1b;color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:6px;margin:4px 0;display:inline-block;';
        card.prepend(badge);
      }
    }
  }

  async function deepScanFeedbackPages(maxPages) {
    const allReviews = [];
    let totalAuto = 0;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    for (let page = 1; page <= maxPages; page++) {
      const { reviews, autoSkipped } = D.extractFeedbackRows(document);
      allReviews.push(...reviews);
      totalAuto += autoSkipped;

      if (page < maxPages) {
        const nextBtn = document.querySelector('a.pagination__next, button.pagination__next, a[aria-label*="Next"]');
        if (!nextBtn || nextBtn.getAttribute('aria-disabled') === 'true') break;
        nextBtn.click();
        await sleep(1800 + Math.floor(Math.random() * 900));
      }
    }

    const seller = (location.pathname.match(/\/fdbk\/feedback_profile\/([^/?#]+)/i) || [])[1] || '';
    const res = D.scoreReviews(allReviews, totalAuto, decodeURIComponent(seller));
    res.reasons.unshift(`Deep-scanned ${allReviews.length} human reviews across up to ${maxPages} pages`);
    saveSellerFlag(res.seller, res);
    D.renderOverlay(res);
  }

  async function init() {
    const { sellerFlags, settings } = await getStore();
    const commFlags = await D.fetchCommunityFlags();
    const mergedFlags = Object.assign({}, commFlags, sellerFlags);
    const p = location.pathname.toLowerCase();

    if (p.includes('/sch/')) {
      applySearchFilter(mergedFlags, settings);
      const obs = new MutationObserver(() => applySearchFilter(mergedFlags, settings));
      obs.observe(document.body, { childList: true, subtree: true });
      return;
    }

    if (!settings.autoOverlay) return;

    if (p.includes('/bfl/viewbids/')) {
      await D.runAuto();
    } else if (p.includes('/fdbk/feedback_profile/') || ((p.includes('/str/') || p.includes('/usr/')) && location.search.toLowerCase().includes('feedback'))) {
      const res = await D.runAuto({ deepScanFn: () => deepScanFeedbackPages(3) });
      if (res && res.seller) saveSellerFlag(res.seller, res);
    } else if (p.includes('/itm/')) {
      const links = D.getItemQuickLinks(document);
      const cached = links.seller ? mergedFlags[links.seller.toLowerCase()] : null;
      if (cached && (cached.status === 'flagged' || cached.status === 'suspicious')) {
        D.renderOverlay(Object.assign({}, cached, { links }));
      } else {
        await D.runAuto();
      }
    }
  }

  init();
})();
