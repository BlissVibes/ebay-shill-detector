(function () {
  'use strict';
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const isPromiseApi = typeof browser !== 'undefined';
  const ver = (api.runtime && api.runtime.getManifest) ? api.runtime.getManifest().version : '';
  const verEl = document.getElementById('verBadge');
  if (verEl && ver) verEl.textContent = `v${ver}`;
  const defaults = { filterMode: 'dim', flagZeroFeedback: true, flagClassifieds: true, autoOverlay: true };

  function storageGet(keys) {
    if (isPromiseApi) return api.storage.local.get(keys);
    return new Promise((resolve) => api.storage.local.get(keys, resolve));
  }
  function storageSet(obj) {
    if (isPromiseApi) return api.storage.local.set(obj);
    return new Promise((resolve) => api.storage.local.set(obj, resolve));
  }
  function queryActiveTab() {
    if (isPromiseApi) return api.tabs.query({ active: true, currentWindow: true });
    return new Promise((resolve) => api.tabs.query({ active: true, currentWindow: true }, resolve));
  }

  async function render() {
    const res = await storageGet(['settings', 'sellerFlags']);
    const s = Object.assign({}, defaults, (res && res.settings) || {});
    document.getElementById('filterMode').value = s.filterMode;
    document.getElementById('flagZeroFeedback').checked = !!s.flagZeroFeedback;
    document.getElementById('flagClassifieds').checked = !!s.flagClassifieds;
    document.getElementById('autoOverlay').checked = !!s.autoOverlay;

    const flags = Object.values((res && res.sellerFlags) || {});
    const list = document.getElementById('flagList');
    if (!flags.length) {
      list.innerHTML = '<div class="muted">No sellers scanned yet.</div>';
      return;
    }
    flags.sort((a, b) => (b.checkedAt || '').localeCompare(a.checkedAt || ''));
    list.innerHTML = flags.slice(0, 20).map((f) => `
      <div class="item ${f.status}">
        <div><strong>${f.seller}</strong> · ${f.status.toUpperCase()}</div>
        <div class="muted">${(f.reasons || [])[0] || ''}</div>
      </div>
    `).join('');
  }

  function saveSettings() {
    const settings = {
      filterMode: document.getElementById('filterMode').value,
      flagZeroFeedback: document.getElementById('flagZeroFeedback').checked,
      flagClassifieds: document.getElementById('flagClassifieds').checked,
      autoOverlay: document.getElementById('autoOverlay').checked,
    };
    storageSet({ settings });
  }

  ['filterMode', 'flagZeroFeedback', 'flagClassifieds', 'autoOverlay'].forEach((id) => {
    document.getElementById(id).addEventListener('change', saveSettings);
  });

  document.getElementById('scanNowBtn').addEventListener('click', async () => {
    const btn = document.getElementById('scanNowBtn');
    btn.textContent = 'Scanning...';
    try {
      const tabs = await queryActiveTab();
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) throw new Error('No active tab');
      if (isPromiseApi) {
        await api.tabs.sendMessage(tab.id, { type: 'ESD_RUN_MANUAL_SCAN' });
      } else {
        await new Promise((res, rej) => api.tabs.sendMessage(tab.id, { type: 'ESD_RUN_MANUAL_SCAN' }, (r) => api.runtime.lastError ? rej(new Error(api.runtime.lastError.message)) : res(r)));
      }
      btn.textContent = '✓ Scanned!';
      setTimeout(() => (btn.textContent = '🔍 Scan Current eBay Page (0 API Calls)'), 1500);
      render();
    } catch (e) {
      btn.textContent = '⚠️ Open an eBay page first';
      setTimeout(() => (btn.textContent = '🔍 Scan Current eBay Page (0 API Calls)'), 2000);
    }
  });

  const DEFAULT_CALC_BASE = 'https://pokemon-bulk-simulator.vercel.app/candidates';
  function sendMsgToTab(tabId, msg) {
    if (isPromiseApi) return api.tabs.sendMessage(tabId, msg);
    return new Promise((resolve, reject) => {
      api.tabs.sendMessage(tabId, msg, (r) => {
        if (api.runtime.lastError) reject(new Error(api.runtime.lastError.message));
        else resolve(r);
      });
    });
  }

  document.getElementById('sendCartCalcBtn').addEventListener('click', async () => {
    const btn = document.getElementById('sendCartCalcBtn');
    const orig = '🧮 Send eBay Cart / Item → Crossgrade Calc';
    btn.textContent = 'Reading eBay tab...';
    try {
      const store = await storageGet(['calcBaseUrl']);
      const calcBase = (store && store.calcBaseUrl) || DEFAULT_CALC_BASE;
      const tabs = await queryActiveTab();
      const tab = tabs && tabs[0];
      const tabUrl = (tab && tab.url) || '';

      if (/^https?:\/\/[^/]*\.ebay\./i.test(tabUrl)) {
        const itmMatch = tabUrl.match(/\/itm\/(?:[^/?#]+\/)?(\d{9,15})/i);
        if (itmMatch) {
          const url = `${calcBase}?import_cart=${encodeURIComponent(`${itmMatch[1]}:1`)}`;
          api.tabs.create({ url });
          btn.textContent = '✓ Sent listing to Calc!';
          setTimeout(() => (btn.textContent = orig), 1600);
          return;
        }
        try {
          const res = await sendMsgToTab(tab.id, { type: 'ESD_SEND_CART_TO_CALC' });
          if (res && res.ok && Array.isArray(res.items) && res.items.length) {
            const payload = res.items.map((x) => `${x.id}:${x.qty || 1}`).join(',');
            const url = `${res.calcBaseUrl || calcBase}?import_cart=${encodeURIComponent(payload)}`;
            api.tabs.create({ url });
            btn.textContent = `✓ Sent ${res.items.length} item(s)!`;
            setTimeout(() => (btn.textContent = orig), 1800);
            return;
          }
        } catch (_) {}
      }

      api.tabs.create({ url: 'https://cart.ebay.com' });
      btn.textContent = '🛒 Opening eBay Cart...';
      setTimeout(() => (btn.textContent = orig), 1800);
    } catch (e) {
      btn.textContent = '⚠️ Error reading tab';
      setTimeout(() => (btn.textContent = orig), 2000);
    }
  });

  document.getElementById('exportBtn').addEventListener('click', async () => {
    const res = await storageGet(['sellerFlags']);
    navigator.clipboard?.writeText(JSON.stringify((res && res.sellerFlags) || {}, null, 2));
    document.getElementById('exportBtn').textContent = '✓ Copied';
    setTimeout(() => (document.getElementById('exportBtn').textContent = '📋 Export JSON'), 1200);
  });

  document.getElementById('clearBtn').addEventListener('click', async () => {
    await storageSet({ sellerFlags: {} });
    render();
  });

  // Hidden Admin Mode unlock (click title 5 times)
  let clicks = 0;
  const adminRow = document.getElementById('adminRow');
  storageGet(['adminUnlocked']).then((res) => {
    if (res && res.adminUnlocked) adminRow.style.display = 'flex';
  });
  document.getElementById('titleHeading').addEventListener('click', () => {
    clicks++;
    if (clicks >= 5) {
      clicks = 0;
      const show = adminRow.style.display === 'none';
      adminRow.style.display = show ? 'flex' : 'none';
      storageSet({ adminUnlocked: show });
    }
  });
  document.getElementById('adminSweepBtn').addEventListener('click', () => {
    api.tabs.create({ url: api.runtime.getURL('sweep.html') });
  });

  render();
})();
