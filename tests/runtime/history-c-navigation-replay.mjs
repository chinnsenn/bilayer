// [INPUT]: Real worker with controlled settings reads, live tab URL and provider responses.
// [OUTPUT]: Fetch, cue cache, and terminal observations across navigation and an unchanged control.
// [POS]: Shared CLI and Vitest regression for D079.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createWorker, blockStream } from './helpers/translationWorkerHarness.mjs';
import { deferred, waitFor } from './history-c-harness.mjs';

const oldPage = 'https://www.netflix.com/watch/42';
const newPage = 'https://www.netflix.com/watch/43';
const terminal = ({type}) => type === 'block.failed' || type === 'block.completed';

export async function replayNavigation(phase) {
  const requests = [], tabReads = [];
  let translationReads = 0, releaseSettings;
  const response = deferred();
  const stored = {aiCacheMode:'local'};
  const worker = createWorker(async (_url, {body}) => {
    requests.push(JSON.parse(JSON.parse(body).messages.at(-1).content).items.map(({id}) => id));
    return phase === 'response' && requests.length === 1 ? response.promise : blockStream(['0\t译文']);
  }, stored, true, {...stored}, {
    get(defaults, _callback, _stored, reply) {
      if (Object.hasOwn(defaults,'aiStyleGuide') && ++translationReads === (phase === 'repair' ? 3 : 2) && phase !== 'response') {
        releaseSettings = reply;
      } else reply();
    },
  }, {getTab(id, urls) {
    const url = urls.get(id);
    tabReads.push(url);
    if (phase === 'closed' && !url) throw Error('tab closed');
    if (phase === 'unreadable' && !url) return {id,incognito:false};
    if (phase === 'pending' && url === newPage) return {id,url:oldPage,pendingUrl:newPage,incognito:false};
    return {id,url,incognito:false};
  }});
  const channel = worker.connectBlock();
  const items = [{id:'0',text:'hello'}, {id:'1',text:'world'}];
  assert.equal(channel.open(phase === 'repair' ? {items,expectedIds:['0','1']} : {}).ok,true);
  if (phase === 'response') await waitFor(() => requests.length === 1);
  else await waitFor(() => Boolean(releaseSettings));
  assert.ok(tabReads.length > 0 && tabReads.every(url => url === oldPage), 'the original tab lookup must be reached');
  const previousRequests = phase === 'repair' ? [['0','1']] : phase === 'response' ? [['0']] : [];
  const readCues = () => (worker.idbSnapshot().cues ?? []).map(({identity,cueId}) => [identity.mediaId,cueId]);
  const previousCues = phase === 'repair' ? [['netflix:42','0']] : [];
  assert.deepEqual(requests,previousRequests,'the gate must precede the next physical fetch');
  assert.deepEqual(readCues(),previousCues);
  if (phase !== 'unchanged') worker.setTabUrl(worker.blockSender.tab.id,
    phase === 'closed' || phase === 'unreadable' ? '' : newPage);
  if (phase === 'response') response.resolve(blockStream(['0\t迟到译文']));
  else releaseSettings();
  await waitFor(() => channel.messages.some(terminal));
  const after = {phase,tabReads:[...tabReads],requests:structuredClone(requests),cues:readCues(),
    accepted:channel.accepted().map(({id})=>id),terminal:channel.messages.find(terminal)};
  if (phase === 'dispatch' || phase === 'response' || phase === 'repair') {
    const next = worker.connectBlock({...worker.blockSender, tab:{...worker.blockSender.tab,url:newPage}});
    assert.equal(next.open({blockId:'new-episode',mediaId:'netflix:43',contextKey:'netflix:43'}).ok,true);
    await waitFor(() => next.messages.some(terminal));
    assert.equal(next.messages.find(terminal).type,'block.completed');
    assert.deepEqual(next.accepted().map(({text})=>text),['译文']);
    assert.deepEqual(requests.slice(after.requests.length), [['0']]);
    assert.ok(readCues().some(([mediaId,id])=>mediaId==='netflix:43' && id==='0'));
  }
  return after;
}

export function assertNavigationFence({phase,tabReads,requests,cues,accepted,terminal:outcome}) {
  const unchanged = phase === 'unchanged';
  assert.deepEqual(requests, phase === 'repair' ? [['0','1']] : unchanged || phase === 'response' ? [['0']] : [],
    'stale playback identity must fence physical fetch');
  assert.deepEqual(cues, phase === 'repair' || unchanged ? [['netflix:42','0']] : [],
    'stale playback identity must fence cache writes');
  assert.deepEqual(accepted,phase === 'repair' || unchanged ? ['0'] : []);
  assert.equal(tabReads.at(-1), unchanged ? oldPage : phase === 'closed' || phase === 'unreadable' ? '' : newPage);
  if (unchanged) assert.equal(outcome.type,'block.completed');
  else assert.deepEqual([outcome.type,outcome.reason,outcome.classification],['block.failed','context_changed','transient']);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const phase of ['dispatch','response','repair','closed','unreadable','pending','unchanged']) {
    const result = await replayNavigation(phase);
    console.log(JSON.stringify({id:'D079',...result}));
    assertNavigationFence(result);
  }
}
