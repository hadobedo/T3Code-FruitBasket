import {modelOptions} from './models.js';

// Only loaded as a transport when the renderer is built with DIRECT=1.
export const direct = typeof globalThis.directT3 === 'function';
// scheme 'DPoP': T3 bound the session to this device's proof key (native,
// lan_proof.h) and renews it; the token lives an hour. 'Bearer': older T3.
let token = '', scheme = 'Bearer', expiresAt = 0, kept = false;
// Renew this long before the token runs out, as upstream does
// (DPOP_ACCESS_TOKEN_REFRESH_SKEW_MS).
const refreshSkew = 60000;
const exchange = 'grant_type=urn:ietf:params:oauth:grant-type:token-exchange'+
  '&requested_token_type=urn:ietf:params:oauth:token-type:access_token';
const scope = 'orchestration:read orchestration:operate diagnostics:read source-control:write'+
  (globalThis.workspaceAccess?' filesystem:read terminal:read terminal:operate':'');
const shell = '/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1';
const tools = {command_execution:'Command',file_change:'Edited file',file_search:'File search',
  web_search:'Web search',dynamic_tool:'Tool',subagent:'Subagent',approval_request:'Approval'};
export function paired(){return !!token;}
const sameScope=s=>typeof s==='string'&&s.split(' ').sort().join(' ')===scope.split(' ').sort().join(' ');
// '401:dpop:<reason>': T3 refused a proof (clock, replay), not the session.
function message(raw){
  return raw==='offline'?'Connection lost.':raw==='timeout'?'T3 is taking too long to answer. Try again.':raw==='413'?'Page too large.':
    raw==='401:dpop:time_window'?'T3 refused the time. Check the PS5 date and time.':
    /^401:dpop:/.test(raw)?'T3 refused this console\'s proof. Try again.':
    'T3 request failed ('+(/^\d+$/.test(raw)?raw:'invalid response')+').';
}
function parse(raw){
  if(!raw||raw[0]!=='{')throw Error(message(raw));
  try{return JSON.parse(raw);}catch{throw Error('Invalid response.');}
}
function revoked(){
  forgetSession();
  return Error('Sign-in expired or revoked. Pair again.');
}
function adopt(grant){
  token=grant.access_token;
  scheme=grant.token_type==='DPoP'?'DPoP':'Bearer';
  expiresAt=Date.now()+Math.max(0,Number(grant.expires_in)||0)*1000;
}
const grantJson=()=>JSON.stringify({scope,token,type:scheme});
// Trades the DPoP token for a fresh one on the same session, as the official
// client does. T3 still renews the old token if this reply is lost, so a
// later try is safe. A plain 401 means the session was revoked or ran out.
function renew(){
  const raw=globalThis.directT3('/oauth/token','',exchange+
    '&subject_token_type=urn:ietf:params:oauth:token-type:access_token&subject_token='+encodeURIComponent(token),'DPoP');
  if(raw==='401')throw revoked();
  const grant=parse(raw);
  if(grant.token_type!=='DPoP'||typeof grant.access_token!=='string'||!grant.access_token||!sameScope(grant.scope))
    throw revoked();
  adopt(grant);
  // The old token keeps renewing, so a failed write here loses nothing.
  if(kept)globalThis.localSession?.('keep',grantJson(),'DPoP');
}
// Only T3 refusing the session itself ends the sign-in. A refused pairing
// code, a refused WebSocket ticket or proof, other statuses and lost
// connections keep both the session in memory and any saved copy.
// call() only carries requests without side effects (reads and ticket mints),
// so one renewal and one repeat after a 401 is safe. Writes go over the
// WebSocket and are never repeated.
function call(path,body=''){
  if(scheme==='DPoP'&&Date.now()>=expiresAt-refreshSkew)renew();
  let raw=globalThis.directT3(path,token,body,scheme);
  if(raw==='401'&&scheme==='DPoP'){
    renew();
    raw=globalThis.directT3(path,token,body,scheme);
  }
  if(raw==='401')throw revoked();
  return parse(raw);
}
// ahead.js: this session for a read in the background, or null when there is
// none or it must be renewed first (renewal only runs in call(), in front).
export function backgroundAuth(){
  return token&&!(scheme==='DPoP'&&Date.now()>=expiresAt-refreshSkew)?{token,scheme}:null;
}
// ahead.js, for a read the user waits on: the same, renewed first in front
// when it is about to run out (one short token request, as call() would).
// Null when signed out; throws (and signs out) when T3 refuses the session.
export function sessionAuth(){
  if(!token)return null;
  if(scheme==='DPoP'&&Date.now()>=expiresAt-refreshSkew)renew();
  return {token,scheme};
}
// ahead.js: a WebSocket ticket minted in front after T3 refused one minted
// in the background. call() renews once and ends a refused session.
export function frontTicket(){
  const ticket=call('/api/auth/websocket-ticket/rpc').ticket;
  if(typeof ticket!=='string'||!ticket)throw Error('T3 did not issue a ticket.');
  return {ticket,scheme};
}
// ahead.js: the ticket in a reply minted in the background, or why not.
export function ticketOf(raw){
  const ticket=parse(raw).ticket;
  if(typeof ticket!=='string'||!ticket)throw Error('T3 did not issue a ticket.');
  return ticket;
}
export function pair(code){
  if(!/^[A-Z2-9]{12}$/.test(code))throw Error('Expected 12 characters.');
  // A fresh device key for every pairing. T3 versions that renew sessions
  // bind the new one to it; older ones ignore the proof and issue Bearer.
  const keyed=globalThis.t3Key?.('new')==='ok';
  const raw=globalThis.directT3('/oauth/token','',exchange+
    '&subject_token_type=urn:t3:params:oauth:token-type:environment-bootstrap&subject_token='+code+
    '&client_label=FruitBasket+PS5+LAN&scope='+encodeURIComponent(scope),keyed?'DPoP':'Bearer');
  if(raw==='401:dpop:time_window')throw Error(message(raw));
  if(raw==='400'||raw==='401'||/^401:dpop:/.test(raw))throw Error('Pairing code not accepted.');
  const grant=parse(raw);
  if(!['Bearer',...(keyed?['DPoP']:[])].includes(grant.token_type)||typeof grant.access_token!=='string'||!grant.access_token||
     !sameScope(grant.scope))
    throw Error(globalThis.workspaceAccess?'Check file and terminal permissions.':'Select View environment, Operate tasks, View diagnostics and Change source control.');
  adopt(grant);
  kept=false;
  forgetLists();
  if(scheme!=='DPoP')globalThis.t3Key?.('drop');
}
function approvals(p,visible){
  const prompts=new Map();
  for(const item of [...visible.map(v=>v.item),...(p.turnItems||[])]){
    if(item?.type==='approval_request')prompts.set(item.requestId,item);
  }
  const results=[];
  for(const r of p.runtimeRequests||[]){
    const item=prompts.get(r.id);
    if(!item||r.status!=='pending'||r.responseCapability?.type!=='live'||item.requestKind!==r.kind||
       !['command','file-read','file-change'].includes(r.kind)||!item.prompt?.trim()||item.pushHooks)continue;
    const fields=[item.appName,item.title,item.prompt,item.reason,item.fullAccessOverride];
    if(item.options&&!['accept','decline'].every(d=>item.options.some(o=>o.decision===d)))continue;
    for(const o of item.options||[])if(['accept','decline'].includes(o.decision))fields.push(o.label,o.warning);
    const detail=Array.from(new Set(fields.filter(Boolean))).join('\n');
    if(detail.length>4000||/[^ -~\n]/.test(detail))continue;
    results.push({approvalId:JSON.stringify([r.id,r.createdAt,r.kind,detail]),requestId:r.id,title:'Approve '+r.kind+'?',detail});
  }
  return results;
}
export function snapshot(data){
  const p=data.projection||data, visible=p.visibleTurnItems||p.items;
  if(!Array.isArray(visible))throw Error('Unknown T3 conversation format.');
  const messages=new Map((p.messages||[]).map(m=>[m.id,m]));
  const rows=[];
  for(const {item:m} of visible){
    const time=m.startedAt||m.updatedAt||'';
    if(Object.prototype.hasOwnProperty.call(tools,m.type)){
      let text=tools[m.type];
      if(m.type==='command_execution'&&m.exitCode!=null)text+=' (exit '+m.exitCode+')';
      if(m.type==='file_change'&&m.additions!=null&&m.deletions!=null)text+=' +'+m.additions+' -'+m.deletions;
      if(m.deferredWork)text=m.deferredWork.itemCount+' work items';
      const title=m.toolName||m.fileName||m.title;
      if(title&&title!==text)text+=' - '+title;
      rows.push({author:'Tool',text,time,status:m.status});
    }else if(m.type==='assistant_message'||m.type==='user_message'){
      const original=messages.get(m.messageId);
      if(m.workflowScript||original?.workflowScript)continue;
      const text=m.text||original?.text||'';
      const attachments=(m.attachments??original?.attachments??[])
        .filter(a=>a.id&&(a.type==='image'||a.type==='file'))
        .map(({id,name,mimeType,sizeBytes})=>({type:/^image\//i.test(mimeType)?'image':'file',id,name,mimeType,sizeBytes}));
      if(text||m.streaming||attachments.length)
        rows.push({author:m.type==='user_message'?'You':'Assistant',text,time,streaming:m.streaming,attachments});
    }
  }
  const runs=p.runs||[];
  const checkpoint=(p.checkpoints||[]).reduce((last,c)=>
    c.status==='ready'&&c.appRunOrdinal>last?c.appRunOrdinal:last,0);
  return {rows,checkpoint,worktreePath:p.thread?.worktreePath,modelSelection:p.thread?.modelSelection,approvals:approvals(p,visible),cursor:data.historyCursor||data.nextCursor,status:runs[runs.length-1]?.status};
}
let machineLabel;
let nextChats=0;
export function stopChats(){
  globalThis.t3Chats?.();
  nextChats=0;
}
export function pollChats(){
  if(!globalThis.t3Chats||Date.now()<nextChats)return null;
  nextChats=Date.now()+2500;
  const auth=sessionAuth();
  if(!auth)return null;
  const raw=globalThis.t3Chats(auth.token,auth.scheme);
  if(raw==null)return null;
  const data=parse(raw);
  if(!data.environment?.name&&!data.environment?.label&&machineLabel)data.environment={label:machineLabel};
  return data;
}
export function readDirect(id,cursor){
  if(!token)throw Error('Pair this phone first.');
  if(!id){
    const data=call(shell);
    if(!data.environment?.name && !data.environment?.label){
      if(!machineLabel)try{
        const config=rpc('server.getConfig',{});
        machineLabel=config.environment?.label||config.hostname;
      }catch(error){if(!paired())throw error;}
      if(machineLabel)data.environment={label:machineLabel};
    }
    return data;
  }
  if(id==='.'||id==='..'||id.length>512||cursor.length>4096)throw Error('Invalid thread.');
  const url='/api/orchestration/threads/'+encodeURIComponent(id)+(cursor?
    '/history?cursor='+encodeURIComponent(cursor)+'&view=conversation':'/bounded?deferWork=1&pruneOffWindowMessages=1');
  return {...snapshot(call(url)),canWrite:!cursor};
}
function request(tag,payload){
  const ticket=call('/api/auth/websocket-ticket/rpc').ticket;
  if(!ticket)throw Error('T3 did not issue a ticket.');
  // A refused ticket or upgrade proof is not a revoked session.
  // direct.h matches these leading bytes to give the Pulls list a minute.
  return exitOf(tag,globalThis.directT3('ws',encodeURIComponent(ticket),requestBody(tag,payload),scheme));
}
export const requestBody=(tag,payload)=>JSON.stringify({_tag:'Request',id:'1',tag,headers:[],payload});
// What dispatch answered, as request() reads it (ahead.js reads its own here too).
function exitOf(tag,raw){
  // dispatch sent the request and T3 sent nothing back in time. Only reads
  // invite a retry: a write may have happened (writes are never repeated).
  if(raw==='timeout')throw Error(tag==='pullRequests.list'?'T3 did not answer within a minute. Try again.':
    'T3 did not answer within 10 seconds.');
  const reply=parse(raw);
  // Observe sends a snapshot in its first stream chunk. Closing the socket
  // ends the subscription without reopening a terminated shell.
  if(tag==='terminal.observe'&&reply.requestId==='1'&&reply._tag==='Chunk'){
    const item=reply.values?.find(e=>e.type==='snapshot');
    if(item)return {_tag:'Success',value:item.snapshot};
  }
  if(reply._tag!=='Exit'||reply.requestId!=='1')throw Error('Unexpected T3 response.');
  return reply.exit;
}
// What T3 says it needs, for the typed failures it sends (their message is a
// getter upstream, so it never reaches the wire).
const unavailable={'cli-missing':'The tool this host is read through is not installed or set up.',
  'cli-unauthenticated':'This host has no working credentials.',
  'provider-unsupported':'This project\'s host cannot be browsed yet.',
  'repository-without-project':'This repository is not a project in T3 Code.'};
// Pulls lists this sign-in read whole, by request, in memory only: one opened
// again within five minutes shows without T3 reading every repository again.
// Partial or failed answers are never kept. Refresh asks again (fresh). A new
// sign-in, sign-out or any pull request write forgets them all.
const lists=new Map(), listAge=300000, listRoom=12;
const listReads=new Set(['pullRequests.list','pullRequests.detail','pullRequests.activity']);
// ahead.js hears each forget: 'write' (a pull request write), else a sign-in
// change (pair, restore, sign out, revoked).
const forgotten=[];
export function onForgetLists(hear){forgotten.push(hear);}
export function forgetLists(why){lists.clear();for(const hear of forgotten)hear(why);}
// ahead.js: the kept list whatever its age (stale: past listAge), or null.
export function heldList(tag,payload){
  const held=tag==='pullRequests.list'&&lists.get(JSON.stringify(payload));
  return held?{...held,stale:Date.now()-held.fetchedAt>=listAge}:null;
}
export function readList(tag,payload,fresh=false){
  const key=tag==='pullRequests.list'&&JSON.stringify(payload), held=key&&lists.get(key);
  if(held&&!fresh&&Date.now()-held.fetchedAt<listAge)return held;
  if(key)lists.delete(key);
  return keepList(key,()=>rpc(tag,payload));
}
// ahead.js: a list read in the background, from dispatch's raw answer. The
// same checks and keeping as readList's own read.
export function settleList(tag,payload,raw){
  return keepList(tag==='pullRequests.list'&&JSON.stringify(payload),()=>valueOf(exitOf(tag,raw)));
}
// ahead.js: any other request read in the background (a pull request's
// detail, or the invalidate before it), from dispatch's raw answer.
export function settleRpc(tag,raw){
  return valueOf(exitOf(tag,raw));
}
function keepList(key,read){
  let result,failed='';
  // T3 fails a list no host can read, but may still send what it found.
  try{result=read();}
  catch(e){
    if(!e.failure?.listResult?.entries?.length)throw e;
    result=e.failure.listResult;failed=e.message;
  }
  const answer={result,failed,fetchedAt:Date.now()};
  if(key&&!failed&&!result.errors?.length){
    lists.set(key,answer);
    if(lists.size>listRoom)lists.delete(lists.keys().next().value);
  }
  return answer;
}
export function rpc(tag,payload){
  // Before sending: a write may land even if its reply is lost.
  if(tag.startsWith('pullRequests.')&&!listReads.has(tag))forgetLists('write');
  return valueOf(request(tag,payload));
}
function valueOf(exit){
  if(exit?._tag==='Success')return exit.value;
  // A failed list can still carry its result (T3's listResult): keep it on the error.
  const failure=Array.isArray(exit?.cause)?exit.cause.find(c=>c?._tag==='Fail')?.error:null;
  const text=[failure?.requirement,failure?.detail,unavailable[failure?.reason]].find(s=>typeof s==='string'&&s.trim());
  const error=Error(text||'T3 could not complete this request.');
  error.failure=failure||null;
  throw error;
}
export function pullDiff(ref,cursor){
  return call('/api/pull-requests/diff',JSON.stringify({...ref,cursor}));
}
export function readModels(current,projectId){
  return modelOptions(rpc('server.getConfig',{}),current,projectId);
}
// Mint the one-use upload only after the user confirms Send.
function uploadAttachment(file){
  if(!file)return [];
  const {name,sizeBytes,upload}=file;
  const ext=name.split('.').pop().toLowerCase();
  const mimeType=({png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',txt:'text/plain',md:'text/markdown',
    json:'application/json',pdf:'application/pdf',csv:'text/csv'})[ext]||'application/octet-stream';
  const meta={type:mimeType.startsWith('image/')?'image':'file',name,sizeBytes,mimeType};
  const {attachmentId,relativeUrl}=rpc('attachments.createUploadUrl',meta);
  if(!attachmentId||!upload(relativeUrl,mimeType)){
    if(attachmentId)try{rpc('attachments.delete',{attachmentId});}catch{}
    throw Error('Upload failed. Message was not sent.');
  }
  return [{...meta,id:attachmentId}];
}
export function writeDirect(threadId,action,requestId){
  const cmd={threadId,commandId:'fruitbasket:'+requestId,createdBy:'user',creationSource:'mobile'};
  if(action.type==='send'){
    if(action.modelSelection)cmd.modelSelection=action.modelSelection;
    Object.assign(cmd,{type:'message.dispatch',messageId:'message:'+requestId,text:action.text,attachments:uploadAttachment(action.file),
      deliveryIntent:'auto',dispatchMode:{type:'start_immediately'}});
  }else{
    const pending=readDirect(threadId,'').approvals.find(a=>a.approvalId===action.approvalId);
    if(!pending)return '409';
    Object.assign(cmd,{type:'runtime-request.respond',requestId:pending.requestId,decision:action.decision==='allow'?'accept':'decline'});
  }
  try{
    const exit=request('orchestration.dispatchCommand',cmd);
    if(exit?._tag==='Failure')return '409';
    if(exit?._tag==='Success'&&Number.isInteger(exit.value?.sequence)&&exit.value.sequence>=0)return '{"ok":true}';
  }catch{ /* Never resend an action after a lost acknowledgement. */ }
  return 'offline';
}

// Mobile launches the thread and first turn together. Never retry a launch
// after a lost reply: the server may already be working on the first message.
export function draftProviders(projectId){
  const config=rpc('server.getConfig',{});
  return config.providers.map(({instanceId,displayName})=>({
    instanceId,label:displayName||instanceId,options:modelOptions(config,{instanceId},projectId)
  })).filter(provider=>provider.options.length);
}
export function launchThread(draft,text,id,file){
  if(!id||!draft.project.id||!text.trim())throw Error('Incomplete new thread.');
  const threadId='thread:'+id;
  const title=text.trim().replace(/\s+/g,' ').slice(0,80);
  const payload={
    commandId:'fruitbasket:'+id,creationSource:'mobile',threadId,projectId:draft.project.id,
    title,generateTitle:true,modelSelection:draft.modelSelection,
    runtimeMode:'approval-required',interactionMode:'default',workspaceStrategy:{type:'root'},
    initialMessage:{messageId:'message:'+id,text,attachments:uploadAttachment(file)},
  };
  let result;
  try{result=rpc('orchestration.launchThread',payload);}catch{}
  if(result?.threadId!==threadId)throw Error('Launch not confirmed. Refresh Chats before retrying.');
  const thread=result.projection?.thread;
  return {...draft,id:threadId,title:thread?.title||title,time:thread?.updatedAt||new Date().toISOString()};
}

// Saved sign-ins, both opt-in (signin.h). savedSession: locked with a local
// code. keptSession: stay signed in on this PS5, no code. Each answers 'ok'
// (this T3 address), 'other' (another address, never used) or ''.
export function savedSession(){
  return direct&&globalThis.localSession?globalThis.localSession('exists')||'':'';
}
export function keptSession(){
  return direct&&globalThis.localSession?globalThis.localSession('kept')||'':'';
}
// Only sessions T3 renews for this device's key can stay signed in.
export function canKeep(){return direct&&!!token&&scheme==='DPoP'&&!!globalThis.localSession;}
export function sessionMode(){return kept?'kept':savedSession()==='ok'?'locked':'';}
// Sign out, or T3 refused the session: wipe it, its key and both saved files.
export function forgetSession(){
  stopChats();
  machineLabel=undefined;
  forgetLists();
  token='';scheme='Bearer';expiresAt=0;kept=false;
  globalThis.t3Key?.('drop');
  return !globalThis.localSession||localSession('forget')==='ok';
}
// Stop remembering this console but stay signed in until the app closes.
export function forgetSaved(){
  if(globalThis.localSession?.('forget')!=='ok')throw Error('Could not delete saved sign-in.');
  kept=false;
}
export function saveSession(pass){
  if(!token||globalThis.localSession?.('save',pass,grantJson(),scheme)!=='ok')
    throw Error('Could not save sign-in.');
  kept=false;
}
export function keepSession(){
  if(!canKeep())throw Error('This sign-in cannot stay signed in. Pair again first.');
  if(globalThis.localSession('keep',grantJson(),'DPoP')!=='ok')throw Error('Could not save sign-in.');
  kept=true;
}
// Opt-in builds (RESTORE_DIAG=1) log which step a saved sign-in stopped at,
// as a fixed name only; elsewhere t3RestoreNote is not there.
const restoreNote=step=>{try{globalThis.t3RestoreNote?.(step);}catch{}};
function restore(raw,error){
  let saved;
  try{saved=JSON.parse(raw);}catch{restoreNote('parse');throw Error(error);}
  if(saved.scope!==scope||!saved.token){restoreNote('scope');throw Error('Permissions changed. Pair again.');}
  const type=saved.type==='DPoP'?'DPoP':'Bearer';
  if(type==='DPoP'&&globalThis.t3Key?.('ready')!=='ok'){restoreNote('key');throw Error(error);}
  forgetLists();
  token=saved.token;scheme=type;
  // Unknown age: a DPoP session renews before its first request.
  expiresAt=0;
}
export function restoreSession(pass){
  const raw=globalThis.localSession?.('load',pass);
  if(!raw)throw Error('Wrong code or unreadable sign-in.');
  restore(raw,'Wrong code or unreadable sign-in.');
  restoreNote('restored');
  kept=false;
}
// Stay signed in: no code to ask for. Never reads the local-code vault.
export function resumeSession(){
  const raw=globalThis.localSession?.('resume');
  if(!raw)throw Error('Saved sign-in unreadable. Pair again.');
  restore(raw,'Saved sign-in unreadable. Pair again.');
  if(scheme!=='DPoP'){token='';restoreNote('type');throw Error('Saved sign-in unreadable. Pair again.');}
  restoreNote('restored');
  kept=true;
}
