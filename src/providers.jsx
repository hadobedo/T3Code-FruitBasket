import {Text} from 'react-native';
import Codex from '@tabler/icons-react-native/IconT3Codex';
import Claude from '@tabler/icons-react-native/IconT3Claude';
import Cursor from '@tabler/icons-react-native/IconT3Cursor';
import Opencode from '@tabler/icons-react-native/IconT3Opencode';
import Pi from '@tabler/icons-react-native/IconT3Pi';
import Muse from '@tabler/icons-react-native/IconT3Muse';
import Grok from '@tabler/icons-react-native/IconT3Grok';
import Openrouter from '@tabler/icons-react-native/IconT3Openrouter';
import Antigravity from '@tabler/icons-react-native/IconT3Antigravity';
import {providerColors} from 'apps/mobile/src/features/usage/providerColors';

const marks={codex:Codex,claude:Claude,cursor:Cursor,opencode:Opencode,pi:Pi,muse:Muse,grok:Grok,openrouter:Openrouter,antigravity:Antigravity};
const colors=providerColors('dark');
const labels={codex:'Codex',claude:'Claude Code',cursor:'Cursor',opencode:'OpenCode',pi:'Pi',muse:'Muse Code',grok:'Grok',openrouter:'OpenRouter',antigravity:'Antigravity'};
function kind(provider){
  const key=String(provider||'').toLowerCase().split(/[:/._-]/)[0];
  return key==='claudeagent'?'claude':key==='codexappserver'?'codex':key;
}
export const providerName=p=>labels[kind(p)]||p||'Other';
export const providerColor=p=>colors[kind(p)]||'#a5b4ca';
export function ProviderIcon({provider,size=16,displayName}){
  const Icon=marks[kind(provider)];
  if(Icon)return <Icon size={size} color={providerColor(provider)}/>;
  return <Text style={{fontSize:Math.max(9,size*.75),color:'#c4c9d1'}}>{(displayName||provider||'?')[0].toUpperCase()}</Text>;
}
export const ProviderInstanceIcon=ProviderIcon;
