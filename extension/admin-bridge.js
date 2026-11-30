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

  // OLX pages saved for the price library (the page posts them to the server).
  const deliverLibrary = pending => {
    if (pending && Array.isArray(pending.listings)) window.postMessage({ source: 'furniswap-olx', type: 'library', pending }, location.origin);
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.olxPicks) deliver(changes.olxPicks.newValue);
    if (changes.libraryPending) deliverLibrary(changes.libraryPending.newValue);
  });
  // Sent while this tab was closed or reloading.
  chrome.storage.local.get(['olxPicks', 'libraryPending'], r => { deliver(r.olxPicks); deliverLibrary(r.libraryPending); });

  // The page says it applied/discarded the picks, or saved the library page.
  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin) return;
    if (!e.data || e.data.source !== 'furniswap-admin') return;
    if (e.data.type === 'picks-done') chrome.storage.local.remove('olxPicks');
    if (e.data.type === 'library-done') {
      // Only clear it if nothing newer was sent meanwhile.
      chrome.storage.local.get('libraryPending', r => {
        if (r.libraryPending && r.libraryPending.at === e.data.at) chrome.storage.local.remove('libraryPending');
      });
    }
  });
})();
