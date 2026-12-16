// Run with node --test tests/restore_diag.test.mjs. direct.js names the step a saved
// sign-in stopped at through t3RestoreNote (opt-in builds only), always one of
// a few fixed names, never the grant. Fake grants only.
import assert from 'node:assert/strict';
import test from 'node:test';
globalThis.directT3=()=>'';
const {forgetSession,restoreSession,resumeSession}=await import('../src/direct.js');
delete globalThis.directT3;

const scope='orchestration:read orchestration:operate diagnostics:read source-control:write';
const token='fake-diag-token-7f3a';
const fixed=new Set(['parse','scope','type','key','restored']);
function setup(t,saved,ready='ok'){
  const notes=[];
  t.after(()=>{forgetSession();for(const k of ['localSession','t3Key','t3RestoreNote'])delete globalThis[k];});
  globalThis.t3RestoreNote=(...a)=>{assert.equal(a.length,1);notes.push(a[0]);};
  globalThis.t3Key=op=>op==='ready'?ready:'ok';
  globalThis.localSession=op=>op==='resume'||op==='load'?saved:op==='forget'?'ok':'';
  return notes;
}
const cases=[
  ['stay signed in restored',()=>resumeSession(),JSON.stringify({scope,token,type:'DPoP'}),'ok',null,['restored']],
  ['not JSON',()=>resumeSession(),'{'+token,'ok',/unreadable/,['parse']],
  ['permissions changed',()=>resumeSession(),JSON.stringify({scope:'other',token,type:'DPoP'}),'ok',/Permissions changed/,['scope']],
  ['no token',()=>resumeSession(),JSON.stringify({scope,type:'DPoP'}),'ok',/Permissions changed/,['scope']],
  ['no proof key',()=>resumeSession(),JSON.stringify({scope,token,type:'DPoP'}),'',/unreadable/,['key']],
  ['Bearer in the keep file',()=>resumeSession(),JSON.stringify({scope,token}),'ok',/unreadable/,['type']],
  ['local code restored',()=>restoreSession('DIAGCODE2345'),JSON.stringify({scope,token}),'ok',null,['restored']],
  ['nothing saved',()=>resumeSession(),'','ok',/unreadable/,[]],
];
for(const [name,run,saved,ready,error,want] of cases)
  test(name,t=>{
    const notes=setup(t,saved,ready);
    if(error)assert.throws(run,error);else run();
    assert.deepEqual(notes,want);
    for(const n of notes)assert.ok(fixed.has(n)&&!n.includes(token));
  });
test('a throwing or missing note changes nothing',t=>{
  setup(t,JSON.stringify({scope,token,type:'DPoP'}));
  globalThis.t3RestoreNote=()=>{throw Error('x');};
  resumeSession();
  delete globalThis.t3RestoreNote;
  resumeSession();
});
