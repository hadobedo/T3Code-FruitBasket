// Run with node --test tests/direct_wait.test.mjs. What the app says when T3 never
// answers an RPC (direct.h dispatch returns "timeout"), that only the Pulls
// list gets the longer wait, and that writes are still sent once. No console
// or real grant; synthetic data, loopback only.
//
// The second test runs direct.js against the real dispatch: DIRECT_WAIT_BIN
// (default build/direct-wait-test) in its `dispatch` mode, talking to a
// loopback stand-in for T3 in a worker thread. Skipped if the binary is not
// built.
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {Worker} from 'node:worker_threads';
// direct.js decides at load whether the native transport is there.
globalThis.directT3=()=>'';
const {restoreSession,rpc,writeDirect}=await import('../src/direct.js');
delete globalThis.directT3;

const scope='orchestration:read orchestration:operate diagnostics:read source-control:write';
const minute='T3 did not answer within a minute. Try again.';
const tenSeconds='T3 did not answer within 10 seconds.';
// The leading bytes direct.h gives the minute to.
const pullsPrefix=/pullsListRequest =\s*R"\((.*?)\)"/s.exec(readFileSync(new URL('../src/direct.h',import.meta.url),'utf8'))[1];

function signIn(directT3){
  globalThis.localSession=op=>op==='load'?JSON.stringify({scope,token:'sample-token'}):'ok';
  globalThis.directT3=directT3;
  restoreSession('GGGGGGGGGGGG');
}

test('a request T3 never answers says how long it waited, and a write is sent once',t=>{
  t.after(()=>{delete globalThis.directT3;delete globalThis.localSession;});
  const sent=[];
  let reply='timeout';
  signIn((path,key,body)=>{
    if(path==='/api/auth/websocket-ticket/rpc')return '{"ticket":"sample"}';
    if(path==='ws')sent.push(body);
    return reply;
  });

  assert.throws(()=>rpc('pullRequests.list',{state:'open',involvement:'all',limit:20}),{message:minute});
  // The Pulls list payload starts with exactly what direct.h matches; others don't.
  assert.ok(sent[0].startsWith(pullsPrefix));
  assert.throws(()=>rpc('pullRequests.detail',{number:1}),{message:tenSeconds});
  assert.throws(()=>rpc('issues.list',{state:'open'}),{message:tenSeconds});
  assert.throws(()=>rpc('server.getConfig',{}),{message:tenSeconds});
  assert.ok(!sent.slice(1).some(b=>b.startsWith(pullsPrefix)));
  reply='offline';
  assert.throws(()=>rpc('pullRequests.list',{state:'open'}),{message:'Connection lost.'});
  // A write that times out is reported without "Try again".
  reply='timeout';
  assert.throws(()=>rpc('pullRequests.comment',{number:1,body:'hi'}),{message:tenSeconds});

  // An unconfirmed write stays unconfirmed and is never repeated.
  sent.length=0;
  assert.equal(writeDirect('thread:a',{type:'send',text:'hi'},'r1'),'offline');
  assert.deepEqual(sent.map(b=>JSON.parse(b).tag),['orchestration.dispatchCommand']);
});

// A loopback stand-in for T3's WebSocket: answers the upgrade, unmasks the
// request, counts it by tag, then replies after `delay` ms (writes: never).
const fixture=`
const {parentPort,workerData}=require('node:worker_threads');
const net=require('node:net'),crypto=require('node:crypto');
const seen=new Int32Array(workerData.seen);
const tags=['pullRequests.list','server.getConfig','orchestration.dispatchCommand'];
const server=net.createServer(socket=>{
  let got=Buffer.alloc(0),upgraded=false,done=false;
  socket.on('error',()=>{});
  socket.on('data',chunk=>{
    got=Buffer.concat([got,chunk]);
    if(!upgraded){
      const end=got.indexOf('\\r\\n\\r\\n');
      if(end<0)return;
      const key=/Sec-WebSocket-Key: (.*)\\r\\n/.exec(got.subarray(0,end+2).toString())[1];
      const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: '+accept+'\\r\\n\\r\\n');
      got=got.subarray(end+4);upgraded=true;
    }
    if(done||got.length<2)return;
    let n=got[1]&127,at=2;
    if(n===126){if(got.length<4)return;n=got.readUInt16BE(2);at=4;}
    if(got.length<at+4+n)return;
    done=true;
    const mask=got.subarray(at,at+4),body=Buffer.from(got.subarray(at+4,at+4+n).map((b,i)=>b^mask[i%4]));
    const tag=JSON.parse(body.toString()).tag,slot=tags.indexOf(tag);
    if(slot>=0)Atomics.add(seen,slot,1);
    if(tag==='orchestration.dispatchCommand')return;
    const reply=Buffer.from(JSON.stringify({_tag:'Exit',requestId:'1',exit:{_tag:'Success',value:{entries:[{number:7,title:'Sample'}],errors:[]}}}));
    setTimeout(()=>socket.write(Buffer.concat([Buffer.from([0x81,126,reply.length>>8,reply.length&255]),reply])),workerData.delay);
  });
});
server.listen(0,'127.0.0.1',()=>parentPort.postMessage(server.address().port));
`;

const bin=process.env.DIRECT_WAIT_BIN||new URL('../build/direct-wait-test',import.meta.url).pathname;
test('through the real dispatch, only the Pulls list outlasts the usual wait',{skip:!existsSync(bin)&&'direct-wait-test not built'},async t=>{
  // Shortened waits (the defaults are 10 s and 60 s; direct_wait_test.cpp
  // covers those): other requests 1 s, the Pulls list 4 s, T3 answers after 2 s.
  const seen=new SharedArrayBuffer(12),counts=new Int32Array(seen);
  const worker=new Worker(fixture,{eval:true,workerData:{seen,delay:2000}});
  t.after(()=>{worker.terminate();delete globalThis.directT3;delete globalThis.localSession;});
  const port=await new Promise((ok,fail)=>{worker.once('message',ok);worker.once('error',fail);});
  signIn((path,key,body,scheme)=>{
    if(path==='/api/auth/websocket-ticket/rpc')return '{"ticket":"sample"}';
    assert.equal(path,'ws');
    assert.equal(scheme,'Bearer');
    const run=spawnSync(bin,['dispatch','1','4',key,body],{env:{...process.env,T3_TEST_PORT:String(port)},encoding:'utf8',timeout:20000});
    assert.equal(run.status,0,run.stderr);
    return run.stdout;
  });

  let begin=Date.now();
  const list=rpc('pullRequests.list',{state:'open',involvement:'all',limit:20});
  assert.deepEqual(list.entries,[{number:7,title:'Sample'}]);
  assert.ok(Date.now()-begin>=1900);

  begin=Date.now();
  assert.throws(()=>rpc('server.getConfig',{}),{message:tenSeconds});
  assert.ok(Date.now()-begin<1900);

  assert.equal(writeDirect('thread:a',{type:'send',text:'hi'},'r1'),'offline');
  // Each request reached T3 exactly once.
  assert.deepEqual([...counts],[1,1,1]);
});
