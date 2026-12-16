/* Syncs flagged sellers from extension storage into candidates.html localStorage and remembers calculator base URL */
(function () {
  'use strict';
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const isPromiseApi = typeof browser !== 'undefined';
  const save = (res) => {
    const flags = (res && res.sellerFlags) || {};
    try { localStorage.setItem('sc_seller_flags_v1', JSON.stringify(flags)); } catch (_) {}
  };
  if (isPromiseApi) api.storage.local.get(['sellerFlags']).then(save).catch(() => {});
  else api.storage.local.get(['sellerFlags'], save);

  if (document.getElementById('crossgrade-calc-mount') || document.getElementById('xo-calc-mount')) {
    const calcBaseUrl = location.origin + '/candidates';
    try {
      if (isPromiseApi) api.storage.local.set({ calcBaseUrl }).catch(() => {});
      else api.storage.local.set({ calcBaseUrl }, () => {});
    } catch (_) {}
  }
})();
