// Clicking the toolbar icon (or Alt+Shift+V) opens Voice Pilot in the side panel. Unlike a popup, the side panel
// stays open while tabs open and switch, so the listen -> act -> listen loop keeps going.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

// On first install, open the page that asks for microphone access.
// Chrome can't show the mic permission prompt inside an extension panel, so it has to be granted once from a full tab.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
  }
});
