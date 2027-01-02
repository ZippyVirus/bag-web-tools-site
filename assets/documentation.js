/* Documentation page: links to a part of this page only scroll. page-tabs.js would open the page a second time for them,
   so this script loads before it and handles the click first. */
(function (root) {
  'use strict';
  const doc = root.document;
  function goTo(hash) {
    const target = hash && hash.length > 1 ? doc.getElementById(decodeURIComponent(hash.slice(1))) : null;
    if (!target) return false;
    target.scrollIntoView();
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    return true;
  }
  doc.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (link && goTo(link.getAttribute('href'))) e.preventDefault();
  });
})(window);
