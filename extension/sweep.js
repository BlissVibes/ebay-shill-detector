(function () {
  'use strict';
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const D = window.EbayShillDetector;

  let running = false;
  let workerTabId = null;

  const logEl = document.getElementById('log');
  const barEl = document.getElementById('bar');
  const statusEl = document.getElementById('statusText');
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');

  function addLog(msg, cls) {
    const div = document.createElement('div');
    if (cls) div.className = cls;
    div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    logEl.prepend(div);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function waitForTabComplete(tabId, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) { done = true; api.tabs.onUpdated.removeListener(onUpd); resolve(); }
      }, timeoutMs || 15000);
      function onUpd(id, info) {
        if (id === tabId && info.status === 'complete' && !done) {
          done = true;
          clearTimeout(timer);
          api.tabs.onUpdated.removeListener(onUpd);
          resolve();
        }
      }
      api.tabs.onUpdated.addListener(onUpd);
    });
  }

  function createTab(url) {
    return new Promise((resolve) => api.tabs.create({ url, active: false }, resolve));
  }
  function updateTab(tabId, url) {
    return new Promise((resolve) => api.tabs.update(tabId, { url }, resolve));
  }
  function sendTabMsg(tabId, msg) {
    return new Promise((resolve) => {
      try {
        api.tabs.sendMessage(tabId, msg, (resp) => {
          if (api.runtime.lastError) resolve(null);
          else resolve(resp);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function checkDailyLimit() {
    return new Promise((resolve) => {
      api.storage.local.get(['sweepRuns'], (res) => {
        const cutoff = Date.now() - 24 * 3600 * 1000;
        const recent = ((res && res.sweepRuns) || []).filter((ts) => ts > cutoff);
        resolve(recent);
      });
    });
  }

  async function recordSweepRun(recent) {
    recent.push(Date.now());
    api.storage.local.set({ sweepRuns: recent });
  }

  async function runSweep() {
    const recent = await checkDailyLimit();
    if (recent.length >= 2) {
      const nextTs = Math.min(...recent) + 24 * 3600 * 1000;
      const hrs = Math.max(1, Math.ceil((nextTs - Date.now()) / 3600000));
      statusEl.textContent = `Daily limit reached (2/2 sweeps in 24h). Try again in ~${hrs}h.`;
      addLog(`BLOCKED: Already ran 2 full sweeps in the last 24 hours. Next slot in ~${hrs}h.`, 'hit');
      return;
    }
    await recordSweepRun(recent);

    running = true;
    startBtn.disabled = true;
    stopBtn.disabled = false;
    logEl.innerHTML = '';

    const wlUrl = api.runtime.getURL('chinese_exclusives.json');
    const watchlist = await fetch(wlUrl).then((r) => r.json());
    const uploaded = new Set();
    let totalSellers = 0;
    let totalFlagged = 0;

    addLog(`Loaded ${watchlist.length} Simplified Chinese exclusives. Starting single-tab sweep...`, 'ok');

    for (let i = 0; i < watchlist.length; i++) {
      if (!running) break;
      const item = watchlist[i];
      const pct = Math.round(((i + 1) / watchlist.length) * 100);
      barEl.style.width = `${pct}%`;
      statusEl.textContent = `${i + 1}/${watchlist.length} · ${item.name} · ${totalFlagged} flagged`;

      const searchUrl = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(item.query)}&_sop=10`;
      if (!workerTabId) {
        const tab = await createTab(searchUrl);
        workerTabId = tab.id;
      } else {
        await updateTab(workerTabId, searchUrl);
      }
      await waitForTabComplete(workerTabId, 15000);
      await sleep(2200);

      const resp = await sendTabMsg(workerTabId, { type: 'ESD_SCAN_SEARCH' });
      if (!resp || !resp.ok) {
        addLog(`[${i + 1}/${watchlist.length}] ${item.name}: could not read page (still loading or blocked)`);
      } else {
        totalSellers += resp.sellers.length;
        let hits = 0;
        for (const s of resp.sellers) {
          const reasons = [];
          if (s.score === 0) reasons.push(`Zero-feedback (0) seller listing ${item.name}`);
          else if (s.score < 15 && s.pct !== null && s.pct < 97.0) reasons.push(`Low-rep seller (${s.score}, ${s.pct}%) listing ${item.name}`);
          if (s.isClassified) reasons.push(`Classified ad listing ${item.name}`);

          const key = s.seller.toLowerCase();
          if (reasons.length && !uploaded.has(key)) {
            uploaded.add(key);
            hits++;
            totalFlagged++;
            const payload = {
              seller: s.seller,
              status: s.score === 0 ? 'flagged' : 'suspicious',
              reasons,
              checkedAt: new Date().toISOString(),
            };
            const ok = await D.uploadSellerFlag(payload);
            addLog(`🚩 ${s.seller} (${s.score}) — ${reasons[0]} [${ok ? 'Uploaded to Firebase' : 'Upload err'}]`, 'hit');
          }
        }
        addLog(`[${i + 1}/${watchlist.length}] ${item.name}: ${resp.cards} cards, ${resp.sellers.length} sellers, ${hits} flagged`, hits ? 'hit' : 'ok');
      }

      if (i < watchlist.length - 1 && running) {
        await sleep(4500 + Math.floor(Math.random() * 2500));
      }
    }

    if (workerTabId) {
      try { api.tabs.remove(workerTabId); } catch (_) {}
      workerTabId = null;
    }
    statusEl.textContent = running ? `Done! ${totalFlagged} flagged across ${watchlist.length} products.` : 'Stopped.';
    addLog(`SWEEP FINISHED — ${totalSellers} sellers checked, ${totalFlagged} flagged & uploaded to Firebase.`, 'ok');
    running = false;
    startBtn.disabled = false;
    stopBtn.disabled = true;
  }

  startBtn.addEventListener('click', runSweep);
  stopBtn.addEventListener('click', () => { running = false; statusEl.textContent = 'Stopping...'; });
})();
