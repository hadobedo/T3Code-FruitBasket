// Run with node --test tests/session.test.mjs. Which T3 replies end a remembered
// sign-in. No network, console or real grant.
import assert from 'node:assert/strict';
import test from 'node:test';
// direct.js decides at load whether the native transport is there.
globalThis.directT3=()=>'';
const {canKeep,forgetSession,keepSession,keptSession,pair,paired,readDirect,restoreSession,resumeSession,rpc,sessionMode,writeDirect}=
  await import('../src/direct.js');
delete globalThis.directT3;

const scope='orchestration:read orchestration:operate diagnostics:read source-control:write';
test('only T3 refusing the grant forgets this console',t=>{
  const ops=[];
  let reply='';
  t.after(()=>{delete globalThis.directT3;delete globalThis.localSession;});
  globalThis.localSession=op=>{
    ops.push(op);
    return op==='load'?JSON.stringify({scope,token:'sample-token'}):'ok';
  };
  globalThis.directT3=path=>path==='/oauth/token'||path==='ws'?reply:
    path==='/api/auth/websocket-ticket/rpc'?'{"ticket":"sample"}':reply;

  for(reply of ['401','400']){
    assert.throws(()=>pair('AAAAAAAAAAAA'),/Pairing code not accepted/);
  }
  assert.ok(!ops.includes('forget'),'a mistyped pairing code keeps the saved sign-in');

  restoreSession('GGGGGGGGGGGG');
  assert.ok(paired());
  reply='401';
  assert.throws(()=>rpc('server.getConfig',{}),/401/);
  for(reply of ['offline','503','403']){
    assert.throws(()=>readDirect('',''));
  }
  assert.ok(paired()&&!ops.includes('forget'),'offline, server errors and a refused ticket keep it');

  reply='401';
  assert.throws(()=>readDirect('',''),/expired or revoked/);
  assert.ok(!paired()&&ops.includes('forget'),'a refused grant forgets it');
});

// Stay signed in (DPoP). Replies are the strings native direct.h returns,
// as signin_fixture_test.cpp sees them from the upstream-checked fixture.
// Fake tokens only.
function fakeT3(t){
  const calls=[],ops=[],keys=[];
  const replies={};
  let kept='';
  t.after(()=>{delete globalThis.directT3;delete globalThis.localSession;delete globalThis.t3Key;});
  globalThis.t3Key=op=>{keys.push(op);return op==='new'||op==='drop'||op==='ready'?'ok':'';};
  globalThis.localSession=(op,a,b)=>{
    ops.push([op,a,b]);
    if(op==='keep'){kept=a;return b==='DPoP'?'ok':'';}
    if(op==='resume')return kept;
    if(op==='kept')return kept?'ok':'';
    if(op==='forget'){kept='';return 'ok';}
    return '';
  };
  globalThis.directT3=(path,key,body,scheme)=>{
    calls.push({path,key,body,scheme});
    const renewal=path==='/oauth/token'&&body.includes('subject_token_type=urn:ietf:params:oauth:token-type:access_token');
    const r=replies[renewal?'renew':path==='/oauth/token'?'pair':path.startsWith('/api/orchestration/shell')?'shell':path];
    return typeof r==='function'?r({path,key,body,scheme}):r;
  };
  return {calls,ops,keys,replies,kept:()=>kept};
}
const grant=(token,type='DPoP',expires=3600)=>JSON.stringify({access_token:token,issued_token_type:'urn:ietf:params:oauth:token-type:access_token',token_type:type,expires_in:expires,scope});
const shellReply='{"projects":[],"threads":[]}';

test('pairs with this device key and stays signed in only when asked',t=>{
  const {calls,ops,keys,replies,kept}=fakeT3(t);
  forgetSession();
  replies.pair=grant('fake-dpop-1');
  replies.shell=shellReply;
  pair('AAAAAAAAAAAA');
  assert.equal(calls.at(-1).scheme,'DPoP');
  assert.ok(keys.includes('new')&&canKeep());
  assert.ok(!ops.some(([op])=>op==='keep'||op==='save'),'nothing is saved before the user opts in');
  readDirect('','');
  assert.equal(calls.at(-1).scheme,'DPoP');
  assert.equal(calls.at(-1).key,'fake-dpop-1');
  keepSession();
  const saved=JSON.parse(kept());
  assert.deepEqual(saved,{scope,token:'fake-dpop-1',type:'DPoP'});
  assert.equal(sessionMode(),'kept');
});

test('older T3 issues Bearer: no stay signed in, key dropped',t=>{
  const {ops,keys,replies}=fakeT3(t);
  forgetSession();
  replies.pair=grant('fake-bearer','Bearer');
  pair('AAAAAAAAAAAA');
  assert.ok(paired()&&!canKeep()&&keys.at(-1)==='drop');
  assert.throws(()=>keepSession(),/cannot stay signed in/);
  assert.ok(!ops.some(([op])=>op==='keep'),'a Bearer token is never kept without a code');
});

