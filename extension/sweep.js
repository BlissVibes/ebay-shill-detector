(function () {
  'use strict';
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const isPromiseApi = typeof browser !== 'undefined';
  const D = window.EbayShillDetector;

  let running = false;
  let workerTabId = null;
  let logLines = [];

  const logEl = document.getElementById('log');
  const barEl = document.getElementById('bar');
  const statusEl = document.getElementById('statusText');
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const copyLogBtn = document.getElementById('copyLogBtn');
  const dlLogBtn = document.getElementById('dlLogBtn');
  const sweepVerEl = document.getElementById('sweepVer');
  if (sweepVerEl && api.runtime && api.runtime.getManifest) {
    sweepVerEl.textContent = `v${api.runtime.getManifest().version}`;
  }

  function storageGet(keys) {
    if (isPromiseApi) return api.storage.local.get(keys);
    return new Promise((resolve) => api.storage.local.get(keys, resolve));
  }
  function storageSet(obj) {
    if (isPromiseApi) return api.storage.local.set(obj);
    return new Promise((resolve) => api.storage.local.set(obj, resolve));
  }

  function addLog(msg, cls) {
    const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
    logLines.push(line);
    if (logLines.length > 500) logLines = logLines.slice(-500);
    const div = document.createElement('div');
    if (cls) div.className = cls;
    div.textContent = line;
    logEl.prepend(div);
    storageSet({ lastSweepLog: logLines }).catch(() => {});
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((_, rej) => setTimeout(() => rej(new Error(`Timeout after ${ms}ms (${label})`)), ms)),
    ]);
  }

  function waitForTabComplete(tabId, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) { done = true; api.tabs.onUpdated.removeListener(onUpd); resolve('timeout'); }
      }, timeoutMs || 15000);
      function onUpd(id, info) {
        if (id === tabId && info.status === 'complete' && !done) {
          done = true;
          clearTimeout(timer);
          api.tabs.onUpdated.removeListener(onUpd);
          resolve('complete');
        }
      }
      api.tabs.onUpdated.addListener(onUpd);
    });
  }

  async function createTab(url) {
    const p = isPromiseApi
      ? api.tabs.create({ url, active: false })
      : new Promise((resolve, reject) => api.tabs.create({ url, active: false }, (t) => api.runtime.lastError ? reject(new Error(api.runtime.lastError.message)) : resolve(t)));
    return withTimeout(p, 10000, 'tabs.create');
  }

  async function updateTab(tabId, url) {
    const p = isPromiseApi
      ? api.tabs.update(tabId, { url })
      : new Promise((resolve, reject) => api.tabs.update(tabId, { url }, (t) => api.runtime.lastError ? reject(new Error(api.runtime.lastError.message)) : resolve(t)));
    return withTimeout(p, 10000, 'tabs.update');
  }

  async function sendTabMsg(tabId, msg, timeoutMs) {
    const p = isPromiseApi
      ? api.tabs.sendMessage(tabId, msg)
      : new Promise((resolve, reject) => api.tabs.sendMessage(tabId, msg, (resp) => api.runtime.lastError ? reject(new Error(api.runtime.lastError.message)) : resolve(resp)));
    return withTimeout(p, timeoutMs || 10000, msg.type || 'tabs.sendMessage');
  }

  async function checkDailyLimit() {
    const res = await storageGet(['sweepRuns']);
    const cutoff = Date.now() - 24 * 3600 * 1000;
    return ((res && res.sweepRuns) || []).filter((ts) => ts > cutoff);
  }

  async function runSweep() {
    try {
      const recent = await checkDailyLimit();
      if (recent.length >= 2) {
        const nextTs = Math.min(...recent) + 24 * 3600 * 1000;
        const hrs = Math.max(1, Math.ceil((nextTs - Date.now()) / 3600000));
        statusEl.textContent = `Daily limit reached (2/2 sweeps in 24h). Try again in ~${hrs}h.`;
        addLog(`BLOCKED: Already ran 2 full sweeps in the last 24h. Next slot in ~${hrs}h.`, 'err');
        return;
      }

      running = true;
      startBtn.disabled = true;
      stopBtn.disabled = false;
      logEl.innerHTML = '';
      logLines = [];

      const wlUrl = api.runtime.getURL('chinese_exclusives.json');
      const watchlist = await fetch(wlUrl).then((r) => r.json());
      recent.push(Date.now());
      await storageSet({ sweepRuns: recent });

      const dbFlags = await D.fetchCommunityFlags(true).catch(() => ({}));
      const isFreshDb = (entry) => {
        if (!entry || !entry.checkedAt) return false;
        const ts = Date.parse(entry.checkedAt);
        return !isNaN(ts) && (Date.now() - ts) < 7 * 24 * 3600 * 1000;
      };

      const auditedSellers = new Set();
      const auditedAuctions = new Set();
      const uploaded = new Set();
      let totalSellers = 0;
      let totalSkippedDb = 0;
      let totalAuctions = 0;
      let totalFlagged = 0;
      let totalClean = 0;
      let totalErrors = 0;

      const ver = (api.runtime && api.runtime.getManifest) ? api.runtime.getManifest().version : '?';
      addLog(`Extension v${ver} · Loaded ${watchlist.length} Chinese exclusives (${Object.keys(dbFlags).length} sellers already in Firebase DB). Auditing only new/unverified sellers (7×200 feedback + cross-auction bids)...`, 'ok');

      for (let i = 0; i < watchlist.length; i++) {
        if (!running) break;
        const item = watchlist[i];
        const pct = Math.round(((i + 1) / watchlist.length) * 100);
        barEl.style.width = `${pct}%`;
        statusEl.textContent = `${i + 1}/${watchlist.length} · ${item.name} · ${totalFlagged} bad / ${totalClean} clean / ${totalSkippedDb} cached`;
        addLog(`[${i + 1}/${watchlist.length}] Searching: ${item.name} (${item.category})`, 'info');

        try {
          const searchUrl = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(item.query)}&_sop=10`;
          if (!workerTabId) {
            const tab = await createTab(searchUrl);
            workerTabId = tab.id;
          } else {
            try {
              await updateTab(workerTabId, searchUrl);
            } catch (tabErr) {
              addLog(`Worker tab lost (${tabErr.message}); opening a new tab...`, 'err');
              const tab = await createTab(searchUrl);
              workerTabId = tab.id;
            }
          }

          const loadState = await waitForTabComplete(workerTabId, 15000);
          if (loadState === 'timeout') {
            addLog(`[${i + 1}/${watchlist.length}] Tab load timed out after 15s; attempting scan anyway...`, 'err');
          }
          await sleep(2000);

          let resp = null;
          try {
            resp = await sendTabMsg(workerTabId, { type: 'ESD_SCAN_SEARCH' }, 10000);
          } catch (msgErr) {
            totalErrors++;
            addLog(`[${i + 1}/${watchlist.length}] ERROR scanning ${item.name}: ${msgErr.message}`, 'err');
          }

          if (resp && resp.ok) {
            let hits = 0;
            // 1. Audit each NEW/UNVERIFIED seller (7x200 feedback + cross-auction shill overlap)
            for (const s of resp.sellers || []) {
              if (!running) break;
              const key = s.seller.toLowerCase();
              if (auditedSellers.has(key)) continue;
              auditedSellers.add(key);

              if (isFreshDb(dbFlags[key])) {
                totalSkippedDb++;
                continue;
              }
              totalSellers++;

              const reasons = [];
              let status = 'clean';
              if (s.score === 0) {
                status = 'flagged';
                reasons.push(`Zero-feedback (0) seller listing ${item.name}`);
              } else if (s.score < 15 && s.pct !== null && s.pct < 97.0) {
                status = 'suspicious';
                reasons.push(`Low-rep seller (${s.score}, ${s.pct}%) listing ${item.name}`);
              }
              if (s.isClassified) {
                status = 'flagged';
                reasons.push(`Classified ad listing ${item.name}`);
              }

              // Deep-audit seller feedback profile (7x200) + cross-auction shill overlap
              let dupAuthors = [];
              if (s.score > 0) {
                try {
                  const audit = await sendTabMsg(workerTabId, { type: 'ESD_DEEP_AUDIT_SELLER', seller: s.seller, maxPages: 7 }, 60000);
                  if (audit && audit.ok && audit.result) {
                    const ar = audit.result;
                    if (ar.status === 'flagged') status = 'flagged';
                    else if (ar.status === 'suspicious' && status === 'clean') status = 'suspicious';
                    reasons.push(...(ar.reasons || []));
                    dupAuthors = ar.dupAuthors || [];
                    addLog(`  ↳ ${s.seller} (${s.score}): ${ar.totalReviews} rev/${ar.pagesFetched}pg · ${ar.distinctDups || 0} dups · ${dupAuthors.length} ring-IDs · ${ar.auctionsChecked || 0} auc [${status.toUpperCase()}]`, status === 'flagged' ? 'hit' : 'info');
                  }
                } catch (audErr) {
                  totalErrors++;
                  addLog(`  ↳ ERROR auditing seller ${s.seller}: ${audErr.message}`, 'err');
                }
                await sleep(1200);
              }

              // Upload BOTH clean and flagged/suspicious verdicts so seller is recorded in DB
              if (!uploaded.has(key)) {
                uploaded.add(key);
                if (status === 'flagged' || status === 'suspicious') { hits++; totalFlagged++; }
                else totalClean++;
                try {
                  const ok = await withTimeout(
                    D.uploadSellerFlag({
                      seller: s.seller,
                      status,
                      reasons: reasons.length ? reasons : [`Verified clean (${s.score} feedback)`],
                      dupAuthors,
                      checkedAt: new Date().toISOString(),
                    }),
                    12000,
                    'uploadSellerFlag'
                  );
                  const okBool = ok === true || (ok && ok.ok);
                  if (status !== 'clean' || !okBool) {
                    addLog(`${status === 'clean' ? '✅' : '🚩'} ${s.seller} [${status.toUpperCase()}] [${okBool ? 'Saved to Firebase' : 'Save failed: ' + (ok && ok.error || '')}]`, okBool ? (status === 'clean' ? 'ok' : 'hit') : 'err');
                  }
                } catch (upErr) {
                  totalErrors++;
                  addLog(`ERROR saving ${s.seller}: ${upErr.message}`, 'err');
                }
              }
            }

            addLog(`[${i + 1}/${watchlist.length}] OK ${item.name}: ${resp.cards} cards, ${(resp.sellers || []).length} sellers, ${hits} flagged (${totalSkippedDb} skipped in DB)`, hits ? 'hit' : 'ok');
          }
        } catch (itemErr) {
          totalErrors++;
          addLog(`[${i + 1}/${watchlist.length}] ITEM ERROR (${item.name}): ${itemErr.message}`, 'err');
        }

        if (i < watchlist.length - 1 && running) {
          await sleep(3000 + Math.floor(Math.random() * 1500));
        }
      }

      if (workerTabId) {
        try { await api.tabs.remove(workerTabId); } catch (_) {}
        workerTabId = null;
      }
      statusEl.textContent = running
        ? `Done! ${totalSellers} new sellers audited (${totalFlagged} bad, ${totalClean} clean), ${totalSkippedDb} skipped in DB, ${totalErrors} errs.`
        : 'Stopped.';
      addLog(`SWEEP FINISHED — ${totalSellers} new sellers audited (${totalFlagged} flagged/suspicious, ${totalClean} clean), ${totalSkippedDb} skipped (already in DB), ${totalErrors} errors.`, 'ok');
    } catch (fatalErr) {
      addLog(`FATAL SWEEP ERROR: ${fatalErr.message || fatalErr}`, 'err');
      statusEl.textContent = `Error: ${fatalErr.message || fatalErr}`;
    } finally {
      running = false;
      startBtn.disabled = false;
      stopBtn.disabled = true;
    }
  }

  copyLogBtn.addEventListener('click', () => {
    navigator.clipboard?.writeText(logLines.join('\n'));
    copyLogBtn.textContent = '✓ Copied';
    setTimeout(() => (copyLogBtn.textContent = '📋 Copy Log'), 1200);
  });

  dlLogBtn.addEventListener('click', () => {
    const blob = new Blob([logLines.join('\n')], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ebay_sweep_log_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`;
    a.click();
  });

  startBtn.addEventListener('click', runSweep);
  stopBtn.addEventListener('click', () => { running = false; statusEl.textContent = 'Stopping...'; });

  // Restore previous log on open
  storageGet(['lastSweepLog']).then((res) => {
    const prev = (res && res.lastSweepLog) || [];
    if (prev.length) {
      logLines = prev;
      logEl.innerHTML = '';
      for (const line of prev) {
        const div = document.createElement('div');
        div.textContent = line;
        logEl.prepend(div);
      }
    } else {
      logEl.textContent = 'Waiting to start...';
    }
  });
})();
