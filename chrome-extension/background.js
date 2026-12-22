chrome.action.onClicked.addListener((tab) => {
  const url = new URL(chrome.runtime.getURL("index.html"));
  url.searchParams.set("tab", String(tab.id));
  void chrome.tabs.create({url: url.href});
});
