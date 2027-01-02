// [INPUT]: Production worker router with controlled browser IO, fetch streams and a virtual clock.
// [OUTPUT]: Settings request deadlines, permission gates, block event routing and accepted cue records.
// [POS]: D076, D079, D084, D087, D088, D095 and D107 worker boundary probes.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createWorker, blockStream, providerResponse } from './helpers/translationWorkerHarness.mjs';
import { clock, deferred, plain, provider, waitFor } from './history-c-harness.mjs';
import { assertNavigationFence, replayNavigation } from './history-c-navigation-replay.mjs';
import { assertContextProjection, observeContext, replayContext } from './history-c-context-replay.mjs';

const saved = { ...provider('chat_completions', 'never'), endpoint: 'https://fixture.invalid/v1/chat/completions' };
const stored = { providers:[saved], aiProviderId:saved.id, aiContextCount:4, aiCacheMode:'local' };
const terminal = channel => channel.messages.find(({type}) => ['block.failed', 'block.completed', 'block.interrupted'].includes(type));
const testProvider = {type:'BILAYER_TEST_PROVIDER', target:{kind:'saved', providerId:saved.id}};
const listModels = {...testProvider, type:'BILAYER_LIST_MODELS'};

function timedWorker(fetcher, permission = true, platform = {}) {
  const time = clock();
  class TestDate extends Date { static now() { return time.now(); } }
  const worker = createWorker(fetcher, stored, permission, {...stored}, {}, {
    Date:TestDate, setTimeout:time.setTimeout, clearTimeout:time.clearTimeout, ...platform,
  });
  return {worker, time};
}

function successfulSettingsResponse(command) {
  return command === listModels ? Response.json({data:[{id:'beta'}, {id:'alpha'}]}) : providerResponse('[[c1]] 你好。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。');
}

function assertSettingsSuccess(command, reply, count) {
  assert.equal(reply.ok, true);
  assert.equal(reply.requestCount, count);
  if (command === listModels) assert.deepEqual(plain(reply.models), ['alpha', 'beta']);
}

test('D076 D107 settings worker applies request deadlines, retry classifications and fresh endpoint permission', async () => {
  for (const command of [testProvider, listModels]) {
    for (const callsBeforeSuccess of [0, 1, 2]) {
      const requests = [];
      const {worker} = timedWorker(async (_url, options) => {
        requests.push(options.method);
        if (requests.length <= callsBeforeSuccess) throw TypeError('controlled disconnected network');
        return successfulSettingsResponse(command);
      });
      const reply = await worker.asSettings(command);
      const count = Math.min(callsBeforeSuccess + 1, 2);
      assert.deepEqual(requests, Array(count).fill(command === listModels ? 'GET' : 'POST'));
      if (callsBeforeSuccess === 2) assert.deepEqual([reply.ok, reply.requestCount], [false, 2]);
      else assertSettingsSuccess(command, reply, count);
    }
    for (const [status, expected] of [[400,'configuration'], [401,'auth'], [402,'quota'], [403,'auth'], [429,'quota']]) {
      let count = 0;
      const {worker} = timedWorker(async () => {
        count++;
        return Response.json({error:{code:'insufficient_quota', message:'diagnostic fixture'}}, {status});
      });
      const reply = await worker.asSettings(command);
      assert.deepEqual([reply.ok, reply.errorCode, reply.requestCount, count], [false, expected, 1, 1]);
    }
    for (const [stall, deadline] of [['headers',15000], ['body',60000]]) {
      const requests = [];
      const {time, worker} = timedWorker(async (_url, {signal}) => {
        requests.push(signal);
        if (requests.length === 2) return successfulSettingsResponse(command);
        if (stall === 'headers') return new Promise((_,reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {once:true});
        });
        return new Response(new ReadableStream({ start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason), {once:true});
          time.setTimeout(() => controller.enqueue(new TextEncoder().encode('{')), 14000);
        } }));
      });
      const pending = worker.asSettings(command);
      await waitFor(() => requests.length === 1);
      await time.tick(deadline - 1);
      assert.equal(requests[0].aborted, false, stall);
      assert.equal(requests.length, 1);
      await time.tick(1);
      assert.equal(requests[0].aborted, true, stall);
      assertSettingsSuccess(command, await pending, 2);
    }
    let dispatched = 0;
    const {worker} = timedWorker(async () => { dispatched++; return successfulSettingsResponse(command); });
    assertSettingsSuccess(command, await worker.asSettings(command), 1);
    await worker.changePermission(false);
    const denied = await worker.asSettings(command);
    assert.deepEqual([denied.ok, denied.errorCode, denied.requestCount, dispatched], [false,'permission_denied',0,1]);
    const endpointQueries = worker.permissionQueries.filter(({origins}) => origins.some(origin => origin.includes('fixture.invalid')));
    assert.deepEqual(plain(endpointQueries), Array(2).fill({origins:['https://fixture.invalid/*']}));
  }
});

