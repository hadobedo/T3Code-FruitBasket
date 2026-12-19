import 'fruitbasket/intl';
import {sortPinnedThreadsByOrderKey} from '@t3tools/client-runtime/state/thread-sort';
import {ProviderIcon,providerName} from './providers';
import {chips} from './mobile/dashboard';
import {terminalText,terminalKeys} from './terminal';
import {AppTextInput} from 'apps/mobile/src/components/ui/AppText';
import {MenuPopupItems} from 'apps/mobile/src/components/ui/MenuPopup';
import {MenuFocus} from 'fruitbasket/compose';
import {prepareThumbnails,AttachmentPreview,previewAttachment} from './media';
import {Workspace} from './mobile/tabs';
import {AndroidWorkspaceNavigation} from 'apps/mobile/src/features/layout/workspace/AndroidWorkspaceNavigation.android';
import {initialWorkspaceTabsState,workspaceTabsReducer} from 'apps/mobile/src/features/layout/workspace/workspace-tabs-state';
import {visibleNavigationTabs,sharedSlotAbsentee,isSharedSlotTab} from 'apps/mobile/src/features/layout/workspace/navigation-tab-order';
import {usage,listing,loadDetail,pullRef,pullPanel,older,postComment,changeState,discussion,changes,changedLines,mergeMethods,breakdown,parts,Section,Detail} from './mobile/pages';
import Markdown,{textPages} from 'fruitbasket/markdown';
import Home from './home/index';
import Feed from './feed/index';
import Composer from './composer/index';

import {plan as pullsPlan,take as takeAhead,warm,listPayload,listKey,openDetail,pending as aheadPending} from './ahead';
import {pollChats,stopChats,forgetSession,forgetSaved,restoreSession,resumeSession,saveSession,savedSession,keepSession,keptSession,canKeep,sessionMode,direct,paired,pair,rpc,draftProviders,launchThread,readDirect,readModels,writeDirect} from './direct';

import React from 'react';
import Recover,{testBreak} from './recover';
import {SymbolView} from "apps/mobile/src/components/ui/AppSymbol";
import {View, Text, TextInput, ScrollView, Pressable, useWindowDimensions} from 'react-native';

const ink='#f5f5f5', gray='#a3a3a3', accent='#82adff', green='#58cf93';
const clean = s => String(s || '').replace(/[\u2018\u2019]/g,"'").replace(/[\u201c\u201d]/g,'"')
  .replace(/[\u2013\u2014]/g,'-').replace(/[^\x20-\x7e\n]/g,' ');
const short = (s,n) => s.length > n ? s.slice(0,n-3)+'...' : s;
// The button that picks, in on-screen text: Cross where the SDK hands it to
// the app (the adapter sets readerCross), else Right. Right always works too.
// No padButtons: Square, Triangle, L2/R2 and L3/R3 also reach the game (the
// SDK's README), so they never reach the app and get no action here.
const pickKey = globalThis.readerCross===true ? 'Cross' : 'Right';
const errors = {'428':'Pair on the PC, then press '+pickKey+'.', '401':'Pairing expired.',
  '403':'Read permission denied.', '413':'This page exceeds the memory limit.',
  '404':'Thread unavailable.', offline:'Connection lost.', tls:'HTTPS verification failed.'};

