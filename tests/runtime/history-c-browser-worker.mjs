// [INPUT]: Production worker and diagnostic IndexedDB store.
// [OUTPUT]: Browser probe controls for committing synthetic diagnostic records.
// [POS]: Copied over entrypoints/background.ts in the temporary WXT project only.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { defineBackground } from 'wxt/utils/define-background';
import { installBackground } from '../extension/src/background/service_worker';
import { captureStart, captureFinish } from '../extension/src/background/diagnostics_store';

export default defineBackground(() => {
  const fetchResource = globalThis.fetch.bind(globalThis);
  let dispatches = 0;
  let readsUntilHold = 0;
  let releaseSettings;
  const storage = chrome.storage.local;
  const read = storage.get.bind(storage);
  storage.get = (keys, ...args) => {
    if (readsUntilHold && keys && Object.hasOwn(keys,'aiStyleGuide') && --readsUntilHold === 0) {
      return new Promise((resolve, reject) => {
        releaseSettings = () => {
          releaseSettings = undefined;
          Promise.resolve(read(keys,...args)).then(resolve,reject);
        };
      });
    }
    return read(keys,...args);
  };
  globalThis.fetch = (input, options) => {
    const url = new URL(String(input));
    if (url.origin === 'https://api.openai.com') {
      dispatches++;
      return Promise.resolve(Response.json({choices:[{message:{content:'0\t译文'}}]}));
    }
    if (url.protocol !== 'chrome-extension:') return Promise.reject(Error('browser probe is offline'));
    return fetchResource(input, options);
  };
  installBackground();
  Object.assign(globalThis, { historyC: {
    start: record => captureStart(record, true), finish: captureFinish,
    holdDispatchSettings() { readsUntilHold = 2; },
    dispatchState: () => ({dispatches,waiting:Boolean(releaseSettings)}),
    releaseDispatchSettings() { releaseSettings(); },
  } });
});
