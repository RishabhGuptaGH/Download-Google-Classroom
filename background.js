chrome.runtime.onMessage.addListener(({ urls }, sender, sendResponse) => {
  (async () => {
    let started = 0;
    let failed = 0;
    for (const url of urls) {
      try {
        await chrome.downloads.download({ url, conflictAction: 'uniquify' });
        started++;
      } catch (error) {
        console.error('Download failed:', url, error);
        failed++;
      }
    }
    sendResponse({ started, failed });
  })();
  return true; // keep the channel open for the async reply
});
