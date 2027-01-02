/* Counts page visits with Cloudflare Web Analytics (no cookies; opened files are never sent).
   Only the public site is counted, and only the outer page: page-tabs.js opens the other tabs in frames and changes
   the address with history.pushState, which the counter follows by itself. Counting in the frames too would double each visit. */
(function (root) {
  'use strict';
  if (typeof document === 'undefined' || typeof location === 'undefined') return;
  if (location.hostname !== 'bagwebtools.databebops.com' || root.parent !== root) return;
  const s = document.createElement('script');
  s.type = 'module';
  s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
  s.setAttribute('data-cf-beacon', '{"token": "cb2ede54170e443485387339bb0c8278"}');
  document.head.appendChild(s);
})(typeof window !== 'undefined' ? window : globalThis);
