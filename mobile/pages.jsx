import React from 'react';
import {providerName} from '../providers';
import {Dashboard,FilterStrip} from './dashboard';
import {View,Text,ScrollView} from 'react-native';
import Markdown,{textPages} from 'fruitbasket/markdown';
import {PullRequestListRow} from 'apps/mobile/src/features/pull-requests/PullRequestListRow';
import {IssueListRow} from 'apps/mobile/src/features/issues/IssueListRow';
import {mergeUsage} from 'packages/shared/src/usageMerge';
import {formatUsd,formatTokens} from 'packages/shared/src/usageFormat';
import {rpc,pullDiff,readList} from '../direct';
import {listPayload} from '../ahead';

const muted={color:'#aaa',fontSize:12}, body={color:'#eee',fontSize:14,lineHeight:19};

export function usage(days=7){
  if(days==='limits'){
    const rows=rpc('server.getConfig',{}).providers.flatMap(p=>
      (p.usageLimits?.windows||[]).map(w=>({...w,provider:p.driver||p.instanceId,name:p.displayName||providerName(p.driver||p.instanceId)})));
    return {section:'usage',limits:true,title:'Usage / Limits',rows,notice:rows.length?'':'No provider limits reported by T3.'};
  }
  const now=Date.now(), day=offset=>new Date(now-offset*86400000).toISOString().slice(0,10);
  const summary=rpc('server.getUsageSummary',{sinceDay:day(days-1),untilDay:day(0),
    timeZone:'UTC',resolution:'day',provisional:true,maxStaleMs:60000});
  const data=mergeUsage([{environmentId:'local',label:'Local',summary}],6);
  if(data.contractMismatches.length)throw Error('Incompatible T3 usage version.');
  const partial=summary.sources.some(s=>['partial','failed'].includes(s.status))||summary.accessRequests?.length;
  return {section:'usage',title:'Usage / '+days+'d',days,until:now,data,rows:data.providers,
    notice:data.costQuality.unpricedShare?'Some usage has no price':partial?'Some sources unavailable':summary.sources.some(s=>s.refreshing)?'Refreshing. Check again shortly.':''};
}

// fresh: Refresh, Retry or the active tab again, never a list kept by readList.
// answer: a list already read (ahead.js, in the background) instead of reading.
export function listing(section,state='open',cursors,options={},fresh=false,answer=null){
  const pulls=section==='pullRequests';
  const {result,failed,fetchedAt}=answer||readList(section+'.list',listPayload(state,cursors,options),fresh);
  const label=pulls?'Pulls':'Issues';
  const notice=failed||result.errors?.[0]?.message||(!result.entries.length?
    pulls&&!result.providers?.length?'No repositories in T3 with a pull request host.':
    !pulls&&!result.trackers?.some(t=>t.configured)?'No tracker configured in T3.':
    'No '+(state==='all'?'':state+' ')+label.toLowerCase()+'.':'');
  return {section,title:label+' / '+(options.query||options.involvement||state),state,options,rows:result.entries,notice,fetchedAt,
    next:Object.keys(result.nextCursors||{}).length?result.nextCursors:null};
}

function issueRef({projectId,tracker,host,scope,key}){
  return {projectId,tracker,host,scope,key};
}

// A pull request by what T3 needs to find it (a list row, or a ref again).
export function pullRef({projectId,host,repository,number}){
  return {projectId,host,repository,number};
}
// Its detail page, from pullRequests.detail's answer (read here or in the
// background, ahead.js openDetail).
export function pullPanel(ref,pr){
  return {title:'#'+ref.number,detail:{...pr,displayKey:'#'+ref.number,scope:ref.repository},ref,pull:true,part:0};
}

export function loadDetail(section,item,refresh=false){
  if(section==='pullRequests'){
    const ref=pullRef(item);
    if(refresh)rpc('pullRequests.invalidate',{reference:ref});
    return pullPanel(ref,rpc('pullRequests.detail',ref));
  }
  const detail=rpc('issues.detail',{...issueRef(item),refresh});
  return {title:detail.displayKey,detail,part:0};
}

export function older(panel){
  const item=panel.detail;
  const page=rpc('issues.comments',{...issueRef(item),cursor:item.commentsCursor});
  return {...panel,part:0,detail:{...item,comments:page.comments,commentsCursor:page.nextCursor}};
}

export function postComment({item,audience,ref,verdict,threadId,line},body){
  if(threadId)return rpc('pullRequests.replyToThread',{...ref,threadId,body});
  if(line)return rpc('pullRequests.submitReview',{...ref,expectedHeadSha:item.headSha,
    verdict:'comment',body:'',comments:[{...line,body}]});
  if(verdict)return rpc('pullRequests.submitReview',{...ref,verdict,expectedHeadSha:item.headSha,body,comments:[]});
  if(ref)return rpc('pullRequests.comment',{...ref,body});
  rpc('issues.comment',{...issueRef(item),body,audience});
}

export function changeState(item,state){
  rpc('issues.setState',{...issueRef(item),state});
}

export function discussion(panel){
  const activity=rpc('pullRequests.activity',panel.ref);
  const comments=[...activity.comments];
  for(const thread of [...activity.reviewThreads,...(activity.overviewThreads||[])])
    for(const comment of thread.comments)
      comments.push({...comment,threadId:thread.id,location:thread.path&&thread.path+':'+thread.line});
  if(activity.commentsTruncated||activity.reviewThreadsTruncated)
    comments.push({body:'T3 returned a partial discussion.'});
  return {...panel,part:comments.length?parts({...panel.detail,comments:[]}).length:0,detail:{...panel.detail,comments}};
}

