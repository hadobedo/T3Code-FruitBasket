// Run with node --test tests/pulls_async.test.mjs. Pulls reads that never block a
// frame (ahead.js): every list, Refresh and opening a pull request, against a
// fake native side (t3AsyncStart / t3AsyncPoll / t3AsyncDrop answered by
// hand, directT3 for the few requests in front). No console, no network;
// synthetic data only.
import assert from 'node:assert/strict';
import test from 'node:test';

// direct.js decides at load whether the native transport is there.
globalThis.directT3=()=>'';
const direct=await import('../src/direct.js');
const ahead=await import('../src/ahead.js');
const {forgetSession,heldList,paired,readList,restoreSession,rpc}=direct;
const {listPayload,listKey,detailKey,plan,openDetail,pending,take,pump}=ahead;

const scope='orchestration:read orchestration:operate diagnostics:read source-control:write';
const ticketPath='/api/auth/websocket-ticket/rpc';
const exit=value=>JSON.stringify({_tag:'Exit',requestId:'1',exit:{_tag:'Success',value}});
const failure=error=>JSON.stringify({_tag:'Exit',requestId:'1',exit:{_tag:'Failure',cause:[{_tag:'Fail',error}]}});
const listReply=entries=>exit({entries,errors:[],providers:[{}]});
const ref={projectId:'p1',host:'github.com',repository:'sample/one',number:7};
const pr={number:7,title:'Sample',state:'open',headSha:'abc'};

// One job at a time, as async.h. refuse(): the native side will not take a
// request (busy, or a body it does not allow).
function fakeNative(){
  const native={started:[],front:[],dropped:0,job:null,raw:null,refuse:()=>false};
  globalThis.t3AsyncStart=(path,key,body,scheme)=>{
    if(native.job||native.refuse(path,body))return false;
    native.job={path,key,body,scheme};native.raw=null;
    native.started.push(native.job);
    return true;
  };
  globalThis.t3AsyncPoll=()=>{
    if(!native.job||native.raw==null)return null;
    const raw=native.raw;
    native.job=null;native.raw=null;
    return raw;
  };
  globalThis.t3AsyncDrop=()=>{native.dropped++;native.job=null;native.raw=null;};
  native.answer=raw=>{assert.ok(native.job,'no job running');native.raw=raw;};
  // Ticket, then the request: answers both steps, returns the request sent.
  native.request=(raw,ticket='{"ticket":"sample"}')=>{
    native.answer(ticket);pump();
    const sent=JSON.parse(native.job.body);
    native.answer(raw);pump();
    return sent;
  };
  native.tags=()=>native.started.filter(j=>j.path==='ws').map(j=>JSON.parse(j.body).tag);
  globalThis.directT3=(path,key,body)=>{
    native.front.push({path,body});
    if(path===ticketPath)return native.frontTicket??'{"ticket":"front"}';
    if(path==='ws')return listReply([{number:1,repository:'sample/front'}]);
    return '';
  };
  return native;
}
function signIn(token='sample-token'){
  const native=fakeNative();
  globalThis.t3Key=()=>'ok';
  globalThis.localSession=op=>op==='load'?JSON.stringify({scope,token,type:'Bearer'}):'ok';
  restoreSession('GGGGGGGGGGGG');
  return native;
}
function cleanUp(){
  forgetSession();
  for(const k of ['t3AsyncStart','t3AsyncPoll','t3AsyncDrop','localSession','t3Key'])delete globalThis[k];
  globalThis.directT3=()=>'';
}

test('every uncached list reads in the background (filters, search, pages, Closed, Merged)',t=>{
  t.after(cleanUp);
  const native=signIn();
  for(const payload of [listPayload('closed'),listPayload('merged'),listPayload('open',null,{query:'fix'}),
    listPayload('open',{'github.com':'c2'}),listPayload('open',null,{involvement:'authored'})]){
    const key=listKey(payload);
    assert.deepEqual(plan(payload),{mode:'wait',key});
    assert.equal(pending(key),true);
    const sent=native.request(listReply([{number:3,repository:'sample/one'}]));
    assert.equal(sent.tag,'pullRequests.list');
    assert.deepEqual(sent.payload,payload);
    const got=take();
    assert.equal(got.key,key);
    assert.equal(got.kind,'list');
    assert.equal(got.answer.result.entries[0].number,3);
    assert.equal(pending(key),false);
    // Kept: the next visit is instant.
    assert.deepEqual(plan(payload),{mode:'read'});
  }
  assert.deepEqual(native.front,[]);
});