test('a kept sign-in resumes without a code and renews first',t=>{
  const {calls,ops,replies,kept}=fakeT3(t);
  forgetSession();
  globalThis.localSession('keep',JSON.stringify({scope,token:'fake-old',type:'DPoP'}),'DPoP');
  assert.equal(keptSession(),'ok');
  resumeSession();
  assert.ok(paired()&&sessionMode()==='kept');
  replies.renew='offline';
  replies.shell=shellReply;
  assert.throws(()=>readDirect('',''),/Connection lost/);
  assert.ok(paired()&&kept(),'offline keeps the sign-in');
  replies.renew='503';
  assert.throws(()=>readDirect('',''),/503/);
  replies.renew='401:dpop:time_window';
  assert.throws(()=>readDirect('',''),/date and time/);
  assert.ok(paired()&&kept(),'a refused proof is not a revoked session');
  replies.renew=grant('fake-new');
  readDirect('','');
  const renewal=calls.filter(c=>c.path==='/oauth/token').at(-1);
  assert.equal(renewal.scheme,'DPoP');
  assert.match(renewal.body,/subject_token=fake-old/);
  assert.ok(!/scope=/.test(renewal.body),'renewal asks for no scope');
  assert.equal(calls.at(-1).key,'fake-new');
  assert.equal(JSON.parse(kept()).token,'fake-new','the renewed token is kept');
  assert.ok(!ops.some(([op])=>op==='load'),'never opens the local-code vault');
});

test('an early 401 renews once; a refused renewal forgets everything',t=>{
  const {calls,keys,replies,kept}=fakeT3(t);
  forgetSession();
  replies.pair=grant('fake-a');
  pair('AAAAAAAAAAAA');
  keepSession();
  let n=0;
  replies.shell=()=>n++?shellReply:'401';
  replies.renew=grant('fake-b');
  readDirect('','');
  assert.deepEqual(calls.filter(c=>c.path.startsWith('/api/orchestration/shell')).map(c=>c.key),['fake-a','fake-b']);
  replies.shell='401';
  replies.renew='401';
  assert.throws(()=>readDirect('',''),/expired or revoked/);
  assert.ok(!paired()&&!kept()&&keys.at(-1)==='drop','revoked: token, key and saved file are gone');
});

test('writes are never repeated after a lost reply',t=>{
  const {calls,replies}=fakeT3(t);
  forgetSession();
  replies.pair=grant('fake-w');
  pair('AAAAAAAAAAAA');
  let minted=0;
  replies['/api/auth/websocket-ticket/rpc']=()=>minted++?'{"ticket":"fake-ticket"}':'401';
  replies.renew=grant('fake-w2');
  replies.ws='offline';
  const before=calls.length;
  assert.equal(writeDirect('thread:1',{type:'send',text:'hi'},'r1'),'offline');
  const sent=calls.slice(before);
  assert.equal(sent.filter(c=>c.path==='ws').length,1);
  assert.equal(sent.find(c=>c.path==='ws').scheme,'DPoP');
  assert.ok(paired());
});

test('local-code vault keeps working, with or without a key',t=>{
  const {replies}=fakeT3(t);
  forgetSession();
  globalThis.localSession=op=>op==='load'?JSON.stringify({scope,token:'fake-legacy'}):'ok';
  restoreSession('GGGGGGGGGGGG');
  assert.ok(paired()&&!canKeep());
  replies.shell=shellReply;
  globalThis.directT3=(path,key,body,scheme)=>{assert.equal(scheme,'Bearer');assert.ok(path!=='/oauth/token');return shellReply;};
  readDirect('','');
  globalThis.localSession=op=>op==='load'?JSON.stringify({scope,token:'fake-dpop',type:'DPoP'}):'ok';
  globalThis.t3Key=()=>'';
  assert.throws(()=>restoreSession('GGGGGGGGGGGG'),/unreadable/);
});

test('Chats looks up the machine once per session when the shell omits it',t=>{
  const {calls,replies}=fakeT3(t);
  forgetSession();
  replies.pair=grant('fake-device');
  replies.shell=shellReply;
  replies['/api/auth/websocket-ticket/rpc']='{"ticket":"sample"}';
  for(const label of ['studio-pc','other-pc']){
    pair('AAAAAAAAAAAA');
    replies.ws=JSON.stringify({_tag:'Exit',requestId:'1',exit:{_tag:'Success',value:{environment:{label}}}});
    for(let i=0;i<2;i++)assert.equal(readDirect('','').environment.label,label);
    forgetSession();
  }
  assert.deepEqual(calls.filter(c=>c.path==='ws').map(c=>JSON.parse(c.body).tag),['server.getConfig','server.getConfig']);
});