test('D079 D095 worker acknowledges open before live lookup and binds replies to the original top frame', async () => {
  for (const facts of [
    {url:'https://www.netflix.com/watch/42', allowed:true},
    {url:'https://www.netflix.com/watch/43', allowed:false},
    {url:'https://www.netflix.com/browse', allowed:false},
  ]) {
    const enter = deferred(), lookup = deferred(), requests = [];
    const {worker} = timedWorker(async (_url, options) => {
      requests.push(options.method);
      return providerResponse('0\t译文');
    }, true, {getTab(id) { enter.resolve(id); return lookup.promise; }});
    const channel = worker.connectBlock();
    const foreign = worker.connectBlock({...worker.blockSender, frameId:1});
    const privateTab = worker.connectBlock({...worker.blockSender, tab:{...worker.blockSender.tab, incognito:true}});
    assert.deepEqual(plain(channel.open()), {ok:true});
    assert.deepEqual(plain(foreign.open()), {ok:false, reason:'frame'});
    assert.deepEqual(plain(privateTab.open()), {ok:false, errorCode:'private_window'});
    const tabId = await enter.promise;
    assert.deepEqual(requests, []);
    assert.deepEqual(channel.messages, []);
    assert.equal((worker.idbSnapshot().cues ?? []).length, 0);
    lookup.resolve({id:tabId, url:facts.url, incognito:false});
    await waitFor(() => terminal(channel));
    assert.equal(terminal(channel).type, facts.allowed ? 'block.completed' : 'block.failed');
    assert.deepEqual(requests, facts.allowed ? ['POST'] : []);
    assert.deepEqual(channel.accepted().map(({text}) => text), facts.allowed ? ['译文'] : []);
    assert.equal((worker.idbSnapshot().cues ?? []).length, Number(facts.allowed));
    assert.deepEqual(foreign.messages, []);
    const events = worker.tabCalls.sendMessage.filter(({request}) => request.type === 'BILAYER_TRANSLATION_BLOCK_EVENT');
    assert.ok(events.length > 0);
    assert.ok(events.every(event => event.tabId === tabId && event.options.frameId === 0));
  }
});

test('D079 navigation after the first lookup fences physical dispatch, late cues and repair without blocking the new episode', async () => {
  for (const phase of ['dispatch','response','repair','closed','unreadable','pending','unchanged']) {
    assertNavigationFence(await replayNavigation(phase));
  }
});

