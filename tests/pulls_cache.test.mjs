// Run with node --test tests/pulls_cache.test.mjs. Which Pulls lists the phone shows
// again without asking T3 (direct.js readList). Fake transport and tokens only:
// no network, console or real grant.
import assert from 'node:assert/strict';
import test from 'node:test';
// direct.js decides at load whether the native transport is there.
globalThis.directT3=()=>'';
const {forgetSession,pair,readList,restoreSession,rpc}=await import('../src/direct.js');
delete globalThis.directT3;

const scope='orchestration:read orchestration:operate diagnostics:read source-control:write';
const whole=state=>({viewers:{'github.com':'dev'},providers:[{host:'github.com'}],
  entries:[{number:42,state}],errors:[],truncated:false,nextCursors:{}});
const open={state:'open',involvement:'all',limit:20};

// A fake T3: every WebSocket request is logged by tag; answer(tag,payload) gives the exit.
function fakeT3(t,answer){
  const sent=[];
  t.after(()=>{delete globalThis.directT3;delete globalThis.localSession;forgetSession();});
  globalThis.localSession=op=>op==='load'?JSON.stringify({scope,token:'sample-token'}):'ok';
  globalThis.directT3=(path,key,body)=>{
    if(path==='/oauth/token')return JSON.stringify({access_token:'paired-token',token_type:'Bearer',scope});
    if(path==='/api/auth/websocket-ticket/rpc')return '{"ticket":"sample"}';
    if(path!=='ws')return '{}';
    const {tag,payload}=JSON.parse(body);
    sent.push(tag);
    return JSON.stringify({_tag:'Exit',requestId:'1',exit:answer(tag,payload)});
  };
  restoreSession('GGGGGGGGGGGG');
  return sent;
}
const ok=value=>({_tag:'Success',value});
const lists=sent=>sent.filter(tag=>tag==='pullRequests.list').length;

test('a whole list opens again with no request; another filter or page is its own list',t=>{
  const sent=fakeT3(t,(tag,p)=>ok(whole(p.state)));
  const first=readList('pullRequests.list',open);
  const again=readList('pullRequests.list',{...open});
  assert.equal(lists(sent),1);
  assert.deepEqual(again.result,first.result);
  assert.equal(again.fetchedAt,first.fetchedAt,'a kept list keeps the time it was read');
  readList('pullRequests.list',{...open,state:'closed'});
  readList('pullRequests.list',{...open,involvement:'authored'});
  readList('pullRequests.list',{...open,cursors:{a:'b'}});
  readList('pullRequests.list',{...open,query:'radio'});
  assert.equal(lists(sent),5,'filters, search and pages never share a kept list');
});

test('fresh (Refresh, Retry, the active tab) always reads and keeps the new answer',t=>{
  let n=0;
  const sent=fakeT3(t,()=>ok({...whole('open'),entries:[{number:++n}]}));
  readList('pullRequests.list',open);
  const refreshed=readList('pullRequests.list',open,true);
  assert.equal(lists(sent),2);
  assert.deepEqual(refreshed.result.entries,[{number:2}]);
  assert.deepEqual(readList('pullRequests.list',open).result.entries,[{number:2}]);
  assert.equal(lists(sent),2);
});

test('partial and failed answers are read again every time',t=>{
  let mode='partial';
  const sent=fakeT3(t,()=>mode==='partial'?
    ok({...whole('open'),errors:[{projectId:'q',projectTitle:'tools',message:'studio/tools could not be read.'}]}):
    mode==='typed'?{_tag:'Failure',cause:[{_tag:'Fail',error:{reason:'cli-unauthenticated',
      requirement:'Sign in to GitHub on the T3 PC.',listResult:whole('open')}}]}:
    {_tag:'Failure',cause:[{_tag:'Fail',error:{detail:'GitHub did not answer.'}}]});
  assert.equal(readList('pullRequests.list',open).result.errors.length,1);
  assert.equal(readList('pullRequests.list',open).result.errors.length,1);
  assert.equal(lists(sent),2,'a list with an unreadable repository was reused');
  mode='typed';
  assert.equal(readList('pullRequests.list',open).failed,'Sign in to GitHub on the T3 PC.');
  readList('pullRequests.list',open);
  assert.equal(lists(sent),4,'a failed list with rows was reused');
  mode='plain';
  assert.throws(()=>readList('pullRequests.list',open),/GitHub did not answer/);
  assert.equal(lists(sent),5);
});

