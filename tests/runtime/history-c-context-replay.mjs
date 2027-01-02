// [INPUT]: Production worker runtime listener and controlled provider responses.
// [OUTPUT]: Physical requests, cue persistence and terminal result for the D087 regression.
// [POS]: Shared CLI and Vitest context probes.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createWorker, providerResponse } from './helpers/translationWorkerHarness.mjs';
import { plain, provider, waitFor } from './history-c-harness.mjs';

const terminal = ({type}) => type === 'block.failed' || type === 'block.completed';
const config = provider('chat_completions','never');
const second = {id:'1',text:'world'};
const first = {id:'0',text:'hello'};
const item = (value) => ({...value, fixtureExtra:'local item'});

export async function observeContext({contextBefore,limit = 4,items = [first,second],repair = true}) {
  const requests = [];
  const stored = {providers:[config],aiProviderId:config.id,aiContextCount:limit,aiCacheMode:'local'};
  const worker = createWorker(async (_url, options) => {
    const payload = JSON.parse(options.body).messages.at(-1).content;
    requests.push({bytes:Buffer.byteLength(payload),payload:JSON.parse(payload)});
    return providerResponse(requests.length === 1 ? '0\t你好' : '1\t补译');
  }, stored, true, {...stored});
  const channel = worker.connectBlock();
  const expectedItems = repair ? items : [items[0]];
  assert.equal(channel.open({contextBefore,items:expectedItems.map(item),expectedIds:expectedItems.map(({id})=>id)}).ok,true);
  await waitFor(() => channel.messages.some(terminal));
  return {requests, outcome:channel.messages.find(terminal),cues:(worker.idbSnapshot()?.cueEntries ?? []).map(({cueId})=>cueId)};
}

export async function replayContext(limit = 4) {
  const contextBefore = [
    {source:'古い',translation:'旧文',fixtureExtra:'local-only-marker'},
    {source:'prior 😀',translation:'前文',fixtureExtra:{private:'local-only-marker'}},
    {source:'hello',translation:'你好',fixtureExtra:'local-only-marker'},
  ];
  return observeContext({contextBefore,limit});
}

export function assertContextProjection({requests,outcome,cues}, limit) {
  const contexts = new Map([
    [0, []], [2,[{source:'prior 😀',translation:'前文'},{source:'hello',translation:'你好'}]],
    [4,[{source:'古い',translation:'旧文'},{source:'prior 😀',translation:'前文'},{source:'hello',translation:'你好'}]],
  ]);
  const expected = {sourceLanguage:'en',targetLanguage:'zh-Hans',contextBefore:contexts.get(limit)};
  assert.deepEqual(requests.map(({payload})=>payload), [
    {...expected,items:[first,second]},
    {...expected,items:[second],acceptedTranslations:limit === 4 ? [{id:'0',text:'你好'}] : []},
  ]);
  assert.equal(outcome.type,'block.completed');
  assert.deepEqual(plain(outcome.acceptedIds),['0','1']);
  assert.deepEqual(cues,['0','1']);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const limit of [0,2,4]) {
    const result = await replayContext(limit);
    console.log(JSON.stringify({id:'D087',limit,...result}));
    assertContextProjection(result,limit);
  }
}
