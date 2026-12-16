// Pulls reads in the background, off the renderer (native async.h, DIRECT
// builds only): every Pulls list (the default open one once after Chats
// shows, filters, searches, pages, Refresh) and opening a pull request (its
// detail, after an invalidate on Refresh). One read at a time, each request
// in two native steps: the WebSocket ticket, then the request itself. The
// newest read the user asks for replaces one under way (never two at once);
// asking for the same one again joins it.
//
// Nothing here blocks a frame for the slow part. Only short requests run in
// front: renewing a session about to run out, and minting a ticket again
// after T3 refused one minted here (both as direct.js call(): one renewal,
// and T3 refusing the session itself signs out). Nothing is repeated after
// it was sent: a failed read says why, a write (the invalidate) is sent once.
//
// The adapter (adapter.h) calls readerPump on idle frames while readerAhead
// is true, and runs a frame with 'async' once it answers true; reader.jsx
// pumps on every key too. take() hands each finished read over once.
import {backgroundAuth,sessionAuth,frontTicket,ticketOf,forgetLists,heldList,onForgetLists,paired,requestBody,settleList,settleRpc} from './direct.js';

const listTag='pullRequests.list', ticketPath='/api/auth/websocket-ticket/rpc';
// How long a read may wait for the native side to take it (its workers still
// ending), then the caller reads in front instead ('again').
const queueFor=15000, sendFor=3000;
// What a list asks T3 for: mobile/pages.jsx's listing() and the reads here
// build it the same way, so the same list is the same key.
export function listPayload(state='open',cursors,options={}){
  return {state,involvement:'all',...options,limit:20,...(cursors?{cursors}:{})};
}
export const listKey=payload=>JSON.stringify(payload);
export const detailKey=(ref,refresh=false)=>'detail:'+JSON.stringify(ref)+(refresh?':refresh':'');

// job: {key,kind:'list'|'detail',steps:[{tag,payload,write?}],at,
//       step:'queued'|'ticket'|'ready'|'ws',since,ticket,scheme,wrote,next}
// A write step (the invalidate) is never dropped for a newer read: that read
// waits in next and replaces the rest of the job once the write answered.
// landed: finished reads, oldest first: {key,kind,wrote,answer} or
//   {key,kind,wrote,error,signedOut?} or {key,kind,wrote,again} (read it in
//   front: the native side never took it).
let job=null, landed=[], warmed=false;
const native=()=>typeof globalThis.t3AsyncStart==='function'&&typeof globalThis.t3AsyncPoll==='function';
const flag=()=>{globalThis.readerAhead=!!(job||landed.length);};
flag();

const writing=()=>!!job?.steps[job.at].write;
function fresh(spec){
  return {...spec,at:0,step:'queued',since:Date.now(),ticket:null,scheme:'',wrote:false,next:null};
}
function stop(){
  if(job&&job.step!=='queued'&&job.step!=='ready')try{globalThis.t3AsyncDrop?.();}catch{}
  job=null;flag();
}
// A sign-in change forgets everything and allows one more warm-up; a write
// drops a read that may have started before it (never kept, never shown).
// (Another write keeps an invalidate under way: it is a write too.)
onForgetLists(why=>{
  if(why!=='write'||!writing())stop();
  landed=[];flag();
  if(why!=='write')warmed=false;
});