test('a failed refresh drops the kept list instead of showing it later',t=>{
  let fail=false;
  const sent=fakeT3(t,()=>fail?{_tag:'Failure',cause:[{_tag:'Fail',error:{detail:'GitHub did not answer.'}}]}:ok(whole('open')));
  readList('pullRequests.list',open);
  fail=true;
  assert.throws(()=>readList('pullRequests.list',open,true));
  fail=false;
  readList('pullRequests.list',open);
  assert.equal(lists(sent),3);
});

test('kept lists last five minutes',t=>{
  const sent=fakeT3(t,()=>ok(whole('open')));
  const realNow=Date.now;
  let now=realNow();
  t.after(()=>{Date.now=realNow;});
  Date.now=()=>now;
  readList('pullRequests.list',open);
  now+=299000;
  readList('pullRequests.list',open);
  assert.equal(lists(sent),1);
  now+=2000;
  readList('pullRequests.list',open);
  assert.equal(lists(sent),2,'a list older than five minutes was shown');
});

test('sign-in changes and sign-out forget every kept list',t=>{
  const sent=fakeT3(t,()=>ok(whole('open')));
  readList('pullRequests.list',open);
  pair('AAAAAAAAAAAA');
  readList('pullRequests.list',open);
  assert.equal(lists(sent),2,'a new pairing saw the previous sign-in\'s list');
  restoreSession('GGGGGGGGGGGG');
  readList('pullRequests.list',open);
  assert.equal(lists(sent),3,'a restored sign-in saw the previous one\'s list');
  forgetSession();
  restoreSession('GGGGGGGGGGGG');
  readList('pullRequests.list',open);
  assert.equal(lists(sent),4,'sign-out kept a list');
});

test('a revoked session forgets kept lists',t=>{
  let revoked=false;
  const sent=fakeT3(t,()=>ok(whole('open')));
  const transport=globalThis.directT3;
  globalThis.directT3=(path,...rest)=>revoked&&path!=='/oauth/token'?'401':transport(path,...rest);
  readList('pullRequests.list',open);
  revoked=true;
  assert.throws(()=>readList('pullRequests.list',open,true),/expired or revoked/);
  revoked=false;
  restoreSession('GGGGGGGGGGGG');
  readList('pullRequests.list',open);
  assert.equal(lists(sent),2);
});

test('any pull request write forgets kept lists, even with no reply; reads keep them',t=>{
  let lose=false;
  const sent=fakeT3(t,(tag,p)=>lose&&tag!=='pullRequests.list'?{_tag:'Failure',cause:[]}:ok(whole(p.state||'open')));
  readList('pullRequests.list',open);
  for(const tag of ['pullRequests.detail','pullRequests.activity','issues.list','server.getConfig'])rpc(tag,{});
  readList('pullRequests.list',open);
  assert.equal(lists(sent),1,'a read dropped the kept list');
  let reads=1;
  for(const tag of ['pullRequests.comment','pullRequests.submitReview','pullRequests.replyToThread',
    'pullRequests.runAction','pullRequests.invalidate']){
    lose=!lose;
    try{rpc(tag,{});}catch{}
    readList('pullRequests.list',open);
    assert.equal(lists(sent),++reads,tag+' kept a list');
  }
});

test('Issues lists are never kept',t=>{
  const sent=fakeT3(t,()=>ok({trackers:[],entries:[],errors:[],nextCursors:{}}));
  readList('issues.list',open);
  readList('issues.list',open);
  assert.equal(sent.filter(tag=>tag==='issues.list').length,2);
});

test('at most twelve lists are kept, oldest dropped first',t=>{
  const sent=fakeT3(t,(tag,p)=>ok(whole(p.state)));
  for(let i=0;i<13;i++)readList('pullRequests.list',{...open,query:'q'+i});
  readList('pullRequests.list',{...open,query:'q12'});
  readList('pullRequests.list',{...open,query:'q1'});
  assert.equal(lists(sent),13);
  readList('pullRequests.list',{...open,query:'q0'});
  assert.equal(lists(sent),14);
});
