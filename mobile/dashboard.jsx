import {View,Text} from 'react-native';
import {SymbolView} from 'apps/mobile/src/components/ui/AppSymbol';
import {formatTokens,formatUsd} from 'packages/shared/src/usageFormat';
import {ProviderIcon,providerName,providerColor} from '../providers';

const line={flexDirection:'row',alignItems:'center',gap:5};
const label={color:'#a6a6aa',fontSize:11};
const white={color:'#f4f4f5',fontSize:13};
export function chips(page){
  if(page.section==='usage')return ['Cost','Tokens','Limits',page.days===1?'Today':(page.days||7)+'d'];
  const {involvement,filters}=page.options||{};
  const state=({open:'Open',closed:'Closed',merged:'Merged',all:'All states'})[page.state]||'Open';
  if(page.section==='issues')return ['Filters',state,({authored:'By you',assigned:'Assigned',mentioned:'Mentioned'})[involvement]||'All issues','Reset'];
  if(page.section!=='pullRequests')return [];
  return ['Filters',state,({authored:'By you',reviewing:'Your review'})[involvement]||'All PRs',
    filters?.labels?'Labels 1':'Labels',filters?.author||'Author','Reset'];
}
// A chip that differs from the default list shows lighter.
function chipActive(page,name,n){
  if(page.section==='usage')return n===(page.limits?2:page.tokens?1:0);
  const {query,involvement,filters}=page.options||{};
  return [!!query,page.state!=='open',!!involvement&&involvement!=='all',!!filters?.labels,!!filters?.author][n]&&name!=='Reset';
}
export function FilterStrip({page,chip}){
  const items=chips(page);
  if(!items.length)return null;
  const usage=page.section==='usage';
  const first=usage?0:Math.min(Math.max(0,chip-1),items.length-3);
  return <View style={{...line,height:29}}>
    {items.slice(first,first+(usage?4:3)).map((name,i)=>{
      const n=i+first, selected=n===chip;
      const active=chipActive(page,name,n);
      return <View key={n} style={{...line,flex:1,justifyContent:'center',gap:3,paddingHorizontal:4,height:27,borderRadius:14,
        backgroundColor:selected?'#3369ed':active?'#313e53':'#202022'}}>
        {!n&&!usage&&<SymbolView name="line.3.horizontal.decrease" size={12} tintColor="#eee"/>}
        <Text numberOfLines={1} style={{flexShrink:1,fontSize:11,color:selected?'#fff':active?'#a8cbff':'#dedee1'}}>{name}</Text>
        {(usage?n===3:n>0&&name!=='Reset')&&<SymbolView name="chevron.down" size={10} tintColor="#d0d0d0"/>}
      </View>;
    })}
  </View>;
}

function Chart({page}){
  const {data,days,tokens,until}=page;
  const field=tokens?'totalTokens':'costUsd';
  const daily=new Map(data.daily.map(d=>[d.day,d]));
  const dates=Array.from({length:days},(_,i)=>new Date(until-(days-i-1)*86400000).toISOString().slice(0,10));
  const peak=Math.max(0,...dates.map(date=>daily.get(date)?.[field]||0));
  const format=tokens?formatTokens:formatUsd;
  const values=[...data.providers].reverse();
  return <View style={{backgroundColor:'#1b1b1d',borderRadius:17,padding:11,gap:4}}>
    <View style={{...line,justifyContent:'space-between'}}>
      <Text style={{...white,fontWeight:'bold',fontSize:21}}>{format(data[field])}{tokens?' tokens':''}</Text>
      <Text style={label}>{tokens?formatUsd(data.costUsd):formatTokens(data.totalTokens)+' tokens'}</Text>
    </View>
    <View style={{...line,height:77,alignItems:'flex-end',gap:days>30?0:days>7?2:6}}>
      {peak?dates.map(date=>{
        const day=daily.get(date);
        return <View key={date} style={{flex:1,alignItems:'center',justifyContent:'flex-end',height:75}}>
          {values.map(p=>{
            const amount=day?.byProvider.get(p.provider)?.[field]||0;
            if(!amount)return null;
            return <View key={p.provider} style={{width:Math.min(20,days>30?1.8:days>7?5:20),height:74*amount/peak,
              backgroundColor:providerColor(p.provider),borderRadius:days>7?1:2}}/>;
          })}
        </View>;
      }):<Text style={{...label,alignSelf:'center'}}>No activity in this window.</Text>}
    </View>
    <View style={{height:1,backgroundColor:'#454548'}}/>
    <View style={{...line,justifyContent:'space-between'}}>
      <Text style={label}>{dates[0].slice(5)}</Text>
      <Text style={label}>{days===1?'Today / UTC':'Last '+days+' days'}</Text>
      <Text style={label}>{dates[days-1].slice(5)}</Text>
    </View>
  </View>;
}

