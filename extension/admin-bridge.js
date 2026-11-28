// Runs only on the FurniSwap admin page. Remembers which quote "search OLX"
// was clicked on, and hands the listings picked in the popup to the page.
(function () {
  document.documentElement.dataset.olxExtension = '1';

  const remember = e => {
    const a = e.target.closest && e.target.closest('a[data-olx-folder]');
    if (!a) return;
    chrome.storage.local.set({
      olxTarget: { folderId: a.dataset.olxFolder, id: a.dataset.olxId || '', name: a.dataset.olxName || '', at: Date.now() },
    });
  };
  document.addEventListener('click', remember, true);
  document.addEventListener('auxclick', remember, true); // middle-click opens a new tab too

  const deliver = picks => {
    if (picks && picks.folderId) window.postMessage({ source: 'furniswap-olx', type: 'picks', picks }, location.origin);
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.olxPicks) deliver(changes.olxPicks.newValue);
  });
  // Picks sent while this tab was closed or reloading.
  chrome.storage.local.get('olxPicks', r => deliver(r.olxPicks));

  // The page says it applied or discarded the picks.
  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin) return;
    if (e.data && e.data.source === 'furniswap-admin' && e.data.type === 'picks-done') chrome.storage.local.remove('olxPicks');
  });
})();
