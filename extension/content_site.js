/* Syncs flagged sellers from extension storage into candidates.html localStorage */
(function () {
  'use strict';
  const api = typeof browser !== 'undefined' ? browser : chrome;
  api.storage.local.get(['sellerFlags'], (res) => {
    const flags = (res && res.sellerFlags) || {};
    try {
      localStorage.setItem('sc_seller_flags_v1', JSON.stringify(flags));
    } catch (_) {}
  });
})();
