/* Content script for psacard.com/cert/* and direct cloudfront.net/cert/* full-res image tabs.
 * Injects a floating Centering AI widget that grades official PSA scans right on the PSA page
 * via background.js (exempt from psacard.com's Content-Security-Policy). */
(function () {
  'use strict';
  if (window.__pbPsaCenteringInjected) return;
  window.__pbPsaCenteringInjected = true;

  const api = typeof browser !== 'undefined' ? browser : chrome;
  const DEFAULT_CALC_BASE = 'https://pokebounty.vercel.app/candidates';

  function getCertNumber() {
    const m = `${location.pathname} ${location.href}`.match(/cert\/(\d{5,12})/i);
    return m ? m[1] : '';
  }

  function unwrapUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let u = raw.trim();
    if (u.startsWith('//')) u = 'https:' + u;
    if (u.startsWith('/')) u = location.origin + u;
    try {
      const pu = new URL(u);
      if (pu.pathname.includes('/_next/image') && pu.searchParams.get('url')) {
        u = pu.searchParams.get('url');
        if (u.startsWith('//')) u = 'https:' + u;
        if (u.startsWith('/')) u = location.origin + u;
      }
    } catch (_) {}
    return u.replace(/\/(small|medium|thumb)\//i, '/large/');
  }

  function imgToB64(im) {
    try {
      const nw = im.naturalWidth || 0;
      const nh = im.naturalHeight || 0;
      if (nw < 120 || nh < 150) return '';
      const scale = Math.min(1, 1600 / Math.max(nw, nh));
      const c = document.createElement('canvas');
      c.width = Math.round(nw * scale);
      c.height = Math.round(nh * scale);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.92);
    } catch (_) {
      return '';
    }
  }

  function findPsaImages() {
    const cands = [];
    const seen = new Set();
    for (const im of document.querySelectorAll('img')) {
      const rawSrc = im.currentSrc || im.src || im.getAttribute('data-src') || '';
      if (!rawSrc || /\.(svg|gif|ico)(\?|$)/i.test(rawSrc) || /logo|badge|icon|sprite|avatar|banner/i.test(rawSrc)) {
        continue;
      }
      const nw = im.naturalWidth || 0;
      const nh = im.naturalHeight || 0;
      const rect = im.getBoundingClientRect ? im.getBoundingClientRect() : { width: 0, height: 0 };
      const area = Math.max(nw * nh, rect.width * rect.height);
      const url = unwrapUrl(rawSrc);
      const isPsaCdn = /cloudfront\.net|psacard\.com|imgix\.net/i.test(url);
      if (nw < 160 && nh < 200 && !isPsaCdn) continue;
      const key = url.replace(/\?.*$/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      cands.push({ url, area, isPsaCdn, b64: imgToB64(im) });
    }
    cands.sort((a, b) => {
      if (a.isPsaCdn !== b.isPsaCdn) return a.isPsaCdn ? -1 : 1;
      return b.area - a.area;
    });
    return cands;
  }

  async function getCalcBase() {
    try {
      const res = await new Promise((resolve) => {
        api.storage.local.get(['calcTargetUrl'], (r) => resolve(r || {}));
      });
      if (res && res.calcTargetUrl && /^https?:\/\//i.test(res.calcTargetUrl)) {
        return res.calcTargetUrl.replace(/#.*$/, '').replace(/\?.*$/, '');
      }
    } catch (_) {}
    return DEFAULT_CALC_BASE;
  }

  function sendRuntimeMsg(msg) {
    return new Promise((resolve) => {
      try {
        const ret = api.runtime.sendMessage(msg, (resp) => resolve(resp));
        if (ret && typeof ret.then === 'function') {
          ret.then(resolve).catch((e) => resolve({ ok: false, error: e.message || String(e) }));
        }
      } catch (e) {
        resolve({ ok: false, error: e.message || String(e) });
      }
    });
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function mountWidget() {
    if (document.getElementById('pb-psa-ext-root')) return;
    const cert = getCertNumber();

    const root = document.createElement('div');
    root.id = 'pb-psa-ext-root';
    root.style.cssText = [
      'position:fixed',
      'top:16px',
      'right:16px',
      'z-index:2147483647',
      'width:300px',
      'background:#0f172a',
      'color:#e2e8f0',
      'border:1px solid rgba(52,211,153,0.65)',
      'border-radius:12px',
      'padding:11px 12px',
      'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
      'font-size:12px',
      'line-height:1.45',
      'box-shadow:0 12px 32px rgba(0,0,0,0.6)',
    ].join(';');

    root.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
        <div style="font-weight:800;color:#6ee7b7;font-size:12px;">🎯 PokeBounty Centering AI${cert ? ` <span style="color:#94a3b8;font-weight:600;">#${esc(cert)}</span>` : ''}</div>
        <button type="button" id="pb-psa-ext-close" style="background:none;border:0;color:#94a3b8;cursor:pointer;font-size:14px;padding:0 2px;" title="Hide">✕</button>
      </div>
      <div id="pb-psa-ext-body">
        <button type="button" id="pb-psa-ext-run" style="width:100%;padding:7px 10px;border-radius:8px;border:1px solid #34d399;background:#059669;color:#ffffff;font-weight:700;font-size:12px;cursor:pointer;">🎯 Grade Front &amp; Back Scans</button>
        <div style="font-size:10px;color:#94a3b8;margin-top:5px;">Grades official PSA scans right here (CSP-free via extension).</div>
      </div>
    `;

    document.body.appendChild(root);

    const closeBtn = document.getElementById('pb-psa-ext-close');
    if (closeBtn) closeBtn.addEventListener('click', () => root.remove());

    async function runGrade() {
      const bodyEl = document.getElementById('pb-psa-ext-body');
      if (!bodyEl) return;

      const cands = findPsaImages();
      if (!cands.length) {
        bodyEl.innerHTML = `
          <div style="color:#fcd34d;margin-bottom:8px;">No PSA scan images detected yet. Wait for the card image to load (or click into full size), then try again.</div>
          <button type="button" id="pb-psa-ext-retry" style="width:100%;padding:6px 10px;border-radius:8px;border:1px solid #34d399;background:#059669;color:#fff;font-weight:700;font-size:12px;cursor:pointer;">🔁 Retry Scan</button>
        `;
        const rbtn = document.getElementById('pb-psa-ext-retry');
        if (rbtn) rbtn.addEventListener('click', runGrade);
        return;
      }

      const f = cands[0];
      const bk = cands[1] || null;
      const payload = { cert };
      if (f.b64) {
        payload.front_b64 = f.b64;
        if (bk && bk.b64) payload.back_b64 = bk.b64;
      } else {
        payload.front_url = f.url;
        if (bk && bk.url) payload.back_url = bk.url;
      }

      bodyEl.innerHTML = `<div style="color:#7dd3fc;font-weight:600;">⏳ Grading ${bk ? 'Front &amp; Back' : 'Front'} official PSA scan(s)...</div>`;

      const resp = await sendRuntimeMsg({ type: 'ESD_PSA_GRADE_CENTERING', payload });
      if (!resp || !resp.ok || !resp.data) {
        bodyEl.innerHTML = `
          <div style="color:#fda4af;margin-bottom:8px;">Grading failed: ${esc((resp && resp.error) || 'No response from background worker')}</div>
          <button type="button" id="pb-psa-ext-retry" style="width:100%;padding:6px 10px;border-radius:8px;border:1px solid #34d399;background:#059669;color:#fff;font-weight:700;font-size:12px;cursor:pointer;">🔁 Try Again</button>
        `;
        const rbtn = document.getElementById('pb-psa-ext-retry');
        if (rbtn) rbtn.addEventListener('click', runGrade);
        return;
      }

      const d = resp.data;
      if (d.sc_grade === null || d.sc_grade === undefined) {
        bodyEl.innerHTML = `
          <div style="color:#fda4af;margin-bottom:8px;">Could not detect card front (${esc(d.error || d.sc_note || 'unknown')}).</div>
          <button type="button" id="pb-psa-ext-retry" style="width:100%;padding:6px 10px;border-radius:8px;border:1px solid #34d399;background:#059669;color:#fff;font-weight:700;font-size:12px;cursor:pointer;">🔁 Try Again</button>
        `;
        const rbtn = document.getElementById('pb-psa-ext-retry');
        if (rbtn) rbtn.addEventListener('click', runGrade);
        return;
      }

      const calcBase = await getCalcBase();
      const saveUrl =
        `${calcBase}?grade_cert=${encodeURIComponent(cert)}` +
        `&sc_grade=${encodeURIComponent(d.sc_grade)}` +
        (d.sc_conf != null ? `&sc_conf=${encodeURIComponent(d.sc_conf)}` : '') +
        (d.sc_lr ? `&sc_lr=${encodeURIComponent(d.sc_lr)}` : '') +
        (d.sc_tb ? `&sc_tb=${encodeURIComponent(d.sc_tb)}` : '') +
        (d.sc_back_grade != null ? `&sc_back=${encodeURIComponent(d.sc_back_grade)}` : '') +
        (d.sc_back_lr ? `&sc_blr=${encodeURIComponent(d.sc_back_lr)}` : '') +
        (d.sc_back_tb ? `&sc_btb=${encodeURIComponent(d.sc_back_tb)}` : '') +
        (d.sc_verdict ? `&sc_verdict=${encodeURIComponent(d.sc_verdict)}` : '');

      const fg = Number(d.sc_grade).toFixed(1);
      const bg = d.sc_back_grade != null ? Number(d.sc_back_grade).toFixed(1) : null;
      const col = d.sc_grade >= 9.5 ? '#6ee7b7' : (d.sc_grade >= 9 ? '#fcd34d' : '#fda4af');

      bodyEl.innerHTML = `
        <div style="font-size:17px;font-weight:800;color:${col};">Front: ${fg}/10${bg ? ` · Back: ${bg}/10` : ''}</div>
        <div style="font-size:11px;color:#cbd5e1;margin-top:3px;">Front L/R: <b>${esc(d.sc_lr || '—')}</b> · T/B: <b>${esc(d.sc_tb || '—')}</b></div>
        ${bg ? `<div style="font-size:11px;color:#cbd5e1;">Back L/R: <b>${esc(d.sc_back_lr || '—')}</b> · T/B: <b>${esc(d.sc_back_tb || '—')}</b></div>` : ''}
        ${d.sc_verdict ? `<div style="font-size:11px;color:#94a3b8;margin-top:2px;">${esc(d.sc_verdict)}${d.sc_conf != null ? ` (${Math.round(d.sc_conf * 100)}% conf)` : ''}</div>` : ''}
        <div style="display:flex;gap:6px;margin-top:9px;">
          <a href="${esc(saveUrl)}" target="_blank" rel="noopener" style="flex:1;text-align:center;padding:6px 8px;border-radius:7px;background:#059669;color:#fff;font-weight:700;text-decoration:none;font-size:11px;">💾 Save → Calculator</a>
          <button type="button" id="pb-psa-ext-rerun" style="padding:6px 8px;border-radius:7px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-weight:600;font-size:11px;cursor:pointer;">↻</button>
        </div>
      `;
      const rr = document.getElementById('pb-psa-ext-rerun');
      if (rr) rr.addEventListener('click', runGrade);
    }

    const runBtn = document.getElementById('pb-psa-ext-run');
    if (runBtn) runBtn.addEventListener('click', runGrade);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountWidget);
  } else {
    mountWidget();
  }
})();