test('D084 worker classifies Retry-After against the dispatch clock and shares rate-limit gate across tabs', async () => {
  const now = 2_000_000_000_000;
  for (const [header, delay] of [[null,30000], ['',30000], ['garbage',30000], ['0',0], ['0.5',500], ['180',120000],
    [new Date(now - 1000).toUTCString(),30000], [new Date(now + 9000).toUTCString(),9000], [new Date(now + 300000).toUTCString(),120000]]) {
    const requests = [];
    const firstResponse = deferred();
    const {worker} = timedWorker(async () => {
      requests.push('fetch');
      return requests.length === 1 ? firstResponse.promise : providerResponse('0\t另一标签');
    });
    const first = worker.connectBlock();
    const other = worker.connectBlock({...worker.blockSender, tab:{id:731, url:'https://www.netflix.com/watch/43'}});
    assert.equal(first.open().ok, true);
    await waitFor(() => requests.length === 1);
    firstResponse.resolve(new Response('rate limited', {status:429, headers:header === null ? {} : {'Retry-After':header}}));
    await waitFor(() => terminal(first));
    const {classification, reason, retryAt} = terminal(first);
    assert.deepEqual([classification, reason, retryAt], ['rate_limit','rate_limit',now + delay]);
    assert.equal(other.open({mediaId:'netflix:43', contextKey:'netflix:43'}).ok, true);
    await waitFor(() => terminal(other));
    if (delay > 0) {
      assert.equal(terminal(other).type, 'block.failed');
      assert.equal(terminal(other).classification, 'rate_limit');
      assert.equal(terminal(other).retryAt, now + delay);
      assert.equal(requests.length, 1);
    } else {
      assert.equal(terminal(other).type, 'block.completed');
      assert.deepEqual(other.accepted().map(({text}) => text), ['另一标签']);
      assert.equal(requests.length, 2);
    }
  }
});

test('D087 worker rejects malformed context and projects only provider input fields', async () => {
  const pair = { source:'文脈', translation:'上下文' };
  const inputs = [null, {}, [null], [{source:'x',translation:null}], [{source:5,translation:'y'}], [{source:'x',translation:''}],
    [{source:'',translation:'y'}], Array(5).fill(pair), [pair], Array(4).fill(pair), [{source:'x'}]];
  for (const [index, contextBefore] of inputs.entries()) {
    const requests = [];
    const {worker} = timedWorker(async (_url, options) => {
      requests.push(JSON.parse(JSON.parse(options.body).messages.at(-1).content));
      return providerResponse('0\t译文');
    });
    const channel = worker.connectBlock();
    assert.equal(channel.open({contextBefore, items:[{id:'0',text:'全句😀',debug:'not provider input'}]}).ok, true);
    await waitFor(() => terminal(channel));
    if (index < 8) {
      assert.deepEqual(requests, []);
      assert.equal(terminal(channel).reason, 'invalid_block');
    } else {
      assert.deepEqual(requests, [{sourceLanguage:'en', targetLanguage:'zh-Hans', items:[{id:'0',text:'全句😀'}],
        contextBefore}]);
      assert.equal(terminal(channel).type, 'block.completed');
    }
  }
});

test('D087 original and repair requests project nested context to the contract at each configured limit', async () => {
  for (const limit of [0,2,4]) assertContextProjection(await replayContext(limit),limit);
});

test('D087 malformed context and serialized Unicode limits are enforced before provider or cache use', async () => {
  for (const malformed of [[{source:' ',translation:'正常'}],[{source:'正常',translation:'\t'}],Array(1),[[]]]) {
    const result = await observeContext({contextBefore:malformed,repair:false});
    assert.deepEqual([result.outcome.reason,result.requests,result.cues], ['invalid_block',[],[]]);
  }
  for (const chars of ['😀','\\']) for (const bytes of [39999,40000,40001]) {
    const expected = {sourceLanguage:'en',targetLanguage:'zh-Hans',contextBefore:[{source:'',translation:'訳'}],items:[{id:'0',text:'hello'}]};
    const width = Buffer.byteLength(JSON.stringify(chars)) - 2;
    const room = bytes - Buffer.byteLength(JSON.stringify(expected));
    expected.contextBefore[0].source = chars.repeat(Math.floor(room/width)) + 'x'.repeat(room % width);
    assert.equal(Buffer.byteLength(JSON.stringify(expected)),bytes);
    const contextBefore = [{...expected.contextBefore[0],fixtureExtra:'discard '.repeat(6000)}];
    const {outcome,requests,cues} = await observeContext({contextBefore,repair:false});
    if (bytes <= 40000) {
      assert.deepEqual(requests,[{bytes,payload:expected}]);
      assert.deepEqual([outcome.type,cues],['block.completed',['0']]);
    } else assert.deepEqual([outcome.reason,requests,cues],['invalid_block',[],[]]);
  }
});

