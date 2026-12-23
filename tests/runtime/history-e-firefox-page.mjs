const collector = new URL(import.meta.url).searchParams.get("collector");
const message = { type: "BILAYER_SETTINGS_QUERY_ACTIVE_TABS" };
const views = () => browser.extension.getViews().filter(view => view.location.pathname === "/_generated_background_page.html");
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function report(result) {
  const url = new URL(collector);
  url.searchParams.set("result", JSON.stringify(result));
  await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = resolve;
    image.onerror = reject;
    image.src = url.href;
  });
}

if (location.pathname === "/onboarding.html") {
  location.replace(browser.runtime.getURL("settings.html?tab=subtitles"));
} else {
  try {
    const settingsTab = await browser.tabs.getCurrent();
    const first = await browser.runtime.sendMessage(message);
    await browser.storage.local.set({ historyEEventPageMarker: "across-idle" });
    const initialCount = views().length;
    views()[0].historyEGeneration = "previous-event-page";
    const start = performance.now();
    while (views().length && performance.now() - start < 55_000) await pause(200);
    const stoppedCount = views().length;
    const second = await browser.runtime.sendMessage(message);
    const after = { count: views().length, marker: views()[0]?.historyEGeneration ?? null };
    const { historyEEventPageMarker } = await browser.storage.local.get("historyEEventPageMarker");
    const blank = await browser.tabs.create({ url: "about:blank", active: false });
    let noReceiver;
    try { noReceiver = await browser.runtime.sendMessage({ type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: blank.id }); }
    finally { await browser.tabs.remove(blank.id); }
    await report({ first, second, settingsTab: { id: settingsTab.id, url: location.href }, initialCount, stoppedCount,
      after, historyEEventPageMarker, noReceiver });
  } catch (error) {
    await report({ error: String(error), stack: error.stack });
  }
}
