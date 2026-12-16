// Run with node --test tests/recover.test.mjs. What the "This screen stopped
// working" screen and t3reader.log say about a drawing error (recover_note.js):
// only fixed names, never the message or anything else from the stack.
import assert from 'node:assert/strict';
import test from 'node:test';
import {describe,kinds,places,screens} from '../src/recover_note.js';

const secret='/data/secret/path thread text token-9f2c';
// The shape React's component stack takes in the app (Hermes, bundled names).
const stack=`
    at MessageBubble (address at app.hbc:1:4242)
    at RCTView (<anonymous>)
    at ThreadFeed2 (/build/app.js:9:1)
    at Feed (/build/app.js:9:1)
    at Chat (/build/app.js:9:1)
    at RCTView (<anonymous>)
    at App3 (/build/app.js:95527:49)
    at Recover (/build/app.js:95064:10)
    at Root (<anonymous>)`;

test('the innermost of the app\'s own components, without the bundler\'s number',()=>{
  assert.deepEqual(describe(TypeError(secret),stack,'chat'),{kind:'TypeError',place:'ThreadFeed',screen:'chat'});
  assert.deepEqual(describe(RangeError('x'),'\n    at Menu7 (a.js:1:1)\n    at App3 (a.js:1:1)','menu'),
    {kind:'RangeError',place:'Menu',screen:'menu'});
  assert.equal(describe(Error('x'),'\n    in Detail\n    in App','detail').place,'Detail');
});
test('anything off the lists is other or unknown',()=>{
  assert.deepEqual(describe('a thrown '+secret,'\n    at Secret9f2c (x)\n    at '+secret,secret),
    {kind:'other',place:'unknown',screen:'unknown'});
  class Custom extends Error{name='Custom'+secret;}
  assert.equal(describe(new Custom(secret),'','chat').kind,'other');
  assert.equal(describe({name:'TypeError',message:secret},'','chat').kind,'other');
  assert.deepEqual(describe(undefined,undefined,undefined),{kind:'other',place:'unknown',screen:'unknown'});
  // A name a frame only starts with is not a match.
  assert.equal(describe(Error('x'),'\n    at ChatSecret (x)','chat').place,'unknown');
  const sneaky=new Error('x');
  Object.defineProperty(sneaky,'name',{get(){throw Error(secret);}});
  assert.equal(describe(sneaky,'','chat').kind,'other');
});
test('every value it returns is a fixed name',()=>{
  const all=new Set([...kinds,'other',...places,'unknown',...screens]);
  for(const [error,s,screen] of [[TypeError(secret),stack,'chat'],[secret,secret,secret],[null,'\n  at '+secret,'pad']]){
    const found=describe(error,s,screen);
    for(const value of Object.values(found)){
      assert.ok(all.has(value),value);
    }
  }
});
test('recover_diag.h keeps the same lists',async()=>{
  const {readFileSync}=await import('node:fs');
  const header=readFileSync(new URL('../src/recover_diag.h',import.meta.url),'utf8');
  const list=name=>[...new RegExp(name+'\\[\\] = \\{([^}]*)\\}').exec(header)[1].matchAll(/"([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(list('kinds'),kinds);
  assert.deepEqual(list('places'),places);
  assert.deepEqual(list('screens'),screens);
});