test('D104 background revalidates imports and serializes selection against provider removal', async () => {
  const second = {...saved,id:'other'};
  const original = {providers:[saved,second],aiProviderId:saved.id,enabled:true};
  const commands = [{kind:'remove',id:second.id},{kind:'importSettings',settings:{enabled:false,aiProviderId:second.id}}];
  for (const order of [commands, commands.toReversed()]) {
    const version = structuredClone(original);
    const writes = [], first = deferred();
    const worker = createWorker(async () => assert.fail('settings mutations do not fetch'), original, true, version, {
      set(patch, reply) {
        writes.push(plain(patch));
        const commit = () => { Object.assign(version,structuredClone(patch)); reply(); };
        if (writes.length === 1) void first.promise.then(commit);
        else commit();
      },
    });
    const send = operation => worker.asSettings({type:'BILAYER_MUTATE_PROVIDER',operation});
    for (const invalid of [{enabled:false,credential:'bad'}, {enabled:false,unknown:true}, {aiContextCount:9}, {enabled:'false'}]) {
      assert.equal((await send({kind:'importSettings',settings:invalid})).ok,false);
    }
    assert.deepEqual(writes,[]);
    const pending = order.map(send);
    await waitFor(() => writes.length === 1);
    assert.equal(version.enabled,true);
    assert.equal(version.aiProviderId,saved.id);
    first.resolve();
    const replies = (await Promise.all(pending)).map(plain);
    assert.ok(replies.every(({ok}) => ok));
    const removalFirst = order[0].kind === 'remove';
    assert.equal(replies[removalFirst ? 1 : 0].skippedProviderId, removalFirst);
    assert.equal(writes.length,2);
    assert.deepEqual(writes[removalFirst ? 1 : 0], removalFirst ? {enabled:false} : {enabled:false,aiProviderId:second.id});
    assert.deepEqual([version.enabled,version.aiProviderId,version.providers.map(({id})=>id)], [false,saved.id,[saved.id]]);
  }
});

function partitionedResponse(parts, size, boundary) {
  const text = [...parts.map(content => `data: ${JSON.stringify({choices:[{delta:{content}}]})}${boundary}${boundary}`),
    `data: [DONE]${boundary}${boundary}`].join('');
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new Response(new ReadableStream({pull(controller) {
    if (offset === bytes.length) { controller.close(); return; }
    controller.enqueue(bytes.subarray(offset, offset + size));
    offset = Math.min(offset + size, bytes.length);
  }}), {headers:{'Content-Type':'text/event-stream'}});
}

test('D088 real worker joins byte and SSE delta partitions and repairs only missing IDs', async () => {
  const lines = ['0\t甲😀\r\n', 'x\tignored\n', '0\t重复\n', '1\t \n', '\n', '2\tpath\\目录\n'];
  const raw = lines.join('');
  const expected = [['0','甲😀'], ['2','path\\目录'], ['1','补译']];
  for (const [size, parts, boundary] of [[1,lines,'\n'],[2,raw.split(''),'\r\n'],[7,[raw],'\n'],[4096,lines,'\r\n']]) {
    const bodies = [];
    const savedStream = {...saved, streamMode:'always'};
    const worker = createWorker(async (_url, options) => {
      bodies.push(JSON.parse(JSON.parse(options.body).messages.at(-1).content));
      return bodies.length === 1 ? partitionedResponse(parts,size,boundary) : blockStream(['1\t补译']);
    }, {...stored, providers:[savedStream]});
    const channel = worker.connectBlock();
    assert.equal(channel.open({items:[{id:'0',text:'first'}, {id:'1',text:'second'}, {id:'2',text:'third'}], expectedIds:['0','1','2']}).ok, true);
    await waitFor(() => terminal(channel));
    assert.equal(terminal(channel).type, 'block.completed');
    assert.deepEqual(channel.accepted().map(({id,text}) => [id,text]), expected);
    assert.deepEqual(bodies.map(({items}) => items.map(({id}) => id)), [['0','1','2'], ['1']]);
    assert.equal((worker.idbSnapshot().cues ?? []).length, 3);
  }
});
