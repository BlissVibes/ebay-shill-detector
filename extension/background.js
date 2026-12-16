/* Background script (Firefox + Chrome MV3) — handles Firebase Auth/Firestore calls exempt from eBay's page CSP */
(function () {
  'use strict';
  const api = typeof browser !== 'undefined' ? browser : chrome;

  const FB_API_KEY = 'AIzaSyD4O-ArXWP7N7qg6eEG00zOnsLQl2hiqpU';
  const FB_PROJECT = 'ebayshilldetector';
  const FB_BASE = `https://firestore.googleapis.com/v1/projects/${FB_PROJECT}/databases/(default)/documents`;

  let cachedAuth = null;
  let cachedFlags = null;
  let cachedFlagsTs = 0;

  async function fbGetAuth() {
    if (cachedAuth && cachedAuth.idToken && cachedAuth.expiresAt > Date.now() + 60000) {
      return cachedAuth;
    }
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FB_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnSecureToken: true }),
    });
    if (!r.ok) {
      throw new Error(`Firebase Auth HTTP ${r.status}: ${await r.text()}`);
    }
    const d = await r.json();
    cachedAuth = {
      idToken: d.idToken,
      localId: d.localId,
      expiresAt: Date.now() + Number(d.expiresIn || 3600) * 1000,
    };
    return cachedAuth;
  }

  async function fbUploadFlag(res) {
    if (!res || !res.seller) throw new Error('Missing seller name');
    const auth = await fbGetAuth();
    const sid = encodeURIComponent(String(res.seller).toLowerCase().replace(/[^a-z0-9._-]/g, '_'));
    const reasonsArr = (res.reasons || []).slice(0, 10).map((s) => ({ stringValue: String(s) }));
    const dupArr = (res.dupAuthors || []).slice(0, 50).map((s) => ({ stringValue: String(s) }));
    const body = {
      fields: {
        seller: { stringValue: String(res.seller) },
        status: { stringValue: String(res.status || 'flagged') },
        reasons: { arrayValue: { values: reasonsArr } },
        dupAuthors: { arrayValue: { values: dupArr } },
        checkedAt: { stringValue: res.checkedAt || new Date().toISOString() },
      },
    };
    const hdrs = { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.idToken}` };
    const r1 = await fetch(`${FB_BASE}/sellers/${sid}`, {
      method: 'PATCH',
      headers: hdrs,
      body: JSON.stringify(body),
    });
    if (!r1.ok) {
      throw new Error(`Firestore PATCH HTTP ${r1.status}: ${await r1.text()}`);
    }
    await fetch(`${FB_BASE}/sellers/${sid}/reports/${encodeURIComponent(auth.localId)}`, {
      method: 'PATCH',
      headers: hdrs,
      body: JSON.stringify({ fields: { status: body.fields.status, reasons: body.fields.reasons } }),
    }).catch(() => {});
    cachedFlags = null;
    cachedFlagsTs = 0;
    return true;
  }

  async function fbFetchFlags(force) {
    if (!force && cachedFlags && Date.now() - cachedFlagsTs < 600000) {
      return cachedFlags;
    }
    const r = await fetch(`${FB_BASE}/sellers?pageSize=200`);
    if (!r.ok) throw new Error(`Firestore GET HTTP ${r.status}`);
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
        dupAuthors: (f.dupAuthors?.arrayValue?.values || []).map((v) => v.stringValue).filter(Boolean),
        checkedAt: f.checkedAt?.stringValue || '',
        source: 'community',
      };
    }
    cachedFlags = flags;
    cachedFlagsTs = Date.now();
    return flags;
  }

  const CENTERING_API = 'https://candidates.170.9.11.19.sslip.io/grade_centering';

  async function gradePsaCentering(payload) {
    const r = await fetch(CENTERING_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    const txt = await r.text();
    let data = null;
    try {
      data = txt ? JSON.parse(txt) : null;
    } catch (_) {
      throw new Error(`HTTP ${r.status}: ${txt.slice(0, 120)}`);
    }
    if (!r.ok || !data) {
      throw new Error((data && data.error) || `HTTP ${r.status}`);
    }
    return data;
  }

  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'ESD_FB_UPLOAD') {
      fbUploadFlag(msg.payload)
        .then(() => sendResponse({ ok: true }))
        .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
      return true;
    }
    if (msg.type === 'ESD_FB_FETCH') {
      fbFetchFlags(!!msg.force)
        .then((flags) => sendResponse({ ok: true, flags }))
        .catch((e) => sendResponse({ ok: false, error: e.message || String(e), flags: {} }));
      return true;
    }
    if (msg.type === 'ESD_PSA_GRADE_CENTERING') {
      gradePsaCentering(msg.payload)
        .then((data) => sendResponse({ ok: true, data }))
        .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
      return true;
    }
  });
})();
