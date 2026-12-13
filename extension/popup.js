(function () {
  'use strict';
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const ver = (api.runtime && api.runtime.getManifest) ? api.runtime.getManifest().version : '';
  const verEl = document.getElementById('verBadge');
  if (verEl && ver) verEl.textContent = `v${ver}`;
  const defaults = { filterMode: 'dim', flagZeroFeedback: true, flagClassifieds: true, autoOverlay: true };

  function render() {
    api.storage.local.get(['settings', 'sellerFlags'], (res) => {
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
    });
  }

  function saveSettings() {
    const settings = {
      filterMode: document.getElementById('filterMode').value,
      flagZeroFeedback: document.getElementById('flagZeroFeedback').checked,
      flagClassifieds: document.getElementById('flagClassifieds').checked,
      autoOverlay: document.getElementById('autoOverlay').checked,
    };
    api.storage.local.set({ settings });
  }

  ['filterMode', 'flagZeroFeedback', 'flagClassifieds', 'autoOverlay'].forEach((id) => {
    document.getElementById(id).addEventListener('change', saveSettings);
  });

  document.getElementById('exportBtn').addEventListener('click', () => {
    api.storage.local.get(['sellerFlags'], (res) => {
      navigator.clipboard?.writeText(JSON.stringify((res && res.sellerFlags) || {}, null, 2));
      document.getElementById('exportBtn').textContent = '✓ Copied';
      setTimeout(() => (document.getElementById('exportBtn').textContent = '📋 Export JSON'), 1200);
    });
  });

  document.getElementById('clearBtn').addEventListener('click', () => {
    api.storage.local.set({ sellerFlags: {} }, render);
  });

  // Hidden Admin Mode unlock (click title 5 times)
  let clicks = 0;
  const adminRow = document.getElementById('adminRow');
  api.storage.local.get(['adminUnlocked'], (res) => {
    if (res && res.adminUnlocked) adminRow.style.display = 'flex';
  });
  document.getElementById('titleHeading').addEventListener('click', () => {
    clicks++;
    if (clicks >= 5) {
      clicks = 0;
      const show = adminRow.style.display === 'none';
      adminRow.style.display = show ? 'flex' : 'none';
      api.storage.local.set({ adminUnlocked: show });
    }
  });
  document.getElementById('adminSweepBtn').addEventListener('click', () => {
    api.tabs.create({ url: api.runtime.getURL('sweep.html') });
  });

  render();
})();