test('Refresh reads the shown list again in the background, once, never the kept copy',t=>{
  t.after(cleanUp);
  const native=signIn();
  const payload=listPayload();
  const key=listKey(payload);
  readList('pullRequests.list',payload);
  native.front.length=0;
  assert.ok(heldList('pullRequests.list',payload));
  assert.deepEqual(plan(payload,true),{mode:'wait',key});
  // Pressing it again joins the read: no second request.
  assert.deepEqual(plan(payload,true),{mode:'wait',key});
  assert.equal(native.started.length,1);
  native.request(listReply([{number:2,repository:'sample/one'}]));
  // An answer that landed before another Refresh is not used for it.
  assert.deepEqual(plan(payload,true),{mode:'wait',key});
  assert.equal(native.started.length,3);
  assert.equal(take(),null);
});

test('opening a pull request reads its detail in the background',t=>{
  t.after(cleanUp);
  const native=signIn();
  const key=detailKey(ref);
  assert.deepEqual(openDetail(ref),{mode:'wait',key});
  assert.equal(globalThis.readerAhead,true);
  // Opening it again (Back, then the row again) joins the same read.
  assert.deepEqual(openDetail(ref),{mode:'wait',key});
  assert.deepEqual(native.started[0],{path:ticketPath,key:'sample-token',body:'',scheme:'Bearer'});
  const sent=native.request(exit(pr));
  assert.deepEqual(sent,{_tag:'Request',id:'1',tag:'pullRequests.detail',headers:[],payload:ref});
  const got=take();
  assert.deepEqual({key:got.key,kind:got.kind,answer:got.answer,wrote:got.wrote},{key,kind:'detail',answer:pr,wrote:false});
  assert.equal(globalThis.readerAhead,false);
  assert.deepEqual(native.front,[]);
});

test('Refresh on a pull request forgets the lists, invalidates once, then reads it',t=>{
  t.after(cleanUp);
  const native=signIn();
  const list=listPayload('closed');
  plan(list);
  native.request(listReply([{number:7,repository:'sample/one'}]));
  take();
  assert.ok(heldList('pullRequests.list',list));
  // A list read under way is dropped by the write.
  plan(listPayload('merged'));
  const key=detailKey(ref,true);
  assert.deepEqual(openDetail(ref,true),{mode:'wait',key});
  assert.equal(native.dropped,1);
  assert.equal(heldList('pullRequests.list',list),null);
  // A plain open while it runs joins the refresh.
  assert.deepEqual(openDetail(ref),{mode:'wait',key});
  const first=native.request(exit(null));
  assert.deepEqual(first.payload,{reference:ref});
  assert.equal(first.tag,'pullRequests.invalidate');
  // A new ticket for the second request.
  assert.equal(native.job.path,ticketPath);
  native.request(exit(pr));
  const got=take();
  assert.deepEqual(got.answer,pr);
  assert.equal(got.wrote,true);
  // (The dropped list read never got past its ticket.)
  assert.deepEqual(native.tags(),['pullRequests.list','pullRequests.invalidate','pullRequests.detail']);
});

test('a failed or lost invalidate is never sent again, nor read in front',t=>{
  t.after(cleanUp);
  for(const raw of ['timeout','offline',failure({detail:'No access'})]){
    const native=signIn();
    openDetail(ref,true);
    native.request(raw);
    const got=take();
    assert.ok(got.error,String(raw));
    assert.equal(got.wrote,true);
    assert.equal(got.again,undefined);
    assert.deepEqual(native.tags(),['pullRequests.invalidate']);
    assert.deepEqual(native.front,[]);
    assert.equal(globalThis.readerAhead,false);
    cleanUp();
  }
});

test('a failed detail says why; a refused session signs out once',t=>{
  t.after(cleanUp);
  let native=signIn();
  openDetail(ref);
  native.request(failure({detail:'Not found'}));
  assert.equal(take().error.message,'Not found');
  assert.equal(paired(),true);
  // A refused ticket is minted again in front; T3 refusing that ends the session.
  native.frontTicket='401';
  openDetail(ref);
  native.answer('401');
  assert.equal(pump(),true);
  const got=take();
  assert.equal(got.signedOut,true);
  assert.match(got.error.message,/Pair again/);
  assert.equal(paired(),false);
  assert.deepEqual(native.front.map(r=>r.path),[ticketPath]);
  assert.equal(take(),null);
});

test('a newer read replaces the one under way; its late answer never lands',t=>{
  t.after(cleanUp);
  const native=signIn();
  const list=listPayload('closed'), listAt=listKey(list);
  plan(list);
  native.answer('{"ticket":"sample"}');pump();
  // Opening a pull request while a list reads: the list read is dropped.
  const key=openDetail(ref).key;
  assert.equal(native.dropped,1);
  assert.equal(pending(listAt),false);
  assert.equal(pending(key),true);
  // The dropped job's answer has nowhere to go.
  assert.equal(globalThis.t3AsyncPoll(),null);
  native.request(exit(pr));
  const got=take();
  assert.equal(got.key,key);
  assert.equal(take(),null);
  assert.equal(heldList('pullRequests.list',list),null);
});