export function Dashboard({page,focused}){
  const {rows,index,data,tokens}=page;
  if(page.limits){
    const first=Math.max(0,Math.min(index-1,rows.length-4));
    return <View style={{gap:6}}>
      {rows.slice(first,first+4).map((w,i)=>{
        // The phone font is ASCII-only. Draw the separator between limit names.
        const parts=w.label.split(/\s*[·•]\s*/);
        const left=Math.max(0,Math.min(100,100-w.usedPercent));
        const color=left<=10?'#ef4444':left<=30?'#f59e0b':providerColor(w.provider);
        const minutes=Math.ceil((Date.parse(w.resetsAt)-Date.now())/60000);
        return <View key={i} style={{gap:4,paddingHorizontal:10,paddingVertical:7,borderRadius:12,
          backgroundColor:focused&&index===first+i?'#243956':'#1b1b1d'}}>
          <View style={line}>
            <ProviderIcon provider={w.provider} size={15}/>
            <Text style={{...white,flex:1}} numberOfLines={1}>{w.name}</Text>
            <Text style={white}>{Math.round(left)}% left</Text>
          </View>
          <View style={{...line,justifyContent:'space-between'}}>
            <View style={{...line,flex:1}}>
              {parts.map((part,n)=><View key={n} style={{...line,flexShrink:1}}>
                {n>0&&<View style={{width:3,height:3,borderRadius:2,backgroundColor:label.color}}/>}
                <Text style={{...label,flexShrink:1}} numberOfLines={1}>{part}</Text>
              </View>)}
            </View>
            {minutes>0&&<Text style={label}>Resets in {minutes>1440?Math.ceil(minutes/1440)+'d':minutes>60?Math.ceil(minutes/60)+'h':minutes+'m'}</Text>}
          </View>
          <View style={{height:6,borderRadius:3,backgroundColor:'#404046'}}>
            <View style={{width:2.18*left,height:6,borderRadius:3,backgroundColor:color}}/>
          </View>
        </View>;
      })}
    </View>;
  }
  const limit=page.notice?1:2;
  const start=Math.max(0,Math.min(index-limit+1,rows.length-limit));
  return <View style={{gap:6}}>
    <Chart page={page}/>
    <Text style={{...white,fontWeight:'bold'}}>Providers</Text>
    {rows.slice(start,start+limit).map((p,i)=>{
      const amount=formatUsd(p.costUsd),count=formatTokens(p.totalTokens);
      const share=tokens?p.tokenShare:p.costShare;
      return <View key={p.provider} style={{...line,gap:8,borderRadius:12,paddingHorizontal:10,height:43,
        backgroundColor:focused&&start+i===index?'#243956':'#1b1b1d'}}>
        <ProviderIcon provider={p.provider} size={19}/>
        <View style={{flex:1,gap:2}}>
          <Text numberOfLines={1} style={white}>{providerName(p.provider)}</Text>
          <View style={line}>
            <View style={{width:6,height:6,borderRadius:3,backgroundColor:providerColor(p.provider)}}/>
            <Text numberOfLines={1} style={label}>{share==null?'':Math.round(share*100)+'%  '}{p.sessions} {p.sessions===1?'session':'sessions'}</Text>
          </View>
        </View>
        <View style={{alignItems:'flex-end',gap:2}}>
          <Text style={white}>{tokens?count:amount}</Text>
          <Text style={label}>{tokens?amount:count+' tokens'}</Text>
        </View>
      </View>;
    })}
  </View>;
}