export function mergeMethods(pr){
  if(!pr.headSha||pr.state!=='open'||pr.isDraft||pr.mergeability!=='mergeable'||
     !pr.capabilities?.actions?.includes('merge')||!pr.viewerPermissions?.actions?.includes('merge'))return [];
  return (pr.capabilities.mergeMethods||[]).filter(m=>pr.mergeCapabilities?.[m]===true);
}

// Only offer added/deleted lines when the patch supplies unambiguous paths and coordinates.
export function changedLines(panel){
  const pr=panel.detail, review=pr.capabilities?.review;
  if(!panel.patch||!pr.headSha||pr.state!=='open'||!review?.inlineComment||!pr.viewerPermissions?.comment||
    !review.verdicts?.includes('comment')||!pr.viewerPermissions?.verdicts?.includes('comment'))return [];
  const result=[];
  let before,after,oldLine,newLine,hunk=false;
  for(const line of pr.body.split('\n')){
    if(line.startsWith('diff --git ')){before=after=null;hunk=false;continue;}
    if(!hunk&&line.startsWith('--- ')){before=line.slice(4);continue;}
    if(!hunk&&line.startsWith('+++ ')){after=line.slice(4);continue;}
    const match=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if(match){
      oldLine=Number(match[1]);newLine=Number(match[2]);
      hunk=(before==='/dev/null'||before?.startsWith('a/'))&&(after==='/dev/null'||after?.startsWith('b/'));
      continue;
    }
    if(!hunk)continue;
    const added=line[0]==='+', deleted=line[0]==='-';
    if(added||deleted){
      const path=(after==='/dev/null'?before:after).slice(2);
      const oldPath=before==='/dev/null'?undefined:before.slice(2);
      const position=added?{kind:'added',newLine}:{kind:'deleted',oldLine};
      if(result.length>=1000)break;
      result.push({label:path+':'+(added?newLine:oldLine),text:line.slice(0,100),line:{path,oldPath,position}});
    }
    if(deleted||line[0]===' ')oldLine++;
    if(added||line[0]===' ')newLine++;
  }
  return result;
}

export function changes(panel){
  const diff=pullDiff(panel.ref,panel.cursor);
  return {...panel,part:0,patch:true,cursor:diff.nextCursor,
    detail:{...panel.detail,comments:[],body:(diff.truncated?'Partial diff\n':'')+(diff.patch||'No changes')}};
}

export function breakdown(page){
  const provider=page.rows[page.index].provider, data=page.data;
  const labels=[];
  for(const m of data.models.filter(m=>m.provider===provider))
    labels.push([m.model,formatTokens(m.totalTokens)+' tokens / '+formatUsd(m.costUsd)+(m.unpricedRecords?' + unpriced':'')]);
  for(const [title,key] of [['Input','uncachedInputTokens'],['Cached input','cachedInputTokens'],['Cache writes','cacheCreationTokens'],['Output','outputTokens'],['Reasoning','reasoningTokens']]){
    const total=data.models.filter(m=>m.provider===provider).reduce((sum,m)=>sum+m.tokens[key],0);
    labels.push([title,formatTokens(total)+' tokens']);
  }
  for(const day of [...data.daily].reverse()){
    const totals=day.byProvider.get(provider);
    if(totals)labels.push([day.day,formatTokens(totals.totalTokens)+' tokens / '+formatUsd(totals.costUsd)]);
  }
  return labels;
}

// Bound each Fabric tree, including long logs and discussions.
export function parts(item){
  const result=[];
  for(const entry of [item,...(item.comments||[])]){
    for(const text of textPages(entry.body||'No description'))
      result.push({threadId:entry.threadId,location:entry.location,author:entry.author?.login||'Unknown',audience:entry.audience,text});
  }
  return result;
}

export function Detail({panel}){
  const {detail:item,pull,part}=panel;
  const pages=parts(item);
  const current=pages[part];
  return <ScrollView style={{flex:1,gap:9}}>
    <Text style={muted}>{pull?item.repository:item.scope} / {pull?item.state:item.state.name}</Text>
    <Text style={[body,{fontWeight:'bold'}]}>{item.title}</Text>
    {pull&&<Text style={muted}>{item.headBranch} -&gt; {item.baseBranch}{'\n'}
      +{item.additions} / -{item.deletions} in {item.changedFiles} files{'\n'}
      {item.reviewDecision||'No review decision'} / {item.mergeability}{'\n'}
      {item.checks.length?item.checks.slice(0,12).map(c=>c.name.slice(0,64)+' / '+c.status).join('\n'):'No checks'}</Text>}
    <Text style={muted}>{current.author} {current.audience||''} / {part+1} of {pages.length}</Text>
    {!!current.location&&<Text style={muted}>{current.location}</Text>}
    {panel.patch?<Text style={body}>{current.text}</Text>:<Markdown text={current.text} nodeBudget={256}/>}
  </ScrollView>;
}

export function Section({page,focused,onSelect,chip}){
  const Row=page.section==='pullRequests'?PullRequestListRow:IssueListRow;
  const {rows,index,data,notice}=page;
  const limit=page.section==='pullRequests'&&notice?2:3;
  const start=Math.max(0,Math.min(index-1,rows.length-limit));
  return <View style={{gap:7}}>
    <FilterStrip page={page} chip={chip}/>
    {!!notice&&<Text numberOfLines={data?2:3} style={page.failed||page.refreshFailed?[muted,{color:'#ffb383'}]:muted}>{notice}</Text>}
    {data||page.limits?<Dashboard page={page} focused={focused}/>:rows.slice(start,start+limit).map((item,i)=>
      <Row busy={false} getActions={()=>[]} key={start+i} item={item} sidebar={false} selected={focused&&start+i===index} onSelect={onSelect}/>)}
  </View>;
}
