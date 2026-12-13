/* Syncs flagged sellers from extension storage into candidates.html localStorage */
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
})();
