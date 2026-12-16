// Run with node --test tests/ahead.test.mjs. Pulls lists read in the background
// (ahead.js) against a fake native side: directT3 for reads in front, and
// t3AsyncStart / t3AsyncPoll / t3AsyncDrop (async.h) answered by hand. No
// console, no network; synthetic data.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

// direct.js decides at load whether the native transport is there.
globalThis.directT3=()=>'';
const direct=await import('../src/direct.js');
const ahead=await import('../src/ahead.js');
const {forgetSession,paired,readList,restoreSession,rpc}=direct;
const {listPayload,plan,take,warm,reading}=ahead;

const scope='orchestration:read orchestration:operate diagnostics:read source-control:write';
const pullsPrefix=/pullsListRequest =\s*R"\((.*?)\)"/s.exec(readFileSync(new URL('../src/direct.h',import.meta.url),'utf8'))[1];
const ticketPath='/api/auth/websocket-ticket/rpc';
const listReply=(entries,errors=[])=>JSON.stringify({_tag:'Exit',requestId:'1',exit:{_tag:'Success',value:{entries,errors,providers:[{}]}}});
const rows=[{number:7,repository:'sample/one',title:'Sample'}];

// One job at a time, as async.h. answer() finishes the running one.
function fakeNative(){
  const native={started:[],front:[],dropped:0,forgot:0,job:null,raw:null};
  globalThis.t3AsyncStart=(path,key,body,scheme)=>{
    if(native.job)return false;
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
  globalThis.directT3=(path,key,body,scheme)=>{
    native.front.push({path,body});
    if(path===ticketPath)return '{"ticket":"front"}';
    if(path==='ws')return native.reply?.(JSON.parse(body))??listReply([{number:1,repository:'sample/front'}]);
    return '';
  };
  return native;
}
function signIn(type='Bearer'){
  const native=fakeNative();
  globalThis.t3Key=()=>'ok';
  globalThis.localSession=op=>{
    if(op==='forget')native.forgot++;
    return op==='load'?JSON.stringify({scope,token:'sample-token',type}):'ok';
  };
  restoreSession('GGGGGGGGGGGG');
  return native;
}
function cleanUp(){
  forgetSession();
  for(const k of ['t3AsyncStart','t3AsyncPoll','t3AsyncDrop','localSession','t3Key'])delete globalThis[k];
  globalThis.directT3=()=>'';
}
// Runs the read started in the background to its end.
function land(native,raw){
  native.answer('{"ticket":"sample"}');
  assert.equal(ahead.pump(),false);
  assert.equal(native.job.path,'ws');
  native.answer(raw);
  assert.equal(globalThis.readerPump(),true);
}

test('Chats warms the default Pulls list in the background, once, and Pulls then shows it without asking T3',t=>{
  t.after(cleanUp);
  const native=signIn();
  assert.equal(globalThis.readerAhead,false);
  assert.equal(globalThis.readerPump(),false);
  assert.equal(warm(),true);
  assert.equal(globalThis.readerAhead,true);
  assert.equal(warm(),false);
  // The ticket, with the session's token and scheme, then the list request.
  assert.deepEqual(native.started[0],{path:ticketPath,key:'sample-token',body:'',scheme:'Bearer'});
  assert.equal(globalThis.readerPump(),false);   // still waiting
  native.answer('{"ticket":"a b"}');
  assert.equal(ahead.pump(),false);
  assert.equal(native.started[1].path,'ws');
  assert.equal(native.started[1].key,'a%20b');
  assert.ok(native.started[1].body.startsWith(pullsPrefix));
  assert.deepEqual(JSON.parse(native.started[1].body).payload,listPayload());
  // Same key as mobile/pages.jsx's default visit.
  assert.deepEqual(listPayload(undefined,null,undefined),{state:'open',involvement:'all',limit:20});
  assert.deepEqual(plan(listPayload()),{mode:'wait',key:JSON.stringify(listPayload())});
  native.answer(listReply(rows));
  assert.equal(globalThis.readerPump(),true);
  const got=take();
  assert.deepEqual(got.answer.result.entries,rows);
  assert.equal(globalThis.readerAhead,false);
  assert.equal(take(),null);
  // Kept: the visit reads nothing in front.
  assert.deepEqual(readList('pullRequests.list',listPayload()).result.entries,rows);
  assert.deepEqual(native.front,[]);
  // Once per sign-in: not again after it landed.
  assert.equal(warm(),false);
  assert.equal(native.started.length,2);
});

test('a visit before the read lands is handed the same read, and one after it takes the answer',t=>{
  t.after(cleanUp);
  const native=signIn();
  warm();
  const key=JSON.stringify(listPayload());
  assert.deepEqual(plan(listPayload()),{mode:'wait',key});
  assert.ok(reading(listPayload()));
  land(native,listReply(rows,[{message:'One repository failed'}]));
  // Landed before the visit asked: the visit gets it (partial lists are not kept).
  const way=plan(listPayload());
  assert.equal(way.mode,'answer');
  assert.equal(way.answer.result.errors[0].message,'One repository failed');
  assert.equal(direct.heldList('pullRequests.list',listPayload()),null);
  assert.equal(native.started.length,2);
  // Another list is read in the background too, replacing one under way.
  assert.deepEqual(plan(listPayload()),{mode:'wait',key});
  assert.deepEqual(plan(listPayload('closed')),{mode:'wait',key:JSON.stringify(listPayload('closed'))});
  assert.equal(native.dropped,1);
  assert.equal(reading(listPayload()),false);
  assert.deepEqual(native.front,[]);
});

test('a failed read in the background never signs out, says why and is read again in the background',t=>{
  t.after(cleanUp);
  // A refused ticket: minted again in front (call(): renews or signs out),
  // the list itself still goes in the background.
  {
    const native=signIn();
    warm();
    native.answer('401');
    assert.equal(ahead.pump(),false);
    assert.deepEqual(native.front.map(r=>r.path),[ticketPath]);
    assert.equal(native.job.path,'ws');
    assert.equal(native.job.key,'front');
    native.answer(listReply(rows));
    assert.deepEqual(take().answer.result.entries,rows);
    assert.equal(paired(),true);
    cleanUp();
  }
  for(const [raw,why] of [['401','T3 request failed (401).'],['401:dpop:replay','T3 refused this console\'s proof. Try again.']]){
    const native=signIn();
    warm();
    native.answer('{"ticket":"sample"}');ahead.pump();
    native.answer(raw);
    const got=take();
    assert.equal(got.error.message,why,raw);
    assert.equal(paired(),true);
    assert.equal(native.forgot,0);
    assert.deepEqual(native.front,[]);
    assert.equal(plan(listPayload()).mode,'wait');
    assert.equal(native.front.length,0);
    cleanUp();
  }
  // Other failures say why, as a read in front would, and are not kept.
  const native=signIn();
  warm();
  land(native,'timeout');
  const got=take();
  assert.equal(got.error.message,'T3 did not answer within a minute. Try again.');
  assert.equal(got.again,undefined);
  assert.equal(paired(),true);
  assert.equal(direct.heldList('pullRequests.list',listPayload()),null);
  // A ticket T3 did not issue: says so, nothing else sent.
  cleanUp();
  const other=signIn();
  warm();
  other.answer('{}');
  assert.equal(take().error.message,'T3 did not issue a ticket.');
  assert.equal(other.started.length,1);
});

test('a session that must renew first is not warmed; a visit renews it in front and reads in the background',t=>{
  t.after(cleanUp);
  // A restored DPoP session renews before its first request (in front).
  const native=signIn('DPoP');
  assert.equal(warm(),false);
  assert.deepEqual(native.started,[]);
  assert.deepEqual(native.front,[]);
  const inFront=globalThis.directT3;
  globalThis.directT3=(path,key,body,scheme)=>path==='/oauth/token'?(native.front.push({path}),
    JSON.stringify({access_token:'renewed',token_type:'DPoP',expires_in:3600,scope})):inFront(path,key,body,scheme);
  assert.equal(plan(listPayload()).mode,'wait');
  assert.deepEqual(native.front.map(r=>r.path),['/oauth/token']);
  assert.deepEqual(native.started[0],{path:ticketPath,key:'renewed',body:'',scheme:'DPoP'});
  // No native async side (gateway or older build): everything reads in front.
  cleanUp();
  globalThis.directT3=()=>'';
  const {front}=signIn();
  delete globalThis.t3AsyncStart;
  assert.equal(warm(),false);
  assert.deepEqual(plan(listPayload()),{mode:'read'});
  assert.deepEqual(front,[]);
});

test('sign-out, a new sign-in and pull request writes drop the read; a write is still sent once',t=>{
  t.after(cleanUp);
  let native=signIn();
  warm();
  forgetSession();
  assert.equal(native.dropped,1);
  assert.equal(globalThis.readerAhead,false);
  assert.equal(take(),null);
  // A new sign-in warms again.
  native=signIn();
  assert.equal(warm(),true);
  native.answer('{"ticket":"sample"}');
  ahead.pump();
  // A write while the list is read: the list may predate it, so it is dropped.
  native.reply=()=>JSON.stringify({_tag:'Exit',requestId:'1',exit:{_tag:'Success',value:{}}});
  rpc('pullRequests.comment',{number:7,body:'hi'});
  assert.equal(native.dropped,1);
  assert.equal(take(),null);
  assert.deepEqual(native.front.filter(r=>r.path==='ws').map(r=>JSON.parse(r.body).tag),['pullRequests.comment']);
  // The dropped read's answer never shows up or gets kept, and the write
  // does not warm again (same sign-in).
  assert.equal(globalThis.t3AsyncPoll(),null);
  assert.equal(direct.heldList('pullRequests.list',listPayload()),null);
  assert.equal(warm(),false);
});

test('a kept list past its time shows at once and reads again with its own filters; Refresh joins the read',t=>{
  t.after(()=>{cleanUp();Date.now=now;});
  const now=Date.now;
  let clock=now();
  Date.now=()=>clock;
  const native=signIn();
  const closed=listPayload('closed',null,{query:'fix',filters:{author:'sample'}});
  native.reply=()=>listReply(rows);
  readList('pullRequests.list',closed);
  native.front.length=0;
  // Fresh: read in front, which is the kept copy (no request).
  assert.deepEqual(plan(closed),{mode:'read'});
  assert.deepEqual(readList('pullRequests.list',closed).result.entries,rows);
  assert.deepEqual(native.front,[]);
  clock+=300001;
  const way=plan(closed);
  assert.equal(way.mode,'stale');
  assert.deepEqual(way.answer.result.entries,rows);
  assert.equal(native.started[0].path,ticketPath);
  native.answer('{"ticket":"sample"}');
  ahead.pump();
  assert.deepEqual(JSON.parse(native.started[1].body).payload,closed);
  const newer=[{number:8,repository:'sample/one',title:'Newer'},...rows];
  native.answer(listReply(newer));
  const got=take();
  assert.equal(got.key,JSON.stringify(closed));
  assert.deepEqual(got.answer.result.entries,newer);
  assert.equal(direct.heldList('pullRequests.list',closed).stale,false);
  // Refresh while a read of the same list runs joins it (one read), in the background.
  clock+=300001;
  assert.equal(plan(closed).mode,'stale');
  assert.deepEqual(plan(closed,true),{mode:'wait',key:JSON.stringify(closed)});
  assert.equal(native.dropped,0);
  assert.equal(native.started.length,3);
  assert.equal(globalThis.readerAhead,true);
  assert.deepEqual(native.front,[]);
});