// The job's end. mine: the job it was, which a sign-out may already have
// dropped. A read waiting behind it (next) starts now instead; its own
// outcome is only this one's when the session ended.
function finish(mine,outcome){
  if(job===mine)job=null;
  const {next}=mine;
  if(next&&!outcome.signedOut){
    if(!job){job=fresh(next);flag();startTicket();}
    return;
  }
  landed.push({key:(next||mine).key,kind:(next||mine).kind,wrote:mine.wrote,...outcome});
  flag();
}
function failed(mine,error){finish(mine,{error,signedOut:!paired()});}
function launch(path,key,body){
  try{return globalThis.t3AsyncStart(path,key,body,job.scheme)===true;}catch{return false;}
}
function startTicket(){
  const mine=job;
  let auth;
  try{auth=backgroundAuth()||sessionAuth();}
  catch(error){failed(mine,error);return;}
  if(!auth){failed(mine,Error('Pair this phone first.'));return;}
  job.scheme=auth.scheme;
  if(launch(ticketPath,auth.token,'')){job.step='ticket';return;}
  if(Date.now()-job.since>queueFor)finish(mine,{again:true});
}
function startSend(){
  const step=job.steps[job.at];
  if(launch('ws',encodeURIComponent(job.ticket),requestBody(step.tag,step.payload))){
    job.step='ws';job.ticket=null;
    if(step.write)job.wrote=true;
    return;
  }
  // (A native side that never takes this request: read it in front.)
  if(Date.now()-job.since>sendFor)finish(job,{again:true});
}
function advance(){
  if(job.step==='queued'){startTicket();return;}
  if(job.step==='ready'){startSend();return;}
  let raw;
  try{raw=globalThis.t3AsyncPoll();}catch{raw='offline';}
  if(raw==null)return;
  const mine=job;
  if(job.step==='ticket'){
    let ticket;
    // T3 refused the ticket: mint it in front, which renews once or ends a
    // refused session, then send the request in the background as before.
    try{ticket=/^401/.test(raw)?frontTicket().ticket:ticketOf(raw);}
    catch(error){failed(mine,error);return;}
    if(job!==mine)return;
    Object.assign(job,{ticket,step:'ready',since:Date.now()});
    startSend();
    return;
  }
  const {tag,payload}=job.steps[job.at];
  try{
    if(tag===listTag){finish(mine,{answer:settleList(tag,payload,raw)});return;}
    const value=settleRpc(tag,raw);
    if(job.at+1<job.steps.length&&!job.next){
      Object.assign(job,{at:job.at+1,step:'queued',since:Date.now()});
      startTicket();
      return;
    }
    finish(mine,{answer:value});
  }catch(error){finish(mine,{error});}
}
// Advances the read one step if its native part answered. True while a
// finished read waits for take().
export function pump(){
  if(job)advance();
  return landed.length>0;
}
globalThis.readerPump=()=>{try{return pump();}catch{return false;}};
export function take(){
  pump();
  const result=landed.shift()||null;
  flag();
  return result;
}
// Under way (or waiting behind a write), or landed and not taken yet.
const current=key=>job?.key===key||job?.next?.key===key;
export const pending=key=>!!key&&(current(key)||landed.some(o=>o.key===key));
export const reading=payload=>!!job&&job.key===listKey(payload);

// Starts a read (replacing any other) or joins the same one. False when it
// cannot run in the background at all (no native side, signed out).
function begin(key,kind,steps){
  if(current(key))return true;
  if(!native()||!paired())return false;
  landed=landed.filter(o=>o.key!==key);
  if(writing()){job.next={key,kind,steps};flag();return true;}
  stop();
  job=fresh({key,kind,steps});
  flag();
  startTicket();
  return true;
}

// Once per sign-in, after Chats shows: the list Pulls opens on first. Not
// when it is kept fresh, when a read is under way or the session needs
// renewing first (then the next Chats tries again).
export function warm(){
  if(warmed||job||landed.length)return false;
  const payload=listPayload();
  const held=heldList(listTag,payload);
  if(held&&!held.stale){warmed=true;return false;}
  if(!native()||!backgroundAuth())return false;
  begin(listKey(payload),'list',[{tag:listTag,payload}]);
  warmed=true;
  return true;
}

// How a Pulls visit gets its list (fresh: Refresh, Retry, the active tab):
//  'wait'   read in the background (under way or started now): show Loading,
//           or keep the rows on screen while refreshing, keep keys working,
//           and take() it when it lands.
//  'answer' it landed before the visit: show it.
//  'stale'  a kept list past its time: show it (answer) while it reads again.
//  'read'   read it in front (readList: a fresh kept list shows at once, and
//           builds without the native side read everything there).
export function plan(payload,fresh=false){
  const key=listKey(payload), steps=[{tag:listTag,payload}];
  if(fresh){
    // Never an answer that landed before this ask; one under way is joined.
    landed=landed.filter(o=>o.key!==key);flag();
    return begin(key,'list',steps)?{mode:'wait',key}:{mode:'read'};
  }
  const at=landed.findIndex(o=>o.key===key);
  if(at>=0){
    const [{answer}]=landed.splice(at,1);
    flag();
    if(answer)return {mode:'answer',key,answer};
    // (It failed: read it again.)
  }
  const held=heldList(listTag,payload);
  if(held&&!held.stale)return {mode:'read'};
  if(!begin(key,'list',steps))return {mode:'read'};
  return held?{mode:'stale',key,answer:held}:{mode:'wait',key};
}

// Opening a pull request (refresh: Refresh, or after a write, which asks T3
// to read it again first). 'wait' with its key, or 'read' (in front). An
// open joins a refresh of the same one under way.
export function openDetail(ref,refresh=false){
  const key=detailKey(ref,refresh), again=detailKey(ref,true);
  if(current(key))return {mode:'wait',key};
  if(!refresh&&job?.key===again&&!job.next)return {mode:'wait',key:again};
  if(!native()||!paired())return {mode:'read'};
  // As rpc() before any write: the invalidate may land even if its reply is lost.
  if(refresh)forgetLists('write');
  const steps=[...(refresh?[{tag:'pullRequests.invalidate',payload:{reference:ref},write:true}]:[]),
    {tag:'pullRequests.detail',payload:ref}];
  begin(key,'detail',steps);
  return {mode:'wait',key};
}