function read(id='',cursor='') {
  if(direct)return readDirect(id,cursor);
  const body=readT3(id,cursor);
  if (!body || body[0]!=='{') throw Error(errors[body] || 'Could not load T3.');
  try {return JSON.parse(body);} catch {throw Error('Invalid response.');}
}
function chats(data=read()) {
  if(!Array.isArray(data.projects)||!Array.isArray(data.threads)) throw Error('Unsupported T3 version.');
  const machine=clean(data.environment?.label||data.environment?.name)||globalThis.t3Origin;
  const byId=new Map(data.projects.filter(p=>!p.archivedAt&&!p.deletedAt).map(p=>[p.id,{id:p.id,workspaceRoot:p.workspaceRoot||p.id,title:clean(p.title)||'No project'}]));
  let rows=data.threads.filter(t=>!t.archivedAt&&!t.deletedAt&&t.settledOverride!=='settled'&&!(t.settledOverride==null&&t.settledAt)).map(t=>({
    modelSelection:{provider:t.modelSelection?.provider,instanceId:t.modelSelection?.instanceId||t.providerInstanceId||t.modelSelection?.provider||'codex',model:t.modelSelection?.model||'default'},
    pinnedAt:t.pinnedAt,pinOrderKey:t.pinOrderKey,createdAt:t.createdAt||t.updatedAt,
    id:t.id,cwd:t.worktreePath||byId.get(t.projectId)?.workspaceRoot,title:clean(t.title)||'Untitled',project:byId.get(t.projectId),
    model:clean(t.modelSelection?.model),provider:clean(t.modelSelection?.provider||t.providerInstanceId),
    environment:machine||'T3 Code',pullRequests:t.pullRequests||[],
    pr:t.pullRequests?.find(link=>link.source!=='stack-dismissed')||t.linkedPullRequest||t.branchPullRequest,pending:!!(t.hasPendingApprovals||t.pendingRuntimeRequest),input:!!t.hasPendingUserInput,
    time:t.updatedAt||t.createdAt||'',status:t.runtime?.status??t.status
  }));
  rows.sort((a,b)=>a.time<b.time?1:a.time>b.time?-1:0);
  rows=[...sortPinnedThreadsByOrderKey(rows.filter(t=>t.pinnedAt!=null)),...rows.filter(t=>t.pinnedAt==null)];
  return {title:'Chats',home:true,rows,index:0,projects:[...byId.values()],environment:machine};
}
function conversation(thread,cursor='') {
  const data=read(thread.id,cursor);
  if(!Array.isArray(data.rows)) throw Error('Unknown history format.');
  const rows=[];
  for(const m of data.rows){
    const text=clean(m.text).trim() || (m.attachments?.length?'':'...');
    // Keep long replies intact across multiple native text nodes.
    for(let i=0;i<Math.max(1,text.length);i+=1600)
      rows.push({...m,attachments:i?[]:m.attachments,text:text.slice(i,i+1600),continuation:i>0});
  }
  prepareThumbnails(activity(rows,false).slice(-10));
  return {id:thread.id,cwd:data.worktreePath||thread.cwd,checkpoint:data.checkpoint,projectId:thread.project?.id,modelSelection:data.modelSelection??thread.modelSelection,pullRequests:[],title:thread.title,model:thread.model,project:thread.project,environment:thread.environment,chat:true,rows,skip:0,
    canWrite:data.canWrite===true, approvals:data.approvals||[],cursor:data.cursor,older:!!cursor,status:data.status};
}
const row={flexDirection:'row',alignItems:'center',gap:6};
const caption={fontSize:11,color:gray};
const surface='#1a1b1b', bg='#0a0a0a';
function Dot({color}){
  return <View style={{width:7,height:7,borderRadius:4,backgroundColor:color}}/>;
}
// Controller keys (the SDK's keys.h): the D-pad, L1/R1 as pageUp/pageDown,
// and Cross, which the SDK hands over as Right. Left is Back everywhere.
// Circle is Back too wherever circleBack (below) says there's a step to go
// back to; elsewhere it stays the game's and leaves the app. A raw 'cross'
// (a driver, or an SDK without that mapping) is treated as Right too. The
// bottom bar and filter strip use padCross so Left/Right can move focus.
function controlKey(key){
  return key==='cross'?'right':key==='circle'?'left':key;
}
// One compact hint line. Each item is [key, label]. Glyphs: the arrow
// chevrons and L1/R1 as text. Right shows Cross's glyph once the adapter says
// Cross reaches the app (globalThis.readerCross). The bottom bar names its
// buttons outright: 'leftright' (both chevrons), 'cross' and 'circle'.
function Glyph({name}){
  if(name==='L1R1'||name==='L1'||name==='R1')return <Text style={{fontSize:9,lineHeight:13,color:bg,backgroundColor:gray,borderRadius:3,paddingHorizontal:2}}>{name==='L1R1'?'L1 R1':name}</Text>;
  if(name==='leftright')return <View style={[row,{gap:0,height:13,borderRadius:7,paddingHorizontal:1,backgroundColor:'#2c2c2c'}]}>
    <SymbolView name="chevron.left" size={10} tintColor={ink}/><SymbolView name="chevron.right" size={10} tintColor={ink}/>
  </View>;
  if(name==='circle')return <View style={{width:13,height:13,borderRadius:7,backgroundColor:'#2c2c2c',alignItems:'center',justifyContent:'center'}}>
    <View style={{width:9,height:9,borderRadius:5,backgroundColor:'#ff8b8b',alignItems:'center',justifyContent:'center'}}>
      <View style={{width:5,height:5,borderRadius:3,backgroundColor:'#2c2c2c'}}/>
    </View>
  </View>;
  const cross=name==='cross'||name==='right'&&globalThis.readerCross===true;
  return <View style={{width:13,height:13,borderRadius:7,backgroundColor:'#2c2c2c',alignItems:'center',justifyContent:'center'}}>
    <SymbolView name={cross?'xmark':'chevron.'+name} size={10} tintColor={cross?accent:ink}/>
  </View>;
}
function Hints({items}){
  testBreak('Hints');
  return <View style={[row,{gap:9,height:15,overflow:'hidden'}]}>
    {items.filter(Boolean).map(([key,label])=><View key={key+label} style={[row,{gap:3}]}>
      <Glyph name={key}/>
      <Text numberOfLines={1} style={{fontSize:10,color:gray}}>{label}</Text>
    </View>)}
  </View>;
}
function Chats({page,open,focused}){
  // Keep the selected row mounted even in large workspaces.
  const count=useWindowDimensions().height>=512?9:8;
  const start=Math.max(0,Math.min(page.index-count+2,page.rows.length-count));
  const window=page.rows.slice(start,start+count);
  const environmentId=window[0].environment;
  const projects=new Map();
  const threads=window.map(t=>{
    if(t.project)projects.set(t.project.id,{...t.project,environmentId,archivedAt:null,pinnedAt:null});
    const time=t.time;
    return {id:t.id,pullRequests:t.pullRequests,pinnedAt:t.pinnedAt,pinOrderKey:t.pinOrderKey,title:t.title,environmentId,projectId:t.project?.id??null,
      archivedAt:null,group:null,latestRun:null,runtime:t.status?{status:t.status}:null,modelSelection:t.modelSelection,
      pendingSubagentRequest:null,hasPendingApprovals:t.pending,hasPendingUserInput:t.input,
      pendingGuestMessageCount:0,lineage:{relationshipToParent:null},
      connectionPhase:'connected',createdAt:t.createdAt,updatedAt:time};
  });
  return <Home threads={threads} projects={[...projects.values()]} selectedIndex={focused?page.index-start:-1}
    environments={[{environmentId,label:environmentId,connectionState:'connected'}]}
    onSelectThread={thread=>open(window.find(t=>t.id===thread.id))}/>;
}
// The blue New thread button above the first Chats row (direct mode). Up from
// the first row selects it; Cross runs it (its Pressable, the SDK's).
function NewThread({focused,onPress}){
  return <Pressable accessibilityState={{selected:focused}} onPress={onPress}
    style={{borderRadius:12,padding:2,backgroundColor:focused?ink:bg}}>
    <View style={[row,{justifyContent:'center',height:26,borderRadius:10,backgroundColor:'#3369ed'}]}>
      <SymbolView name="plus" size={14} tintColor="#ffffff"/>
      <Text style={{color:'#ffffff',fontSize:13,fontWeight:'bold'}}>New thread</Text>
    </View>
  </Pressable>;
}
const symbols={
  'Search':'magnifyingglass','Working':'clock','Approvals':'checkmark.circle',
  'Pull requests':'arrow.triangle.branch','Issues':'git.issue','All chats / refresh':'arrow.clockwise',
  'Projects':'folder','Write a message':'square.and.pencil','Choose model':'cpu',
  'Show tool activity':'chevron.down','Collapse tool activity':'chevron.up',
  'Allow once':'checkmark','Cancel':'xmark','Decline':'xmark.circle','Send':'arrow.up','Edit':'pencil',
};
function Menu({page}){
  const count=page.note||page.rows.some(r=>r.subtitle)?5:7;
  const start=Math.max(0,page.index-count+1);
  return <View style={{gap:3}}>
    {page.note&&<Text style={{color:ink,fontSize:13,lineHeight:17}}>{page.note}</Text>}
    {page.rows.slice(start,start+count).map((item,i)=>{
      const selected=start+i===page.index;
      const provider=item.provider||page.providers?.[start+i]?.instanceId||(page.models||page.options)?.[start+i]?.selection?.instanceId;
      const action={...item,image:page.projects?'folder':page.models?undefined:symbols[item.title],attributes:{destructive:page.confirm&&item.title==='Decline'},
        state:page.checked===start+i?'on':undefined};
      // The upstream row only lightens a little. An accent ring (the SDK draws
      // no borders: a 2 px padded backdrop) marks the choice.
      return <View key={item.id} style={{borderRadius:12,padding:2,backgroundColor:selected?accent:bg}}>
        <View style={{flexDirection:'row',alignItems:'center',borderRadius:10,backgroundColor:selected?'#333436':'#191a1b'}}>
        {provider&&<View style={{width:26,alignItems:'flex-end'}}><ProviderIcon provider={provider} size={16}/></View>}
        <MenuFocus.Provider value={selected}>
          <MenuPopupItems menuWidth={provider?208:234} actions={[action]} onPress={()=>onButton('right')}/>
        </MenuFocus.Provider>
        </View>
      </View>;
    })}
    {page.rows.length>count&&<Text style={caption}>{page.index+1} / {page.rows.length}</Text>}
    {page.pickLine&&<Text style={{color:accent,fontSize:13}}>{pickKey+' picks: '+page.rows[page.index].title}</Text>}
  </View>;
}
function pageIndex(index,count,key){
  return Math.max(0,Math.min(count-1,index+(key==='pageUp'?-6:6)));
}
function activity(rows,expanded){
  const list=[];
  for(const m of rows){
    const prev=list[list.length-1];
    if(!expanded && m.author==='Tool' && prev?.author==='Tool' && !m.continuation){
      list[list.length-1]={...m,count:(prev.count||1)+1,failures:(prev.failures??Number(prev.status==='failed'))+Number(m.status==='failed')};
    }else list.push(m);
  }
  return list;
}
function Chat({page,timeline}) {
  testBreak('Chat');
  const end=timeline.length-page.skip;
  const start=Math.max(0,end-10);
  const visible=timeline.slice(start,end).map(m=>{
    if(!m.attachments?.length)return m;
    const files=m.attachments.filter(a=>a.type==='file');
    const names=files.map(a=>'[File] '+short(clean(a.name),80));
    return {...m,text:[m.text,...names].filter(Boolean).join('\n').slice(0,3000),
      attachments:m.attachments.filter(a=>a.type==='image')};
  });
  // Use the same four newest attachments as the native thumbnail cache.
  let skip=Math.max(0,visible.reduce((n,m)=>n+(m.attachments?.length||0),0)-4);
  const messages=visible.map((m,i)=>{
    const omitted=Math.min(skip,m.attachments?.length||0);
    skip-=omitted;
    const attachments=(m.attachments||[]).slice(omitted);
    const id=String(start+i);
    const createdAt=m.time||'1970-01-01T00:00:00Z';
    const tool=m.author==='Tool';
    let text=m.count ? m.count+' tool calls'+(m.failures?', '+m.failures+' failed':'')
      : tool ? '**'+(m.status||'Tool')+'** '+m.text : m.text;
    if(omitted)text+=(text?'\n':'')+'['+omitted+' more images]';
    // The transport already folds tool groups. Keep each projected row visible.
    return {type:'message',id,createdAt,message:{id,createdAt,updatedAt:createdAt,attachments,text,
      role:m.author==='You'?'user':'assistant', runId:id,streaming:!!m.streaming}};
  });
  return <Feed embedded messages={messages} page={page}/>;
}
function choices(title,labels,extra={}){
  // extra.index opens on a row other than the first (the shared picker opens on the current list).
  return {index:0,...extra,title,rows:labels.map((title,i)=>({id:String(i),title,time:''}))};
}
// How this console keeps its sign-in. Every option is opt-in; Not now / Off
// comes first. Stay signed in only shows for sessions T3 renews (DPoP).
function rememberMenu(title,parent){
  const picks=['off','lock',...(canKeep()?['stay']:[])];
  const menu=choices(title,picks.map(p=>({off:parent?'Off':'Not now',lock:'Lock with a local code',stay:'Stay signed in on this PS5'})[p]),{remember:true,picks,parent});
  const subtitles={off:'Pair again when the app restarts',lock:'Asks for a code you choose at every start',stay:'No code. Read the warning first'};
  menu.rows.forEach((r,i)=>r.subtitle=subtitles[picks[i]]);
  if(parent)menu.checked=Math.max(0,picks.indexOf({kept:'stay',locked:'lock'}[sessionMode()]||'off'));
  return menu;
}
// Cancel is highlighted first and saves nothing. The note names Cross (or
// Right on an SDK that doesn't pass Cross on).
function stayMenu(parent){
  const menu=choices('Stay signed in?',['Cancel','Stay signed in'],{stay:true,parent,pickLine:true,note:
    'No code and no per-user lock. Anyone who can copy files from this PS5 can use T3 as you. '+
    'To end it, sign out here or revoke FruitBasket PS5 LAN in desktop T3.\n'+
    'Press Down, then '+pickKey+', to stay signed in.'});
  menu.rows[1].subtitle='Reconnects by itself after the app restarts';
  return menu;
}
// Which saved sign-in to use at start. Stay signed in resumes without a code;
// a local-code vault is never opened without its code.
function startup(){
  if(globalThis.t3ServerSetup)return {mode:'',error:''};
  const kept=keptSession(),locked=savedSession();
  if(kept==='ok'){
    try{resumeSession();return {mode:'',error:''};}
    catch(e){return {mode:locked==='ok'?'unlock':'',error:e.message};}
  }
  if(locked==='ok')return {mode:'unlock',error:''};
  return {mode:'',error:kept==='other'||locked==='other'?'Saved sign-in is for another T3 address. Pair to replace it.':''};
}
function Review({panel,thread}) {
  if(panel.output||panel.command)return <ScrollView style={{flex:1}}>
    <Text style={caption}>{panel.output?thread.split('\n')[0]+' / terminal':thread}</Text>
    <Text style={{color:ink,fontSize:13,lineHeight:17}}>{panel.text}</Text>
  </ScrollView>;
  if(panel.comment)return <ScrollView style={{flex:1,gap:8}}>
    <Text style={caption}>{panel.comment.item.scope} {panel.comment.item.displayKey}</Text>
    {!!panel.comment.target&&<Text style={caption}>{panel.comment.target}</Text>}
    <Markdown text={panel.text}/>
  </ScrollView>;
  const prompt=panel.approval;
  return <ScrollView style={{flex:1,gap:8}}>
    <Text style={caption}>{thread}</Text>
    <Text style={{color:accent,fontSize:13}}>{prompt?prompt.title:'Message preview'}</Text>
    {panel.file&&<Text style={{color:accent,fontSize:13}}>{panel.file.name+' / '+panel.file.sizeBytes+' bytes'}</Text>}
    <Text style={{color:ink,fontSize:14,lineHeight:19}}>{prompt?prompt.detail:panel.text}</Text>
  </ScrollView>;
}
function submit(page,panel,model){
  const requestId=newT3RequestId();
  if(!requestId) throw Error('Could not start request.');
  const action=panel.approval?
    {type:'approval',approvalId:panel.approval.approvalId,decision:panel.index===1?'deny':'allow'}:
    {type:'send',text:panel.text,file:panel.file,modelSelection:model||undefined};
  const result=direct?writeDirect(page.id,action,requestId):writeT3(page.id,JSON.stringify({...action,requestId}));
  if(result==='403')throw Error('This connection is read only.');
  if(result==='409')throw Error('Thread changed. Refresh and review again.');
  if(!result||result[0]!=='{'||JSON.parse(result).ok!==true)
    throw Error('No confirmation. Check the thread before retrying.');
}
const groups=['Done','Space','Delete','abcdef','ghijkl','mnopqr','stuvwx','yz','0123456789','Shift','.,?!:;','-_/+@#','()[]{}','<>=*&%','"\'~^|$','\\`'];
function Pad({panel}){
  const keys=panel.keys||groups;
  return <View style={{gap:7}}>
    <Text style={{color:ink,fontSize:14,lineHeight:18,height:40}}>{panel.text.slice(-45)+'_'}</Text>
    <View style={{flexDirection:'row',flexWrap:'wrap',gap:3}}>
      {keys.map((k,i)=><Text key={i} style={{width:75,fontSize:11,lineHeight:19,textAlign:'center',borderRadius:4,
        color:panel.index===i?'#101018':ink,backgroundColor:panel.index===i?accent:surface}}>{panel.upper?k.toUpperCase():k}</Text>)}
    </View>
  </View>;
}
function padKey(panel,key,show){
  const keys=panel.keys||groups;
  if(key==='left'){
    // Left with text goes to the preview first, so one press never drops it.
    if(panel.keys)show({...panel,keys:null,index:panel.group});
    else if(panel.text.trim()&&!panel.search)show({review:true,file:panel.file,title:panel.draft?'New thread':'New message',draft:panel.draft,text:panel.text.trim()});
    else show(panel.parent??null);
    return;
  }
  if(key==='up'||key==='down'){
    show({...panel,index:(panel.index+(key==='down'?1:-1)+keys.length)%keys.length});
    return;
  }
  // L1 erases, R1 adds a space, from any group.
  if(key==='pageUp'){show({...panel,text:panel.text.slice(0,-1)});return;}
  if(key==='pageDown'){show({...panel,text:(panel.text+' ').slice(0,255)});return;}
  if(key!=='right')return;
  const k=keys[panel.index];
  if(k==='Done'){
    if(panel.text.trim())show({review:true,file:panel.file,title:panel.draft?'New thread':'New message',draft:panel.draft,text:panel.text.trim()});
  }else if(k==='Delete')show({...panel,text:panel.text.slice(0,-1)});
  else if(k==='Shift')show({...panel,upper:!panel.upper});
  else if(panel.keys||k==='Space'){
    const letter=k==='Space'?' ':panel.upper?k.toUpperCase():k;
    show({...panel,keys:null,index:0,text:(panel.text+letter).slice(0,255)});
  }else show({...panel,keys:k.split(''),group:panel.index,index:0});
}
// The PS5 keyboard is the first row of the code and address screens, and
// selected first: Cross (or Right) opens it, its text arrives as 'draft'
// (mount.js's TextInput). The controller's groups sit under it.
const keyboardLabel='PS5 keyboard';
function KeyboardRow({selected,onText,initial=''}){
  const text={fontSize:12,color:selected?bg:ink};
  // Only the address can prefill the keyboard. Codes always open blank.
  return <View style={{height:25,borderRadius:6,paddingHorizontal:8,justifyContent:'center',backgroundColor:selected?ink:surface}}>
    <Text style={text}>{keyboardLabel}</Text>
    {selected&&<TextInput autoFocus defaultValue={initial} style={{position:'absolute',height:0,width:0}}
      onSubmitEditing={e=>onText(e.nativeEvent.text)}/>}
  </View>;
}
function PadKeys({options,index,offset}){
  return <View style={{flexDirection:'row',flexWrap:'wrap',gap:5}}>
    {options.map((s,i)=><Text key={i} style={{textAlign:'center',width:s.length>6?153:72,lineHeight:25,fontSize:12,borderRadius:6,
      backgroundColor:i+offset===index?ink:surface,color:i+offset===index?bg:ink}}>{s}</Text>)}
  </View>;
}
// Pairing and local codes: 12 of A-Z and 2-9. Typed codes may carry spaces,
// hyphens and lower case (as T3 shows them); anything else is refused.
const codeLetters='ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789';
export function typedCode(text){
  const code=String(text??'').replace(/[\s-]+/g,'').toUpperCase();
  return code.length===12&&[...code].every(c=>codeLetters.includes(c))?code:'';
}
const alphabet=['ABCDEF','GHIJKL','MNOPQR','STUVWX','YZ2345','6789'];
const initialPair={code:'',index:0,group:null};
// Rows with no group open: the keyboard (0), the six groups (1-6), then
// Change address on a store build's pairing screen.
const changeAddress='Change address';
function pairRows(mode){return [keyboardLabel,...alphabet,...(globalThis.t3Portable===true&&!mode?[changeAddress]:[])];}
function PairScreen({state,error,mode,onText}){
  const full=state.code.length===12;
  const rows=pairRows(mode);
  return <View style={{flex:1,padding:13,gap:10,backgroundColor:bg}}>
    <Text style={{color:ink,fontSize:17,fontWeight:'bold'}}>{mode==='unlock'?'Unlock this console':mode==='save'?'Choose a local code':mode==='confirm'?'Repeat local code':'Pair with T3 Code'}</Text>
    {mode&&<Text style={caption}>{mode==='unlock'?'Remembered sign-in. Enter your local code. Left on empty to pair again.':
      'Locks the sign-in saved on this console. Use 12 random characters, not your pairing code. Left on empty cancels.'}</Text>}
    <Text style={caption}>{globalThis.t3Origin}   /   Unencrypted LAN</Text>
    <Text style={{fontSize:14,color:ink}}>{'*'.repeat(state.code.length)+'_'.repeat(12-state.code.length)}</Text>
    {full?<Text style={{color:accent,fontSize:14}}>{pickKey+(mode?' to continue':' to connect')}</Text>:
      state.group===null?<View style={{gap:5}}>
        <KeyboardRow selected={state.index===0} onText={onText}/>
        <PadKeys options={rows.slice(1)} index={state.index} offset={1}/>
      </View>:<PadKeys options={alphabet[state.group].split('')} index={state.index} offset={0}/>}
    <Text style={{...caption,color:error?'#ffb383':gray}}>{error||'Up / Down to choose. '+pickKey+' to select. Left to return or erase.'}</Text>
  </View>;
}
// A store build's T3 address (adapter.h's t3SetServer): typed in on the
// phone, saved to server.txt. Shown at start while there is no usable
// address (nothing connects until then), and from Change T3 address.
const addressGroups=['12345','67890','.:'];
const addressRows=[keyboardLabel,...addressGroups,'Save'];
const initialAddress={text:'',index:0,group:null};
function AddressScreen({state,error}){
  if(state.saved)return <View style={{flex:1,padding:13,gap:10,backgroundColor:bg}}>
    <Text style={{color:ink,fontSize:17,fontWeight:'bold'}}>Address saved</Text>
    <Text style={{color:ink,fontSize:13,lineHeight:17}}>{'Close T3 Code and open it again to connect to '+state.saved+'.'}</Text>
  </View>;
  const initial=state.text||(state.change?globalThis.t3Origin:'192.168.1.50:3773');
  const options=state.group===null?addressRows.slice(1):addressGroups[state.group].split('');
  return <View style={{flex:1,padding:13,gap:10,backgroundColor:bg}}>
    <Text style={{color:ink,fontSize:17,fontWeight:'bold'}}>T3 address</Text>
    <Text style={caption}>Your PC's IP address and T3's port</Text>
    <Text style={{fontSize:14,color:state.text?ink:gray}}>{initial}</Text>
    {state.group===null?<View style={{gap:5}}>
      <KeyboardRow selected={state.index===0} onText={state.onText} initial={initial}/>
      <PadKeys options={options} index={state.index} offset={1}/>
    </View>:<PadKeys options={options} index={state.index} offset={0}/>}
    <Text style={{...caption,color:error||state.problem==='invalid'?'#ffb383':gray}}>{error||(state.problem==='invalid'?'The saved address isn\'t valid. Enter it again.':
      'Up / Down to choose. '+pickKey+' to select. Left to erase'+(state.change?' or go back.':'.'))}</Text>
  </View>;
}
// What the controller does here, as [key, label] pairs for Hints. Right's
// label names the selected choice, so a confirm menu reads "Cancel" until the
// action itself is selected.
function controlHints({panel,page,chat,focus,error,stale,barCross,crossPad,picker,newThread}){
  if(!page)return [['right','Connect']];
  if(error)return [['right','Retry'],page&&!panel&&chat?['left','Back']:null];
  if(panel){
    if(panel.pad)return [['right','Pick'],['left',panel.keys?'Groups':'Cancel'],['L1','Del'],['R1','Space']];
    if(panel.editing)return [['left','Cancel']];
    if(panel.preview){
      const more=panel.part+1<panel.preview.parts.length;
      return [['up','Scroll'],more&&['right','Next part'],['left','Back']];
    }
    if(panel.detail)return [['up','Scroll'],['right','Actions'],['left','Back'],['L1R1','Page']];
    if(panel.output)return [['up','Scroll'],['right','Options'],['left','Back']];
    if(panel.review)return [['up','Scroll'],['right',panel.approval?'Decide':panel.comment?'Post...':panel.command?'Run...':'Send...'],
      ['left',panel.parent?'Back':'Discard']];
    if(panel.readOnly)return [['up','Move'],['left','Back']];
    const choice=short(clean(panel.rows[panel.index]?.title),18);
    return [['up','Move'],['right',choice],panel.parent||panel.reviewPage?['left','Back']:['left',panel.confirm||panel.execute?'Cancel':'Close']];
  }
  if(chat){
    if(stale)return [['right','Reconnect'],['left','Chats']];
    if(page.older)return [['up','Older'],['right','Latest'],['left','Chats']];
    return [['right',page.canWrite?'Write / actions':'Actions'],['left','Chats'],['L1R1','Page']];
  }
  // Home lists. With padCross (crossPad) Cross picks and Left/Right switch
  // tabs; an SDK without it keeps Right as Cross.
  const pick=crossPad?'cross':'right', tabs=crossPad?['leftright','Tabs']:['left','List'];
  if(focus==='new')return [[pick,'New thread'],['up','Filters'],['down','List']];
  if(focus==='title')return [[pick,'Pulls / Issues'],['down','Filters'],tabs];
  if(focus==='filters'&&chips(page).length)return [['leftright','Move'],['cross','Select'],['down','List'],picker&&['up','Lists']];
  if(focus==='filters')return [[pick,'Filters'],['down',newThread?'New thread':'List'],tabs];
  if(focus)return barCross?[['leftright','Move'],['cross','Open'],['up','List']]:[['L1R1','Move'],['right','Open'],['left','List']];
  const open=page.rows.length&&[pick,page.limits?'Refresh':page.section==='usage'?'Details':'Open'];
  if(!crossPad)return [open,['left','Filters'],['L1R1','Tabs']];
  return [open,['leftright','Tabs'],!page.index&&['up',newThread?'New thread':'Filters']];
}
export default function Root(){return <Recover><App/></Recover>;}
function App(){
  const [boot]=React.useState(startup);
  const [mode,setMode]=React.useState(boot.mode);
  // A store build with no usable address yet starts here (AddressScreen).
  const [address,setAddress]=React.useState(()=>globalThis.t3ServerSetup?{...initialAddress,problem:globalThis.t3ServerSetup}:null);
  // Text from the PS5 keyboard, held only until onButton('typed') reads it.
  const typed=React.useRef(null);
  function onText(text){typed.current=text;onButton('typed');}
  function submitAddress(text){
    const value=String(text??'').trim();
    const result=globalThis.t3SetServer?.(value);
    if(result==='ok'){
      // First address of this run: nothing had connected. Start as usual.
      delete globalThis.t3ServerSetup;
      const b=startup();
      setAddress(null);setEntry(initialPair);setMode(b.mode);setError(b.error);
    }else if(result==='restart')setAddress({...initialAddress,saved:value});
    else setError(result==='unsaved'?"Couldn't save it. Try again.":'Enter an IP address and port, like 192.168.1.50:3773.');
  }
  // A full pairing or local code, from the controller or the keyboard.
  function enterCode(code){
    setEntry(initialPair);
    if(mode==='save'){
      firstCode.current=code;setMode('confirm');return;
    }
    if(mode==='confirm'){
      if(code!==firstCode.current){setError('Codes differ. Try again.');return;}
      saveSession(code);firstCode.current='';setMode('');return;
    }
    const unlock=mode==='unlock';
    if(unlock)restoreSession(code);
    else {
      pair(code);
      globalThis.localSession?.('forget');
    }
    setMode('');
    setStack([chats()]);
    // Opt-in only, offered once per pairing. Not now is selected first.
    if(!unlock&&globalThis.localSession)show(rememberMenu('Keep sign-in?',null));
  }
  const firstCode=React.useRef('');
  const later=React.useRef(null);
  function beginSave(){show(null);setEntry(initialPair);setMode('save');}
  function signOut(){
    const removed=forgetSession();
    show(null);setFocus(null);setModel(null);setStack([]);setMode('');setEntry(initialPair);
    dispatch({type:'select',tab:'threads'});
    setError(removed?'':'Could not delete saved sign-in.');
  }
  const [entry,setEntry]=React.useState(initialPair);
  const [stack,setStack]=React.useState([]);
  const [error,setError]=React.useState(boot.error);
  // Chats' first read (opening the app, or Retry over an error) runs in the
  // next frame, so Loading... is on screen while T3 answers (up to a minute).
  const [connecting,setConnecting]=React.useState(false);
  const [stale,setStale]=React.useState(false);
  const [expanded,expand]=React.useState(false);
  const [model,setModel]=React.useState(null);
  const [period,setPeriod]=React.useState(7);
  const [autoRefresh,setAutoRefresh]=React.useState(true);
  const [tabs,dispatch]=React.useReducer(workspaceTabsReducer,undefined,initialWorkspaceTabsState);
  const [chip,setChip]=React.useState(0);
  const [focus,setFocus]=React.useState(null);
  const [panel,show]=React.useState(null);
  // Pulls and Issues share one bar slot (upstream navigation-tab-order.ts):
  // the open one holds it, else the one picked last.
  const [lastShared,setLastShared]=React.useState('pullRequests');
  const page=stack[stack.length-1];
  const chat=!!page?.chat;
  const pairing=direct&&(!paired()||mode);
  // The bar: Chats, Pulls or Issues, Usage and Settings (the gateway hides
  // Issues and Usage). L1/R1 and Left/Right on a list walk the same tabs.
  const hiddenTabs=direct?[]:['issues','usage'];
  const barHidden=[...hiddenTabs,sharedSlotAbsentee(tabs.selectedTab,lastShared,hiddenTabs)];
  const lists=visibleNavigationTabs(undefined,barHidden);
  // Pulls and Issues name the list in the header with a picker (upstream
  // SharedSlotTitle), and Chats has New thread above its first row.
  const picker=direct&&!!page?.home&&isSharedSlotTab(page.section);
  const newThread=direct&&!!page?.home&&!page.section;
  const crossPad=globalThis.readerBarCross===true;
  const inBar=!!focus&&!['filters','new','title'].includes(focus);
  const editorPage=panel?.draft??(chat&&model?{...page,modelSelection:model}:page);
  const timeline=React.useMemo(()=>chat?activity(page.rows,expanded):[],[page,expanded]);
  globalThis.readerScroll=chat && !error && !panel;
  globalThis.readerDetail=!!(panel?.review||panel?.detail||panel?.preview);
  globalThis.readerOlder=chat && !!(page.cursor || timeline.length-page.skip>10);
  const liveList=direct&&autoRefresh&&newThread&&!panel&&!error&&!pairing&&!address&&!page.loading;
  globalThis.readerChats=!!liveList;
  React.useEffect(()=>{if(liveList)return stopChats;},[liveList]);
  globalThis.readerLive=autoRefresh && chat && !page.older && !error && (!panel||!!panel.output);
  // A tab showing Loading (or a press kept for its result): the next frame
  // comes at once and runs it (the adapter's 'load').
  // Pulls' Loading over the read already under way in the background
  // (ahead.js) runs nothing itself: frames come soon and the adapter only
  // asks readerPump until the list lands ('async'), keys still work.
  // A pull request opening (panel.pending) and a list refreshing with its
  // rows on screen wait the same way.
  const waiting=!!page?.loading?.wait;
  globalThis.readerLoad=!!page?.loading&&!waiting||!!later.current||connecting;
  globalThis.frameSoon=globalThis.readerLoad||waiting||!!panel?.pending||!!page?.refreshing;
  // Circle goes back a step (as Left) while this is true: a menu, a bar, an
  // open chat, a key group or a remember-code step. On the chat list, the
  // first screen and the pairing code it leaves the app (layout.py's circle).
  globalThis.circleBack=pairing?entry.group!==null||!!mode:!!(focus||panel||stack.length>1||waiting||(crossPad&&page?.failed&&!error));
  // Once per sign-in, after Chats shows: Pulls' first list starts reading in
  // the background (it never blocks a frame, ahead.js).
  React.useEffect(()=>{
    if(direct&&!mode&&!error&&!panel&&page?.home&&!page.section&&!page.loading&&paired())warm();
  },[page,mode,error,panel]);
  // A read that something newer replaced (one read at a time) or a write
  // dropped: a Loading tab asks again, a list refreshing keeps its rows and
  // says so, a pull request still opening goes back to the list.
  React.useEffect(()=>{
    if(waiting&&!aheadPending(page.loading.wait))replace({...page,loading:{...page.loading,wait:null}});
    else if(page?.refreshing&&!aheadPending(page.refreshing.key))replace(notUpdated(page,'Not updated. Refresh to try again.'));
    else if(panel?.pending&&!aheadPending(panel.pending)){show(null);setError('Not opened. Try again.');}
  });
  // Home lists (rows, header, chips and bar) take padCross (the SDK's
  // keys.h): Cross arrives as 'cross' or runs the selected Pressable, Right
  // stays Right, so Left/Right can switch tabs or move along the bar and the
  // chips. Menus, chats and errors keep Cross as Right. An SDK without
  // padCross (no readerBarCross from the adapter) keeps Right as Cross.
  const listPad=crossPad&&!!page?.home&&!panel&&!error&&!pairing;
  const barCross=listPad&&inBar;
  const strip=focus==='filters'&&page?.section&&chips(page).length>0&&!page.failed;
  globalThis.padCross=listPad;
  // What is on screen, by fixed name only, for recover.jsx's note if a
  // component throws while drawing it.
  globalThis.t3Screen=direct&&(!paired()||mode)?'pair':error?'error':
    panel?(panel.pending?'loading':panel.pad?'pad':panel.editing?(panel.search||panel.comment||panel.command?'editing':'compose'):
      panel.preview?'preview':panel.detail?'detail':panel.review?'review':'menu'):
    focus?(inBar?'bar':'filters'):!page?'connect':page.loading?'loading':
    chat?(page.older?'older':'chat'):page.section?'section':'chats';
  testBreak('App');
  function replace(next){setStack([...stack.slice(0,-1),next]);setStale(false);setError('');}
  function open(thread){
    setModel(null);
    try{setStack([page,conversation(thread)]);setError('');setStale(false);}
    catch(e){setError(short(clean(e.message),90));}
  }
  function filter(label,match,action={type:'select',tab:'threads'}){
    const all=page.all||page.rows, {loading,...base}=page;
    dispatch(action);
    replace({...base,section:null,all,match,index:0,title:label,rows:all.filter(match)});
    show(null);
  }
  function startDraft(){
    setFocus(null);
    if(!page.projects.length){setError('Create a project in T3 first.');return;}
    const current=page.rows[page.index]?.project?.id;
    const projects=[...page.projects].sort((a,b)=>Number(b.id===current)-Number(a.id===current));
    show(choices('New thread / Project',projects.map(p=>p.title),{newProjects:projects}));
  }
  // Keep Pulls in the signed-in screen stack. Never retain the old Chats
  // rows or project list when a manual refresh replaces them.
  function refreshChats(){
    stopChats();
    const fresh=chats(), pulls=page.section==='pullRequests'?page:page.slots?.pullRequests;
    if(pulls && !pulls.failed && Date.now()-pulls.fetchedAt<300000){
      const {slots,...list}=pulls;
      fresh.slots={pullRequests:{...list,all:fresh.rows,projects:fresh.projects,environment:fresh.environment}};
    }
    replace(fresh);
  }
  function workspace(){
    const {slots,...current}=page;
    // (A tab still waiting for its list is never kept.)
    return page.loading?{...slots}:{...slots,[page.section||'threads']:current};
  }
  function sectionTitle(tab,value,options){
    return {pullRequests:'Pulls',issues:'Issues',usage:'Usage'}[tab]+' / '+
      (tab==='usage'?(value==='limits'?'Limits':(value||period)+'d'):options?.query||options?.involvement||value||'open');
  }
  // The tab always opens, even when its list fails. The read blocks the frame
  // it runs in, so this frame only shows the tab (its title, bar and Loading)
  // and asks for the next one at once (frameSoon); that frame, whatever key it
  // carries, runs the read (finishSection), once.
  // fresh: read again even if this sign-in kept the list (direct.js readList).
  function loadSection(tab,value,cursors,options,fresh=false){
    if(isSharedSlotTab(tab))setLastShared(tab);
    setFocus(null);
    show(null);
    dispatch({type:'select',tab});
    replace({home:true,environment:page.environment,projects:page.projects,all:page.all||page.rows,index:0,slots:workspace(),
      section:tab,rows:[],title:sectionTitle(tab,value,options),loading:{tab,value,cursors,options,fresh,from:page.loading?.from??page}});
  }
  // A failed list keeps the tab's title and bar with the reason, Right tries
  // the same read again and Left returns to the page it came from (failed, back).
  // Pulls asks ahead.js first: a read of this list already under way in the
  // background is waited for (wait: Loading stays, keys work, settleAhead
  // brings it), one that landed shows, and a kept list past its five minutes
  // shows at once while it reads again (refreshing). got: what landed.
  function finishSection(got){
    const {tab,value,cursors,options,fresh,from,front}=page.loading;
    let next;
    try{
      let answer=got?.answer||null,refreshing=null;
      if(got?.error)throw got.error;
      if(!got&&!front&&direct&&tab==='pullRequests'){
        const way=pullsPlan(listPayload(value,cursors,options),fresh);
        if(way.mode==='wait'){replace({...page,loading:{...page.loading,wait:way.key}});return;}
        answer=way.answer||null;
        if(way.mode==='stale')refreshing={key:way.key,args:[value,cursors,options]};
      }
      next=tab==='usage'?usage(value||period):listing(tab,value,cursors,options,fresh,answer);
      if(refreshing)Object.assign(next,{refreshing,notice:'Refreshing...'});
    }
    catch(e){
      if(direct&&!paired()){later.current=null;setStack([]);setError(short(clean(e.message),70));return;}
      next={section:tab,rows:[],state:value,options,failed:[value,cursors,options],back:from.failed?from.back:from,
        title:sectionTitle(tab,value,options),notice:short(clean(e.message),120)};
    }
    const {loading,...shown}=page;
    replace({...shown,...next,days:next.limits?from.days||period:next.days,tokens:tab==='usage'&&(options?.tokens??from.tokens)});
  }
  // A Pulls read in the background landed (ahead.js). The Loading waiting
  // for it shows it, a list showing its old rows (here or kept for its tab)
  // takes the new ones and keeps the selected pull request. Anything else
  // moved on: the list is only kept (direct.js), never shown over another
  // screen. True when the screen changed.
  // A pull request opening (panel.pending) shows when it lands, or goes back
  // to the list with the reason. T3 refusing the session signs out.
  function settleAhead(){
    const got=takeAhead();
    if(!got||!page)return false;
    if(got.signedOut&&direct&&!paired()){
      later.current=null;show(null);setFocus(null);setStack([]);
      setError(short(clean(got.error?.message||'Sign-in expired or revoked. Pair again.'),70));
      return true;
    }
    if(got.kind==='detail'){
      if(panel?.pending!==got.key)return false;
      const {ref,after,posted,refresh}=panel;
      if(got.again){
        // The native side never took it: read in front (the invalidate only
        // if it was not sent).
        try{const next=loadDetail('pullRequests',ref,refresh&&!got.wrote);show(after?{...next,title:after}:next);}
        catch(e){detailFailed(e,posted);}
      }
      else if(got.error)detailFailed(got.error,posted);
      else {const next=pullPanel(ref,got.answer);show(after?{...next,title:after}:next);}
      return true;
    }
    if(page.loading?.wait===got.key){
      // The native side never took it: read it in front.
      if(got.again)replace({...page,loading:{...page.loading,wait:null,front:true}});
      else finishSection(got);
      return true;
    }
    const refreshed=list=>{
      if(list?.refreshing?.key!==got.key)return null;
      if(!got.answer)return notUpdated(list,got.again?'Not updated. Refresh to try again.':'Not updated. '+clean(got.error?.message));
      const {refreshing,refreshFailed,...rest}=list;
      const next=listing('pullRequests',...refreshing.args,false,got.answer);
      const was=list.rows[list.index], at=was?next.rows.findIndex(r=>r.number===was.number&&r.repository===was.repository):-1;
      return {...rest,...next,index:at>=0?at:Math.min(list.index,Math.max(0,next.rows.length-1))};
    };
    const here=refreshed(page), kept=!here&&refreshed(page.slots?.pullRequests);
    if(!here&&!kept)return false;
    setStack([...stack.slice(0,-1),here||{...page,slots:{...page.slots,pullRequests:kept}}]);
    return true;
  }
  // A list that refreshed with its rows on screen and failed keeps them, with why.
  function notUpdated(list,why){
    const {refreshing,...rest}=list;
    return {...rest,refreshFailed:true,notice:short(why,120)};
  }
  function reloadSection(){
    if(page.failed)loadSection(page.section,...page.failed,true);
    else if(page.section==='pullRequests'&&refreshPulls(page.state,page.options))return;
    else loadSection(page.section,page.section==='usage'?(page.limits?'limits':page.days):page.state,null,page.options,true);
  }
  // Refresh and the active Pulls tab again: the rows stay (selection too)
  // while the list reads again in the background. False when it cannot
  // (no rows on screen, or no native side): then Loading reads it as before.
  function refreshPulls(state,options){
    if(!direct||page.section!=='pullRequests'||page.failed||page.loading||!page.rows.length)return false;
    const args=[state,null,options];
    let way;
    try{way=pullsPlan(listPayload(...args),true);}
    catch(e){
      if(!paired()){setStack([]);setError(short(clean(e.message),70));return true;}
      throw e;
    }
    if(way.mode!=='wait')return false;
    setFocus(null);show(null);
    const {refreshFailed,...list}=page;
    replace({...list,refreshing:{key:way.key,args},notice:'Refreshing...'});
    return true;
  }
  // Pull requests open in the background (ahead.js): a Loading page that
  // Back leaves (to the list) and L1/R1 switch tabs from. after: its title
  // once open ('Posted #7').
  function openItem(item,refresh=false,{after,posted=false}={}){
    if(direct&&page.section==='pullRequests'){
      const ref=pullRef(item);
      let way;
      try{way=openDetail(ref,refresh);}
      catch(e){detailFailed(e,posted);return;}
      if(way.mode==='wait'){
        show({title:after||'#'+ref.number,pending:way.key,ref,refresh,after,posted,
          hint:[[crossPad?'circle':'left','Back'],['L1R1','Tabs']]});
        return;
      }
    }
    try{const next=loadDetail(page.section,item,refresh);show(after?{...next,title:after}:next);}
    catch(e){detailFailed(e,posted);}
  }
  function detailFailed(e,posted){
    if(direct&&!paired()){show(null);setStack([]);setError(short(clean(e.message),70));return;}
    if(posted){show(choices('Comment posted',['Refresh to see it'],{readOnly:true,parent:null}));return;}
    show(null);setError(short(clean(e.message),90));
  }
  function selectTab(action){
    setFocus(null);
    if(isSharedSlotTab(action.tab))setLastShared(action.tab);
    if(direct&&action.tab!==(page.section||'threads')&&page.slots?.[action.tab]&&!page.slots[action.tab].failed){
      dispatch(action);
      replace({...page.slots[action.tab],slots:workspace()});
      return;
    }
    // The default Pulls list again while it shows: refresh it in place.
    if(direct&&action.tab==='pullRequests'&&page.section==='pullRequests'&&
      listKey(listPayload(page.state,null,page.options))===listKey(listPayload())&&refreshPulls(page.state,page.options))return;
    if(direct&&action.tab!=='threads')return loadSection(action.tab,undefined,null,undefined,action.tab===page.section);
    if(action.tab==='threads')filter('Chats',()=>true);
    else if(action.tab==='pullRequests')filter('Pulls',t=>!!t.pr,action);
  }
  function create(panel){
    const created=launchThread(panel.draft,panel.text,newT3RequestId(),panel.file);
    const all=page.all||page.rows;
    const home={...page,section:null,slots:undefined,all:undefined,match:undefined,index:0,title:'Chats',rows:[created,...all.filter(t=>t.id!==created.id)]};
    dispatch({type:'select',tab:'threads'});
    setModel(null);
    setStack([home]);
    try{setStack([home,conversation(created)]);}
    catch{setError('Thread created. Refresh Chats to open it.');}
  }
  function browse(parent,directoryPath=''){
    if(!globalThis.workspaceAccess||!page.cwd)return;
    const result=rpc('projects.listEntries',{cwd:page.cwd,directoryPath});
    const entries=result.entries.filter(e=>!e.path.startsWith('/')&&!e.path.includes('\\')&&
      e.path.split('/').every(part=>part&&part!=='.'&&part!=='..'));
    const labels=entries.map(e=>clean(e.path.split('/').pop())+(e.kind==='directory'?'/':''));
    const title=directoryPath||'Workspace';
    show(labels.length?choices(title+(result.truncated?' / partial':''),labels,{entries,parent}):
      choices(title,['Empty directory'],{readOnly:true,parent}));
  }
  function previewText(title,info,text,markdown=false){
    const parts=[...textPages(text.replace(/\r\n?/g,'\n').replace(/\t/g,'  ')||'(empty)')];
    show({title,parent:panel,part:0,preview:{info,markdown,parts}});
  }
  // Search and filters for the current home list (Left on the list, or Right
  // on the filter button in the header).
  function openFilters(){
    setFocus(null);
    if(page.section)show(choices(page.title,page.section==='usage'?
      ['Last 7 days','Last 30 days','Today','Last 90 days']:['Open','Closed','All',...(page.section==='pullRequests'?['Merged']:[]),...(page.next?['Next page']:[]),'Search','Authored',...(page.section==='pullRequests'?['Reviewing','Refresh']:['Assigned','Mentioned'])],{section:page.section}));
    else show(choices('Chats',['Search','Working','Approvals','Pull requests','Projects','All chats / refresh'],{filters:true}));
  }
  // The header picker on Pulls and Issues (upstream SharedSlotTitle): the
  // shared bar slot then holds the one picked.
  function pickShared(){
    setFocus(null);
    const tabs=['pullRequests','issues'], current=tabs.indexOf(page.section);
    show(choices('Switch list',['Pull requests','Issues'],{sharedSlot:tabs,checked:current,index:Math.max(0,current)}));
  }
  function pickChip(){
    setFocus(null);
    if(page.section==='usage'){
      if(chip===3)openFilters();
      else if(chip===2)loadSection('usage','limits');
      else if(page.limits)loadSection('usage',page.days,null,{tokens:chip===1});
      else replace({...page,tokens:chip===1});
    }else if(chip===0)openFilters();
    else if(chip===1)show(choices('State',['Open','Closed',...(page.section==='pullRequests'?['Merged']:[]),'All'],{section:page.section}));
    else if(chip===2&&page.section==='issues')show(choices('Involvement',['All issues','Assigned','Mentioned','By you'],{involvement:['all','assigned','mentioned','authored']}));
    else if(chip===2)show(choices('Involvement',['All PRs','Your review','By you'],{involvement:['all','reviewing','authored']}));
    else if(chips(page)[chip]==='Reset')loadSection(page.section,'open');
    else {
      const field=chip===3?'labels':'author';
      show(choices(chip===3?'Labels':'Author',[chip===3?'Enter label':'Enter author','Clear'],{qualifier:field}));
    }
  }
  function setQualifier(field,text){
    const filters={...page.options?.filters};
    if(text)filters[field]=field==='labels'?[[text]]:text;
    else delete filters[field];
    loadSection(page.section,page.state,null,{...page.options,filters});
  }
  function settings(){
    setFocus(null);
    show(choices('Settings',[expanded?'Collapse tool activity':'Expand tool activity','Refresh chats',
      'Live updates / '+(autoRefresh?'On':'Off'),...(direct?['Usage default / '+period+' days','Providers','Connection',
        'Remember this console / '+({kept:'Stay signed in',locked:'Local code'}[sessionMode()]||'Off'),'Sign out']:[])],
      {settings:true}));
  }
  function terminal(parent,observe=false){
    const session={threadId:page.id,terminalId:'fruitbasket'};
    const result=observe?rpc('terminal.observe',{...session,maxHistoryBytes:8192}):
      rpc('terminal.open',{...session,cwd:page.cwd,cols:32,rows:20});
    const text=clean(terminalText(result.history));
    const target=result.supportsConditionalWrites&&result.pid?{...session,expectedPid:result.pid}:null;
    show({title:'Terminal',review:true,output:true,target,parent,text:text||result.status});
  }
  function input(value){
    const text=value.trim();
    if(!text){show(panel.parent??null);return;}
    if(/[^\x20-\x7e\n]/.test(text)){
      show(null);setError('Preview supports plain English characters only.');return;
    }
    if(panel.command){
      if(text.includes('\n'))throw Error('Enter a single line.');
      show({review:true,title:'Review command',command:panel.command,text,parent:panel.parent});
    }else if(panel.search&&page.section){
      if(text.length>200||text.includes('\n'))throw Error('Use a single line up to 200 characters.');
      if(panel.qualifier)setQualifier(panel.qualifier,text);
      else loadSection(page.section,page.state,null,{...page.options,query:text});
    }else if(panel.search){
      const query=text.toLowerCase();
      filter(text,t=>(t.title+' '+(t.project?.title||'')).toLowerCase().includes(query));
    }else if(panel.comment)show({review:true,comment:panel.comment,parent:panel.parent,title:panel.title,text});
    else show({review:true,file:panel.file,title:panel.draft?'New thread':'New message',draft:panel.draft,text});
  }
  onButton=raw=>{
    if(globalThis.desktopTest===true&&raw==='t3break'){globalThis.t3Break=globalThis.inputText;return;}
    // (A late Circle from a step that's gone: never Left's Filters on a list.)
    if(raw==='circle'&&!globalThis.circleBack)return;
    if(address){
      const key=controlKey(raw);
      const {text,group,index}=address;
      if(address.saved||!['up','down','left','right','typed','failed'].includes(key))return;
      setError('');
      const a={...address,problem:''};   // (the saved file's problem shows until a key)
      if(key==='typed'){const t=typed.current;typed.current=null;submitAddress(t);return;}
      if(key==='failed'){setAddress({...a,group:null,index:1});setError("The keyboard didn't open. Use the buttons instead.");return;}
      if(key==='left'){
        if(group!==null)setAddress({...a,group:null,index:group+1});
        else if(text)setAddress({...a,text:text.slice(0,-1)});
        else if(address.change)setAddress(null);
        return;
      }
      const count=group===null?addressRows.length:addressGroups[group].length;
      if(key==='up'||key==='down')setAddress({...a,index:(index+(key==='up'?-1:1)+count)%count});
      else if(group!==null)setAddress({...a,text:(text+addressGroups[group][index]).slice(0,21),group:null,index:group+1});
      else if(addressRows[index]==='Save')submitAddress(text);
      else if(index>0)setAddress({...a,group:index-1,index:0});
      // (index 0: Cross or Right opens the PS5 keyboard, mount.js)
      return;
    }
    // A Pulls read in the background (ahead.js): 'async' when the adapter saw
    // it land, else any key moves it on. Once it changed the screen, a press
    // that came with it works on the result in the frame after ('load').
    if(raw==='async'||raw!=='load'&&globalThis.readerAhead===true){
      if(settleAhead()){
        if(!['async','poll','open'].includes(raw))later.current=raw;
        return;
      }
      if(raw==='async')return;
    }
    // A Loading tab runs its one read in the next frame, whatever key that
    // frame carries (the adapter's 'load' when idle). A press that came first
    // waits for the result and then works on it, in the frame after ('load').
    // (Not while it waits for the read in the background: keys work then.)
    if(page?.loading&&!page.loading.wait&&!(direct&&(!paired()||mode))){
      if(!['load','poll','open'].includes(raw))later.current=raw;
      finishSection();
      return;
    }
    if(connecting){
      if(!['load','poll','open'].includes(raw))later.current=raw;
      setConnecting(false);
      try{setStack([chats()]);setError('');}
      catch(e){
        if(direct&&!paired()){setStack([]);setError(short(clean(e.message),70));}
        else setError(short(clean(e.message),90));
      }
      return;
    }
    if(raw==='load'){
      raw=later.current;later.current=null;
      globalThis.readerLoad=globalThis.frameSoon=false;   // (in case nothing renders)
      if(!raw)return;
    }
    const key=controlKey(raw);
    try{
      if(direct&&(!paired()||mode)){
        if(key==='poll'||key==='open')return;
        const {code,group,index}=entry;
        const rows=pairRows(mode);
        const count=group===null?rows.length:alphabet[group].length;
        setError('');
        // The PS5 keyboard: closed without text changes nothing; one that
        // won't open leaves the controller's groups selected.
        if(key==='cancel')return;
        if(key==='failed'){setEntry({...entry,group:null,index:1});setError("The keyboard didn't open. Use the letters instead.");return;}
        if(key==='typed'){
          const t=typed.current;typed.current=null;
          const c=typedCode(t);
          if(!c){setEntry(initialPair);setError("That isn't a 12-character code. Try again.");return;}
          enterCode(c);
          return;
        }
        if(key==='left'&&!code&&group===null&&mode){
          firstCode.current='';setMode('');return;
        }
        // Back from a group, or erase: the first group stays selected (the
        // keyboard once the code is empty again).
        if(key==='left'){
          const rest=group===null?code.slice(0,-1):code;
          setEntry({code:rest,group:null,index:group===null&&!rest?0:1});
        }
        else if(key==='right'&&code.length===12)enterCode(code);
        else if(code.length<12){
          if(key==='right'){
            if(group!==null)setEntry({code:code+alphabet[group][index],group:null,index:1});
            else if(rows[index]===changeAddress)setAddress({...initialAddress,change:true});
            else if(index>0)setEntry({code,group:index-1,index:0});
            // (index 0: Cross or Right opens the PS5 keyboard, mount.js)
          }
          if(key==='up'||key==='down')setEntry({...entry,index:(index+(key==='up'?-1:1)+count)%count});
        }
        return;
      }
      if(key==='open'){
        setFocus(null);show(null);
        if(chat)replace(conversation(page));
        else if(!page){setError('');setConnecting(true);}
        return;
      }
      if(key==='chatsPoll'){
        if(!liveList)return;
        try{
          const data=pollChats();
          if(!data)return;
          const fresh=chats(data);
          const rows=page.match?fresh.rows.filter(page.match):fresh.rows;
          const selected=rows.findIndex(t=>t.id===page.rows[page.index]?.id);
          const index=selected<0?Math.max(0,Math.min(page.index,rows.length-1)):selected;
          replace({...page,projects:fresh.projects,environment:fresh.environment,
            all:page.match?fresh.rows:undefined,rows,index});
        }catch(e){
          if(!paired())throw e;
          setStale(true);
        }
        return;
      }
      if(key==='poll'){
        if(panel?.output)terminal(panel.parent,true);
        else if(globalThis.readerLive)replace(conversation(page));
        return;
      }
      // Home lists. L1/R1 switch the main tabs from anywhere on the list, and
      // Left/Right too wherever nothing else uses them (rows, New thread, the
      // header). Tabs stop at Chats; one step past the last list (Usage)
      // opens Settings, where L1 comes back and R1 stays. No wrap.
      // Rows: Up/Down move, Cross opens once, Up on the first row reaches
      // New thread (Chats, direct) or the chips (Pulls, Issues, Usage), then
      // the header: Chats' filter button, or the Pulls / Issues picker.
      // Down on the last row reaches the bar (Chats, Pulls or Issues, Usage,
      // Settings): Left/Right move and stop at its ends, Cross opens, Up or
      // Circle return to the row selected before, Down stays put. Circle on
      // the header or chips returns to the rows too.
      // Without padCross (crossPad false) Cross is the SDK's Right: then Right
      // opens and Left goes back or opens the filters, as before.
      const switchTab=step=>{
        const at=lists.indexOf(tabs.selectedTab);
        if(step>0&&at===lists.length-1){settings();return;}
        const next=at<0?lists[0]:lists[at+step];
        if(!next||next===tabs.selectedTab&&at>=0)return;
        setFocus(null);
        selectTab({type:'select',tab:next});
      };
      const picks=raw==='cross'||!crossPad&&key==='right';
      // The D-pad's own Left/Right only: Cross arrives as key 'right' (controlKey)
      // and must still pick (Usage Details, Limits Refresh), never switch tabs.
      const tabKey=key==='pageUp'||key==='pageDown'||crossPad&&(raw==='left'||raw==='right');
      const tabStep=key==='pageUp'||key==='left'?-1:1;
      // Pulls waiting for its read in the background: Circle (or Left
      // without padCross) goes back to the page it came from, the tab keys
      // switch tabs, the rest wait for the list. The read goes on (kept when
      // it lands).
      if(page?.loading?.wait){
        if(raw==='circle'||key==='left'&&!crossPad){
          const {from}=page.loading;
          dispatch({type:'select',tab:from.section||'threads'});
          replace(from);
        }
        else if(tabKey)switchTab(tabStep);
        return;
      }
      // A pull request opening: Back (Circle or Left, as on its page) leaves
      // it, L1/R1 switch tabs, the rest wait. The read goes on
      // (opening it again joins it) and is dropped when it lands elsewhere.
      if(panel?.pending){
        if(raw==='circle'||key==='cancel'||key==='left')show(null);
        else if(key==='pageUp'||key==='pageDown'){show(null);switchTab(tabStep);}
        return;
      }
      if(strip){
        if(raw==='circle'||key==='down')setFocus(null);
        else if(picks)pickChip();
        else if(key==='left'||key==='right')setChip(Math.max(0,Math.min(chips(page).length-1,chip+(key==='left'?-1:1))));
        else if(key==='up'&&picker)setFocus('title');
        else if(key==='pageUp'||key==='pageDown')switchTab(tabStep);
        return;
      }
      if(focus==='title'){
        if(picks)pickShared();
        else if(raw==='circle'||!crossPad&&key==='left')setFocus(null);
        else if(key==='down'){setChip(0);setFocus('filters');}
        else if(tabKey)switchTab(tabStep);
        return;
      }
      if(focus==='new'){
        // Cross runs the button's Pressable; a raw Cross (no Pressable hit) lands here.
        if(picks)startDraft();
        else if(raw==='circle'||!crossPad&&key==='left')setFocus(null);
        else if(key==='down')setFocus(page.rows.length?null:'threads');
        else if(key==='up')setFocus('filters');
        else if(tabKey)switchTab(tabStep);
        return;
      }
      if(focus==='filters'){
        if(picks)openFilters();
        else if(raw==='circle'||!crossPad&&key==='left')setFocus(null);
        else if(key==='down')setFocus(newThread?'new':null);
        else if(tabKey)switchTab(tabStep);
        return;
      }
      if(focus){
        const targets=[...lists,'settings'];
        const openBar=()=>{
          setFocus(null);
          if(focus==='settings')settings();
          else selectTab({type:'select',tab:focus});
        };
        // Cross is raw here: the bar's Pressables aren't selected while
        // padCross is on (mobile/tabs.jsx), so it arrives here once.
        if(picks){openBar();return;}
        if(raw==='circle'||key==='up'||key==='fastUp'||!crossPad&&key==='left'){setFocus(null);return;}
        const move=crossPad?key==='left'||key==='right':key==='pageUp'||key==='pageDown';
        if(move){
          const next=targets.indexOf(focus)+(key==='left'||key==='pageUp'?-1:1);
          setFocus(targets[Math.max(0,Math.min(targets.length-1,next))]);
          return;
        }
        if(key==='pageUp'||key==='pageDown')switchTab(tabStep);
        return;
      }
      if(panel){
        if(panel.pad){padKey(panel,key,next=>next?.review?input(next.text):show(next));return;}
        if(key==='cancel'&&panel.comment){show(panel.parent);return;}
        if(key==='cancel' && panel.text){show({review:true,file:panel.file,title:panel.draft?'New thread':'New message',draft:panel.draft,text:panel.text});return;}
        // Back from the warning lands on Not now / Off, so Right there never reopens it.
        if(panel.stay&&(key==='left'||key==='cancel')){show({...panel.parent,index:0});return;}
        // One level back. A send or permission confirmation goes back to its
        // preview, so Left never drops a draft from there.
        if(key==='left'||key==='cancel'){show(panel.parent??panel.reviewPage??null);return;}
        if(panel.output&&key==='right'){
          show(choices('Terminal',panel.target?['Refresh','Enter command',...Object.keys(terminalKeys)]:['Refresh'],{consoleMenu:true,parent:panel}));return;
        }
        if(panel.consoleMenu&&key==='right'){
          if(!panel.index)terminal(panel.parent.parent,true);
          else if(panel.index>1){
            const label=panel.rows[panel.index].title;
            show(choices('Send '+label+'?',['Cancel','Send'],{execute:panel.parent.target,control:terminalKeys[label],parent:panel}));
          }
          else show({editing:true,title:'Command',command:panel.parent.target,parent:panel});
          return;
        }
        if(panel.command&&panel.review&&key==='right'){
          show(choices('Run command?',['Cancel','Run'],{execute:panel.command,text:panel.text,parent:panel.parent}));return;
        }
        if(panel.execute&&key==='right'){
          if(!panel.index){show(panel.parent);return;}
          show(null);
          rpc('terminal.write',{...panel.execute,data:panel.control??(panel.text+'\r')});
          terminal(panel.parent.parent.parent,true);return;
        }
        if(panel.preview){
          if(key==='right'){
            // The last part stays put: Left is the one way back.
            if(panel.part+1<panel.preview.parts.length)show({...panel,part:panel.part+1});
          }
          return;
        }
        if(panel.entries&&key==='right'&&globalThis.workspaceAccess){
          const {path,kind}=panel.entries[panel.index];
          if(kind==='directory')browse(panel,path);
          else {
            const file=rpc('projects.readFile',{cwd:page.cwd,relativePath:path});
            previewText(path.split('/').pop(),file.byteLength+' bytes'+(file.truncated?' / partial':''),file.contents,/\.md(x|own)?$/i.test(path));
          }
          return;
        }
        if(panel.files&&key==='right'){
          const file=panel.files[panel.index];
          show({title:short(clean(file.name)||'Attachment',26),preview:previewAttachment(file),part:0,parent:panel});
          return;
        }
        if(panel.detail){
          if(key==='right'){
            const d=panel.detail;
            const actions=[];
            if(!panel.pull&&d.writable&&d.capabilities.comment&&d.viewerPermissions.comment)
              actions.push(...(d.commentAudiences?['Internal note','Public reply']:['Add comment']));
            if(panel.pull&&!panel.patch){
              if(d.capabilities?.comment&&d.viewerPermissions?.comment)actions.push('Add comment');
              actions.push('Discussion','View diff');
              if(d.headSha&&d.state==='open'){
                for(const verdict of d.viewerPermissions?.verdicts||[])
                  if(d.capabilities?.review?.verdicts?.includes(verdict)){
                    if(verdict==='approve')actions.push('Approve review');
                    if(verdict==='request-changes')actions.push('Request changes');
                  }
              }
            }
            if(panel.pull&&!panel.patch){
              if(parts(d)[panel.part].threadId&&d.capabilities?.review?.reply&&d.viewerPermissions?.comment)actions.push('Reply');
              if(mergeMethods(d).length)actions.push('Merge');
            }
            if(panel.patch&&changedLines(panel).length)actions.push('Comment on line');
            if(panel.cursor)actions.push('More changes');
            if(panel.part+1<parts(d).length)actions.push('Next part');
            if(panel.part)actions.push('Previous part');
            if(d.commentsCursor)actions.push('Older comments');
            if(!panel.pull&&d.writable&&d.viewerPermissions.setState&&d.states?.some(s=>s.name!==d.state.name))actions.push('Change state');
            actions.push('Refresh');
            show(choices(panel.title,actions,{parent:panel,detailActions:true}));
          }
          return;
        }
        if(panel.readOnly&&key==='right'){show(panel.parent);return;}
        if(panel.states&&key==='right'){
          const state=panel.rows[panel.index].title;
          show(choices(panel.parent.title+' / '+state+'?',['Cancel','Change state'],{parent:panel.parent,state,confirm:true}));
          return;
        }
        if(panel.state&&key==='right'){
          if(!panel.index){show(panel.parent);return;}
          try{changeState(panel.parent.detail,panel.state);}
          catch{show(choices('State unconfirmed',['Refresh before retrying'],{readOnly:true,parent:panel.parent}));return;}
          openItem(page.rows[page.index],true);
          return;
        }
        if(panel.lines&&key==='right'){
          const {line,label,text}=panel.lines[panel.index],prev=panel.parent;
          show({editing:true,title:'Comment on line',parent:prev,comment:{item:prev.detail,ref:prev.ref,line,target:label+' '+text}});
          return;
        }
        if(panel.methods&&key==='right'){
          const prev=panel.parent,d=prev.detail,method=panel.methods[panel.index];
          const menu=choices('Merge '+d.displayKey+'?',['Cancel','Merge / '+method],{parent:prev,method,confirm:true});
          menu.rows[0].subtitle=d.repository+' / '+d.baseBranch;
          menu.rows[1].subtitle=d.headBranch+' / '+d.headSha.slice(0,10);
          show(menu);return;
        }
        if(panel.method&&key==='right'){
          if(!panel.index){show(panel.parent);return;}
          const {ref,detail}=panel.parent;
          try{rpc('pullRequests.runAction',{...ref,action:'merge',mergeMethod:panel.method,expectedHeadSha:detail.headSha});}
          catch{show(choices('Merge unconfirmed',['Refresh before retrying'],{readOnly:true,parent:panel.parent}));return;}
          openItem(ref,true);return;
        }
        if(panel.detailActions&&key==='right'){
          const prev=panel.parent, action=panel.rows[panel.index].title;
          if(action==='Refresh')openItem(page.rows[page.index],true);
          else if(action==='Merge'){
            const methods=mergeMethods(prev.detail);
            show(choices('Merge method',methods,{parent:prev,methods}));
          }
          else if(action==='Comment on line'){
            const lines=changedLines(prev);
            const menu=choices('Choose changed line',lines.map(l=>l.label),{parent:prev,lines});
            menu.rows.forEach((row,i)=>row.subtitle=lines[i].text);
            show(menu);
          }
          else if(action==='Reply'){
            const {threadId,location,author}=parts(prev.detail)[prev.part];
            show({editing:true,title:'Reply',parent:prev,comment:{item:prev.detail,ref:prev.ref,threadId,target:location||author}});
          }
          else if(action==='Discussion')show(discussion(prev));
          else if(action==='View diff'||action==='More changes')show(changes(prev));
          else if(action==='Change state')show(choices('Change state',prev.detail.states.map(s=>s.name).filter(name=>name!==prev.detail.state.name),{states:true,parent:prev}));
          else if(action==='Older comments')show(older(prev));
          else if(action==='Next part'||action==='Previous part')show({...prev,part:prev.part+(action==='Next part'?1:-1)});
          else show({editing:true,title:action,parent:prev,comment:{item:prev.detail,ref:prev.ref,
            verdict:action==='Approve review'?'approve':action==='Request changes'?'request-changes':undefined,
            audience:action==='Internal note'?'internal':action==='Public reply'?'public':undefined}});
          return;
        }
        if(panel.sharedSlot&&key==='right'){
          const tab=panel.sharedSlot[panel.index];
          show(null);
          if(tab!==page.section)selectTab({type:'select',tab});
          return;
        }
        if(panel.involvement&&key==='right'){
          loadSection(page.section,page.state,null,{...page.options,involvement:panel.involvement[panel.index]});
          return;
        }
        if(panel.qualifier&&!panel.editing&&key==='right'){
          if(panel.index)setQualifier(panel.qualifier,'');
          else show({editing:true,search:true,qualifier:panel.qualifier,title:panel.rows[0].title,parent:panel});
          return;
        }
        if(panel.section&&key==='right'){
          const choice=panel.rows[panel.index].title;
          if(panel.section==='usage')loadSection('usage',[7,30,1,90][panel.index]);
          else if(choice==='Refresh')reloadSection();
          else if(choice==='Next page')loadSection(panel.section,page.state,page.next,page.options);
          else if(choice==='Search')show({editing:true,search:true,title:'Search '+page.title,parent:panel});
          else if(['Authored','Reviewing','Assigned','Mentioned'].includes(choice))loadSection(panel.section,page.state,null,{...page.options,involvement:choice.toLowerCase()});
          else loadSection(panel.section,choice.toLowerCase(),null,page.options);
          return;
        }
        if(panel.editing){
          if(key==='failed')show({...panel,editing:false,pad:true,text:panel.text||'',index:0});
          return;
        }
        // Settings sits after the last list: L1 returns to it (same row), R1 stays.
        if(panel.settings&&(key==='pageUp'||key==='pageDown')){
          if(key==='pageUp'){
            show(null);
            if(tabs.selectedTab!==lists[lists.length-1])selectTab({type:'select',tab:lists[lists.length-1]});
          }
          return;
        }
        if(panel.rows&&!panel.confirm&&(key==='pageUp'||key==='pageDown')){
          show({...panel,index:pageIndex(panel.index,panel.rows.length,key)});
          return;
        }
        if(panel.newProjects&&key==='right'){
          const project=panel.newProjects[panel.index];
          const providers=draftProviders(project.id);
          if(!providers.length)throw Error('No models enabled for this project.');
          const preferred=page.rows.find(t=>t.project?.id===project.id)?.modelSelection.instanceId;
          providers.sort((a,b)=>Number(b.instanceId===preferred)-Number(a.instanceId===preferred));
          const menu=choices('New thread / Provider',providers.map(p=>clean(p.label)),{providers,project,parent:panel});
          menu.rows.forEach((r,i)=>{r.subtitle=providers[i].instanceId+' / '+providers[i].options.length+' models';});
          show(menu);
          return;
        }
        if(panel.providers&&key==='right'){
          const {options}=panel.providers[panel.index];
          show(choices('New thread / Model',options.map(m=>clean(m.label)||m.selection.model),
            {options,project:panel.project,parent:panel}));
          return;
        }
        if(panel.options&&key==='right'){
          const draft={id:'draft',project:panel.project,projectId:panel.project.id,title:'New thread',
            environment:page.environment,modelSelection:panel.options[panel.index].selection,pullRequests:[]};
          show({editing:true,title:'New thread',draft,parent:panel});
          return;
        }
        if(panel.settings&&key==='right'){
          if(panel.index===0){expand(!expanded);show(null);}
          if(panel.index===1){dispatch({type:'select',tab:'threads'});refreshChats();show(null);}
          if(panel.index===2){setAutoRefresh(!autoRefresh);show(null);}
          if(panel.index===3){setPeriod(period===7?30:7);show(null);}
          if(panel.index===4){
            const providers=rpc('server.getConfig',{}).providers;
            const menu=choices('Providers',providers.map(p=>p.displayName||p.instanceId),{parent:panel,readOnly:true});
            menu.rows.forEach((r,i)=>{
              const p=providers[i];
              r.provider=p.driver||p.instanceId;
              r.subtitle=!p.enabled?'Disabled':!p.installed?'Not installed':(p.auth?.status||'Unknown')+' / '+p.models.length+' models';
            });
            show(menu.rows.length?menu:choices('Providers',['None configured'],{parent:panel,readOnly:true}));
          }
          if(panel.index===6)show(rememberMenu('Remember this console',panel));
          if(panel.index===7){
            const menu=choices('Sign out?',['Cancel','Sign out'],{confirm:true,logout:true,parent:panel,pickLine:true});
            menu.rows[1].subtitle='Forgets this console. Revoke in desktop T3 too.';
            show(menu);
          }
          if(panel.index===5)show(choices('Connection',[page.environment,'Unencrypted LAN','View environment','Operate tasks','View diagnostics','Change source control',...(globalThis.workspaceAccess?['View files','View terminals','Use terminals']:[])],{parent:panel,readOnly:true}));
          return;
        }
        if(panel.remember&&key==='right'){
          const pick=panel.picks[panel.index];
          if(pick==='lock')beginSave();
          else if(pick==='stay')show(stayMenu(panel));
          else {if(panel.parent)forgetSaved();show(null);}
          return;
        }
        if(panel.stay&&key==='right'){
          if(!panel.index){show({...panel.parent,index:0});return;}
          try{keepSession();}
          catch(e){
            const failed=choices('Not saved',[short(clean(e.message),60)],{readOnly:true,parent:{...panel.parent,index:0}});
            failed.rows[0].subtitle='Try again, or pick another option';
            show(failed);return;
          }
          show(null);
          return;
        }
        if(panel.logout&&key==='right'){
          if(panel.index)signOut();else show(panel.parent);
          return;
        }
        if(panel.models&&key==='right'){
          const choice=panel.models[panel.index].selection;
          setModel(choice.model===page.modelSelection.model?null:choice);
          show(null);
          return;
        }
        if(panel.projects&&key==='right'){
          const project=panel.projects[panel.index];
          filter(project.title,t=>(t.project?.id??null)===project.id);
          return;
        }
        if(panel.filters&&key==='right'){
          if(panel.index===0)show({editing:true,search:true,title:'Search chats',parent:panel});
          if(panel.index===1)filter('Working',t=>['queued','starting','running','preparing','waiting'].includes(t.status));
          if(panel.index===2)filter('Approvals',t=>t.pending);
          if(panel.index===3)filter('Pull requests',t=>!!t.pr);
          if(panel.index===4){
            const projects=[...new Map((page.all||page.rows).map(t=>[t.project?.id,t.project||{id:null,title:'No project'}])).values()];
            if(projects.length)show(choices('Projects',projects.map(p=>p.title),{projects,parent:panel}));
          }
          if(panel.index===5){dispatch({type:'select',tab:'threads'});refreshChats();show(null);}
          return;
        }
        if(panel.comment&&panel.review){
          if(key==='right')show(choices('Post '+panel.comment.item.displayKey+'?',
            ['Cancel',panel.comment.verdict?panel.title:panel.comment.audience==='internal'?'Post internal note':panel.comment.audience==='public'?'Post public reply':'Post comment','Edit'],
            {confirm:true,comment:panel.comment,text:panel.text,parent:panel}));
          return;
        }
        if(panel.comment&&panel.confirm&&key==='right'){
          const {item,ref}=panel.comment;
          if(panel.index===0)show(panel.parent.parent);
          else if(panel.index===2)show({...panel.parent,review:false,editing:true});
          else {
            try{postComment(panel.comment,panel.text);}
            catch{show(choices('Post unconfirmed',['Refresh before retrying'],{readOnly:true,parent:panel.parent.parent}));return;}
            openItem(ref||item,true,{after:'Posted '+item.displayKey,posted:true});
          }
          return;
        }
        if(panel.outbox&&key==='right'){
          const name=panel.rows[panel.index].title;
          const file=globalThis.t3Pick(name);
          if(!file){show(choices('File unavailable',['Choose another file'],{readOnly:true,parent:panel}));return;}
          show({...panel.parent.reviewPage,file:{name,sizeBytes:file.sizeBytes,upload:file.upload}});
          return;
        }
        if(panel.review){
          if(key==='right')show(choices(panel.approval?'Permission':panel.draft?'Create and send?':'Send message?',
            panel.approval?['Cancel','Decline','Allow once']:['Cancel',panel.draft?'Create and send':'Send','Edit',
              panel.file?'Remove file':'Attach file'],
            {confirm:true,draft:panel.draft,approval:panel.approval,text:panel.text,file:panel.file,reviewPage:panel}));
          return;
        }
        if(key==='up'||key==='down'){
          // Menus wrap, so Up reaches the last item at once. Confirmations
          // (Cancel first) stop at their ends instead: Up on Cancel never
          // lands on the action.
          const next=panel.index+(key==='down'?1:-1), count=panel.rows.length;
          show({...panel,index:panel.rows[0]?.title==='Cancel'?Math.max(0,Math.min(count-1,next)):(next+count)%count});
        }else if(key==='right'){
          if(panel.confirm && !panel.approval && panel.index===3){
            if(panel.file){show({...panel.reviewPage,file:null});return;}
            const names=globalThis.t3Pick().split('\n').filter(Boolean).sort();
            show(names.length?choices('Attach file',names,{outbox:true,parent:panel}):
              choices('No files up to 2 MiB',['Add files to t3reader/uploads'],{readOnly:true,parent:panel}));
          }else if(panel.confirm && !panel.approval && panel.index===2){
            show({editing:true,title:'Edit message',draft:panel.draft,text:panel.text,file:panel.file});
          }else if(panel.confirm){
            show(null);
            if(panel.index){
              if(panel.draft){create(panel);return;}
              submit(page,panel,model);
              if(!panel.approval)setModel(null);
              try{replace(conversation(page));}catch{setStale(true);}
            }
          }else if(panel.index===panel.tools){
            prepareThumbnails(activity(page.rows,!expanded).slice(-10));
            expand(!expanded);show(null);
          }
          else if(panel.tools!=null&&panel.rows[panel.index].title==='Terminal')terminal(panel);
          else if(panel.tools!=null&&panel.rows[panel.index].title==='Workspace files')browse(panel);
          else if(panel.tools!=null&&panel.rows[panel.index].title==='Thread diff'){
            const result=rpc('orchestration.getFullThreadDiff',{threadId:page.id,toTurnCount:page.checkpoint});
            const patch=[result.diff,...(result.repositories||[]).map(r=>r.name+'\n'+r.diff)].filter(Boolean).join('\n');
            previewText('Thread diff','Through turn '+result.toTurnCount,patch||'No changes');
          }
          else if(panel.attachments&&panel.rows[panel.index].title==='Attachments'){
            const files=panel.attachments;
            show(choices('Attachments',files.map(f=>short(clean(f.name)||'Attachment',60)),{files,parent:panel}));
          }
          else if(panel.tools!=null&&panel.rows[panel.index].title==='Choose model'){
            const models=readModels(page.modelSelection,page.projectId);
            if(!models.length)throw Error('No models available for this provider.');
            const checked=models.findIndex(m=>m.selection.model===editorPage.modelSelection.model);
            show(choices('Choose model',models.map(m=>clean(m.label)||m.selection.model),
              {models,checked,index:Math.max(0,checked),parent:panel}));
          }
          else if(panel.index===0)show({editing:true,title:'Compose'});
          else {
            const approval=page.approvals[panel.index-1];
            if(!approval.detail||approval.detail.length>4000||approval.title.length>256||
                /[^\x20-\x7e\n]/.test(approval.title+approval.detail))
              throw Error('Review this request on the desktop.');
            show({review:true,approval,title:'Permission',parent:panel});
          }
        }
        return;
      }
      // A tab whose list failed: Right reads it again, Left goes back without a request.
      // With padCross Cross reads it again and Circle goes back; Left/Right
      // switch tabs as on any list.
      const failedRetry=crossPad?raw==='cross':key==='right', failedBack=crossPad?raw==='circle':key==='left';
      if(page?.failed&&!error&&(failedRetry||failedBack)){
        if(failedRetry)reloadSection();
        else {dispatch({type:'select',tab:page.back.section||'threads'});replace(page.back);}
        return;
      }
      // An error over Pulls, Issues or Usage: Left returns to that list, Right reloads it (reads only).
      if(error&&page?.home&&page.section&&(key==='left'||key==='right')){
        if(key==='right')reloadSection();
        else setError('');
        return;
      }
      if(listPad&&page.home&&!page.loading&&tabKey){switchTab(tabStep);return;}
      if(key==='left'){
        if(error && stack.length>1) setError('');
        else if(stack.length>1) {setStack(stack.slice(0,-1));setStale(false);}
        // Nothing to go back to on a home list: Left opens its filters.
        else if(page&&!error)openFilters();
        else {setError('');setConnecting(true);}
        return;
      }
      if(!page || (error && stack.length===1 && !page.section)){setError('');setConnecting(true);return;}
      if(chat){
        if(key==='up' && timeline.length-page.skip>10){
          const end=timeline.length-page.skip-10;
          prepareThumbnails(timeline.slice(Math.max(0,end-10),end));
          replace({...page,skip:page.skip+10,older:true});
        }
        else if(key==='up' && page.cursor) replace(conversation(page,page.cursor));
        else if(key==='right' && !page.older && !error && !stale){
          const items=page.canWrite?['Write a message',...page.approvals.map((a,i)=>String(i+1)+'. '+clean(a.title))]:[];
          const tools=items.length;
          items.push(expanded?'Collapse tool activity':'Show tool activity');
          if(direct&&page.checkpoint)items.push('Thread diff');
          if(direct&&globalThis.workspaceAccess&&page.cwd&&page.cwd!==page.projectId)items.push('Workspace files');
          const attachments=page.rows.flatMap(m=>m.attachments||[]).reverse();
          if(direct&&globalThis.workspaceAccess&&page.cwd&&page.cwd!==page.projectId)items.push('Terminal');
          if(attachments.length)items.push('Attachments');
          if(direct&&page.canWrite)items.push('Choose model');
          const menu=choices('Thread actions',items,{tools,attachments});
          if(direct&&page.canWrite)menu.rows[items.length-1].subtitle=editorPage.modelSelection.model;
          show(menu);
        }
        else if(key==='right'||key==='latest')replace(conversation(page));
        return;
      }
      if(key==='pageUp'||key==='pageDown'){switchTab(tabStep);return;}
      if(key==='up'&&!page.index){setChip(0);setFocus(newThread?'new':'filters');return;}
      if(key==='down'&&page.index>=page.rows.length-1){setFocus(page.section||'threads');return;}
      if(!page.rows.length)return;
      if(key==='right'&&page.limits){reloadSection();return;}
      if(key==='right'&&page.section==='usage'){
        const labels=breakdown(page);
        const menu=choices(providerName(page.rows[page.index].provider),labels.map(row=>row[0]),{readOnly:true});
        menu.rows.forEach((row,i)=>row.subtitle=labels[i][1]);
        show(menu.rows.length?menu:choices('Usage',['No detail'],{readOnly:true}));
        return;
      }
      // Right or Cross on a row runs the row's own Pressable; the rest arrive here.
      if(key==='right'){
        if(page.section)openItem(page.rows[page.index]);
        else open(page.rows[page.index]);
        return;
      }
      if(key==='up'||key==='down')replace({...page,index:page.index+(key==='down'?1:-1)});
    }catch(e){
      setFocus(null);show(null);
      if(direct&&!paired()){setStack([]);setError(short(clean(e.message),70));}
      else if(chat && key==='poll')setStale(true);
      else setError(short(clean(e.message),90));
    }
  };
  if(address){
    // Circle backs out of a group, erases, or returns to pairing; on the
    // empty first screen it leaves the app.
    globalThis.circleBack=!address.saved&&(address.group!==null||!!address.text||!!address.change);
    globalThis.readerLoad=globalThis.frameSoon=false;
    return <AddressScreen state={{...address,onText}} error={error}/>;
  }
  if(pairing)return <PairScreen mode={mode} state={entry} error={error} onText={onText}/>;
  const info=error||(page?.loading||connecting?'Loading...':!page?pickKey+' to connect':'');
  const pending=page?.canWrite && page.approvals.length;
  const status=stale?'Offline':page?.older?'History':pending?'Review '+pending:!autoRefresh?'Paused':page?.status==='running'?'Working':'Live';
  const actions=chat&&!page.older&&!stale;
  const hint=panel?.hint||(page?.loading?(waiting?(crossPad?[['circle','Back'],['leftright','Tabs']]:[['left','Back'],['L1R1','Tabs']]):''):page?.failed&&!panel&&!focus&&!error?
    (crossPad?[['cross','Retry'],['circle','Back'],['leftright','Tabs']]:[['right','Retry'],['left','Back'],['L1R1','Tabs']]):
    error&&page?.home&&page.section&&!panel?[['right','Retry'],['left','Back']]:controlHints({panel,page,chat,focus,error,stale,barCross,crossPad,picker,newThread}));
  const title=panel?.title||page?.title||'T3 Code';
  // Pulls and Issues: the picker names the page and the Filters chip below
  // searches and filters, so the header drops the T3 Code label and its
  // filter button (kept while the list failed: no chips then). That leaves
  // the title, its chevron and the counter room at 256 wide.
  const pickerHeader=picker&&!panel;
  const headerFilters=!panel&&!chat&&!(pickerHeader&&!page.failed);
  return <View style={{flex:1,backgroundColor:bg,paddingHorizontal:(chat&&!panel)||(panel?.editing&&!panel.search)?0:5,paddingVertical:3,gap:6}}>
    <View style={[row,{height:chat&&!panel?36:28,gap:6,paddingHorizontal:chat&&!panel?5:0}]}>
      {chat?<SymbolView name="arrow.left" size={17} tintColor={ink}/>:!pickerHeader&&<Text style={{fontSize:16,fontWeight:'bold',color:ink}}>T3 Code</Text>}
      {chat&&!panel&&<ProviderIcon provider={page.modelSelection?.provider||page.modelSelection?.instanceId} size={16}/>}
      <View style={{flex:1}}>
        {pickerHeader?<View style={[row,{alignSelf:'flex-start',maxWidth:'100%',gap:3,height:22,paddingHorizontal:5,marginLeft:-5,borderRadius:8,
            backgroundColor:focus==='title'?'#3369ed':bg}]}>
            <Text style={{flexShrink:1,fontSize:13,color:focus==='title'?ink:gray}} numberOfLines={1}>{title}</Text>
            <SymbolView name="chevron.down" size={11} tintColor={focus==='title'?ink:gray}/>
          </View>:
          <Text style={{fontSize:13,color:chat?ink:gray}} numberOfLines={1}>{title}</Text>}
        {chat&&!panel&&<Text style={{fontSize:10,color:gray}} numberOfLines={1}>{(page.project?.title||'No project')+' / '+page.environment}</Text>}
      </View>
      {headerFilters&&<View style={[row,{gap:6,paddingHorizontal:5,height:26,borderRadius:8,backgroundColor:focus==='filters'&&!strip?'#3369ed':bg}]}>
        {page?.section!=='usage'&&<SymbolView name="magnifyingglass" size={16} tintColor={ink}/>}
        <SymbolView name="line.3.horizontal.decrease" size={16} tintColor={ink}/>
      </View>}
      {!panel&&chat&&<Dot color={pending?'#ffd28b':stale||page.older?gray:green}/>}
      <Text style={caption}>{panel?'':chat?status:page?.rows.length?(page.index+1)+'/'+page.rows.length:''}</Text>
    </View>
    <View style={{height:1,marginTop:chat&&!panel?0:-3,backgroundColor:'#202020'}}/>
    <View style={{flex:1}}>
      {info?<Text style={{color:ink,fontSize:15}}>{info}</Text>:panel?.pad?<Pad panel={panel}/>:panel?.editing&&!panel.search&&!panel.comment&&!panel.command?<Composer embedded page={editorPage} editing draft={panel.text||""} onEdit={input}/>:panel?.editing?<AppTextInput autoFocus defaultValue={panel.text} placeholder={panel.command?'Command':panel.search?panel.title:panel.comment?'Write a comment':'Ask anything'} onSubmitEditing={e=>input(e.nativeEvent.text)}/>:
        panel?.pending?<Text style={{color:ink,fontSize:15}}>Loading...</Text>:panel?.preview?<AttachmentPreview panel={panel}/>:panel?.detail?<Detail panel={panel}/>:panel?.review?<Review panel={panel} thread={panel.draft?panel.draft.project.title+' / '+panel.draft.modelSelection.instanceId+' / '+panel.draft.modelSelection.model+'\nProject root / Approval required':page.title.slice(0,256)+(model&&!panel.approval?' / '+model.model:'')}/>:panel?<Menu page={panel}/>:chat?<Chat page={page} timeline={timeline}/>:page.section?<Section page={page} chip={strip?chip:-1} focused={!focus} onSelect={openItem}/>:
        <View style={{flex:1,gap:5}}>
          {newThread&&<NewThread focused={focus==='new'} onPress={startDraft}/>}
          {page.rows.length?<Chats page={page} open={open} focused={!focus}/>:<Text style={{color:ink,fontSize:15}}>No matching chats.</Text>}
        </View>}
    </View>
    {actions&&model&&!panel&&!error&&<Text style={caption}>Next message / {model.model}</Text>}
    {actions&&page.canWrite&&!panel&&!error&&<Composer embedded page={editorPage} editing={false}/>}
    <View style={{paddingHorizontal:chat&&!panel||panel?.editing&&!panel.search?5:0}}>
      {typeof hint==='string'?<Text style={caption}>{hint}</Text>:<Hints items={hint}/>}
    </View>
    {page?.home&&!panel&&!error&&<Workspace.Provider value={{state:tabs,dispatch:selectTab,focus:inBar?focus:null,hidden:barHidden,
      settings}}>
      <AndroidWorkspaceNavigation onNewThread={startDraft} onSelect={()=>setFocus(null)}/>
    </Workspace.Provider>}
  </View>;
}
