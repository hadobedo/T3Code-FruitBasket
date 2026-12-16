import React from 'react';
import {View, Text} from 'react-native';
import {describe} from './recover_note';

// If a screen throws while drawing, show this instead of freezing on the last
// picture. Nothing here touches the saved sign-in. Right remounts the app the
// same way a fresh launch does; nothing retries by itself.
const ink='#f5f5f5', gray='#a3a3a3', accent='#82adff', bg='#0a0a0a';
// Cross reaches the app as Right where the adapter sets readerCross; a raw
// 'cross' (padButtons) works the same.
const pickKey=globalThis.readerCross===true?'Cross':'Right';

// React reports errors a boundary caught through showErrorDialog. The SDK's
// version rethrows them on a timer, which would stop the app one frame later.
// Only errors this boundary caught are quieted; every other error still goes
// to the SDK unchanged.
const dialog=globalThis.modules?.['react-native/react-private-interface']?.ReactFiberErrorDialog;
if(dialog&&typeof dialog.showErrorDialog==='function'&&!dialog.t3Recover){
  const show=dialog.showErrorDialog;
  dialog.showErrorDialog=info=>info?.errorBoundary instanceof Recover?false:show(info);
  dialog.t3Recover=true;
}

// Desktop tests only (the SDK sets desktopTest in its test renderer): the
// named component throws on every draw until Retry, with a message that must
// never reach the log or the screen. (It has to keep throwing: React retries
// a failed draw once by itself before this screen takes over.)
export function testBreak(name){
  if(globalThis.desktopTest===true&&globalThis.t3Break===name)
    throw TypeError('synthetic failure: /secret/path thread text token-9f2c');
}
export default class Recover extends React.Component{
  state={failed:false,detail:'',attempts:0};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(error,info){
    // Counts this run's failures, so the log tells a first failure from one
    // that came straight back after Retry.
    this.caught=(this.caught||0)+1;
    let found={kind:'other',place:'unknown',screen:'unknown'};
    try{found=describe(error,info?.componentStack,globalThis.t3Screen);}catch{}
    const {kind,place,screen}=found;
    try{globalThis.t3RecoverNote?.(kind,place,screen,this.caught);}catch{}
    this.setState({detail:kind+' in '+place+' / '+screen});
  }
  render(){
    if(!this.state.failed)return <React.Fragment key={this.state.attempts}>{this.props.children}</React.Fragment>;
    // The app's own key handler and scroll flags belong to the screen that
    // broke. Take them over so no button reaches it and nothing polls.
    globalThis.readerScroll=false;
    globalThis.readerDetail=false;
    globalThis.readerOlder=false;
    globalThis.readerChats=false;
    globalThis.readerLive=false;
    globalThis.circleBack=false;   // Circle leaves the app from here
    // A Loading tab or the bottom bar may have broken: no idle frames asking
    // for its read, and Cross back to plain Right (the SDK's padCross).
    globalThis.readerLoad=globalThis.frameSoon=false;
    globalThis.padCross=false;
    globalThis.onButton=key=>{
      if(globalThis.desktopTest===true&&(key==='right'||key==='cross'))globalThis.t3Break=null;
      if(key==='right'||key==='cross')this.setState(s=>({failed:false,detail:'',attempts:s.attempts+1}));
    };
    return <View style={{flex:1,backgroundColor:bg,padding:16,gap:10,justifyContent:'center'}}>
      <Text style={{color:ink,fontSize:16}}>This screen stopped working</Text>
      <Text style={{color:gray,fontSize:12,lineHeight:16}}>
        If you kept your sign-in, it is still saved.
      </Text>
      <Text style={{color:gray,fontSize:12,lineHeight:16}}>
        Press {pickKey} to start T3 Code again. If this keeps coming back, close the app and open it again.
      </Text>
      {!!this.state.detail&&<Text numberOfLines={1} style={{color:gray,fontSize:10}}>{this.state.detail}</Text>}
      <Text style={{color:accent,fontSize:14}}>{pickKey} to try again</Text>
    </View>;
  }
}