test('sign-out or another sign-in drops reads: nothing lands for the next account',t=>{
  t.after(cleanUp);
  let native=signIn('first-token');
  openDetail(ref);
  native.answer('{"ticket":"sample"}');pump();
  forgetSession();
  assert.equal(native.dropped,1);
  assert.equal(globalThis.readerAhead,false);
  assert.equal(take(),null);
  native=signIn('second-token');
  assert.equal(take(),null);
  plan(listPayload('closed'));
  assert.equal(native.started[0].key,'second-token');
  // A landed answer is forgotten by a new sign-in before anyone takes it.
  native.request(listReply([{number:9,repository:'sample/one'}]));
  assert.equal(pending(listKey(listPayload('closed'))),true);
  restoreSession('GGGGGGGGGGGG');
  assert.equal(take(),null);
  assert.equal(heldList('pullRequests.list',listPayload('closed')),null);
});

test('a busy native side queues the read; one that never takes it falls back once, write unsent',t=>{
  const now=Date.now;
  let clock=now();
  t.after(()=>{cleanUp();Date.now=now;});
  Date.now=()=>clock;
  const native=signIn();
  let busy=true;
  native.refuse=()=>busy;
  const key=openDetail(ref,true).key;
  assert.equal(pending(key),true);
  assert.deepEqual(native.started,[]);
  assert.equal(pump(),false);
  busy=false;
  assert.equal(pump(),false);
  assert.equal(native.job.path,ticketPath);
  // A native side that does not allow this request (an older build): after
  // a few seconds the caller reads it in front, the invalidate not yet sent.
  native.refuse=(path)=>path==='ws';
  native.answer('{"ticket":"sample"}');
  assert.equal(pump(),false);
  clock+=3001;
  assert.equal(pump(),true);
  const got=take();
  assert.equal(got.again,true);
  assert.equal(got.wrote,false);
  assert.deepEqual(native.front,[]);
  // Queued too long: the same.
  native.refuse=()=>true;
  plan(listPayload('closed'));
  clock+=15001;
  assert.equal(take().again,true);
});

test('without the native side (gateway, older builds) everything reads in front',t=>{
  t.after(cleanUp);
  signIn();
  delete globalThis.t3AsyncStart;
  assert.deepEqual(plan(listPayload('closed')),{mode:'read'});
  assert.deepEqual(plan(listPayload(),true),{mode:'read'});
  assert.deepEqual(openDetail(ref),{mode:'read'});
  assert.equal(globalThis.readerAhead,false);
  // A pull request write in front still drops nothing it should not.
  globalThis.directT3=(path)=>path===ticketPath?'{"ticket":"x"}':exit({});
  rpc('pullRequests.comment',{...ref,body:'hi'});
  assert.equal(take(),null);
});

test('a read asked for during an invalidate waits for it: the invalidate is never dropped',t=>{
  t.after(cleanUp);
  const native=signIn();
  const detail=openDetail(ref,true).key;
  // Back to the list and Open while the invalidate's ticket is minted.
  const open=listPayload(), key=listKey(open);
  assert.deepEqual(plan(open),{mode:'wait',key});
  assert.equal(native.dropped,0);
  assert.equal(pending(key),true);
  assert.equal(native.request(exit(null)).tag,'pullRequests.invalidate');
  // The rest of the old job (its detail) is not read: the list is.
  assert.equal(pending(detail),false);
  const sent=native.request(listReply([{number:4,repository:'sample/one'}]));
  assert.equal(sent.tag,'pullRequests.list');
  const got=take();
  assert.equal(got.key,key);
  assert.equal(got.answer.result.entries[0].number,4);
  assert.equal(take(),null);
  assert.deepEqual(native.tags(),['pullRequests.invalidate','pullRequests.list']);
  // Same when the invalidate fails: the waiting read still runs, nothing is resent.
  openDetail(ref,true);
  plan(listPayload('closed'));
  native.request('timeout');
  native.request(listReply([]));
  assert.equal(take().key,listKey(listPayload('closed')));
  assert.deepEqual(native.tags().filter(t=>t==='pullRequests.invalidate').length,2);
  // Another write in front while the invalidate runs keeps it.
  openDetail(ref,true);
  globalThis.directT3=(path)=>path===ticketPath?'{"ticket":"x"}':exit({});
  rpc('pullRequests.comment',{...ref,body:'hi'});
  assert.equal(pending(detailKey(ref,true)),true);
  assert.equal(native.dropped,0);
});
