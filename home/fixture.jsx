// Phone workspace hooks shared with the offline mount test.
import { createContext, useContext, cloneElement, useState } from 'react';
import { FlatList, View } from 'react-native';
import { presentThreadLinkedPullRequests } from 'apps/mobile/src/state/thread-pr-presentation';
import { dark } from 'mobile-theme.css';
import {
  resolveSidebarRowLayout,
  MOBILE_DEFAULT_STORED_LAYOUT,
  withoutSidebarRowItem,
} from '@t3tools/client-runtime/thread-row-layout';
import { scopedThreadKey } from 'apps/mobile/src/lib/scopedEntities';

const none = () => null,
  off = () => false,
  zero = () => 0;
const unsupported = () => {
  throw Error('Disabled in the desktop HomeScreen fixture');
};
export const NativePrimaryColumnContext = createContext(null),
  NativeWorkspaceTabActivityContext = createContext(null),
  FabTopContext = createContext(null);
export const useContentTopInset = zero,
  useWorkspaceListEmptyTopInset = zero,
  usePaneRole = () => 'screen',
  useActiveNewTask = none,
  useNativeWorkspaceColumnsSupported = off,
  useNativeColumnLayoutMetrics = none,
  useNativeLayoutMetrics = none,
  useWorkspaceTabControls = none,
  useWorkspaceTabsSelector = (select) => select({ tabs: {} }),
  useSidebarRowThreadKey = (key) => key,
  useSafeAreaInsets = () => ({ left: 0, top: 0, bottom: 0, right: 0 }),
  useAndroidFloatingTabs = off,
  useAdaptiveWorkspaceLayout = () => ({ layout: { usesSplitView: false } }),
  useFabScroll = none,
  useSearchScrollRestoration = none,
  useThreadJumpShortcuts = none,
  holdLaunchSplashForHomeRows = () => undefined,
  settleLaunchSplashHomeRows = none,
  useNavigation = () => ({ navigate: unsupported, dispatch: unsupported });
export const GestureDetector = ({ children }) => children,
  SwipeableScrollGateProvider = GestureDetector,
  useNativeGesture = none,
  useSwipeableScrollGate = () => ({ swipeEnabled: false }),
  useHoverGesture = () => ({ hovered: false });

// Keep the controller's order: Home otherwise re-sorts each small window.
// A single LAN server still needs a machine label on the phone.
export function AnimatedLegendList({data,renderItem,keyExtractor,ref,style}){
  const {threads,machine,selectedThreadKey}=useContext(NativePrimaryColumnContext);
  const order=new Map(threads.map((t,i)=>[t.id,i]));
  const items=[...data].sort((a,b)=>order.get(a.item?.thread?.id)-order.get(b.item?.thread?.id));
  // Wrapped titles change row heights. Scroll only enough to reveal focus.
  const [height,setHeight]=useState(0);
  const [bottom,setBottom]=useState(0);
  return <View style={[style,{flex:1,overflow:'hidden'}]} onLayout={e=>setHeight(e.nativeEvent.layout.height)}>
    <FlatList ref={ref} data={items} initialNumToRender={items.length}
      contentContainerStyle={{marginTop:height?Math.min(0,height-bottom):0}}
      keyExtractor={keyExtractor} renderItem={props=>{
        const row=renderItem(props);
        if(props.item.type!=='v2-thread')return row;
        const selected=scopedKey(props.item.item.thread)===selectedThreadKey;
        return <View key={selected?'focused':'row'} onLayout={selected?e=>{
          const box=e.nativeEvent.layout;
          setBottom(box.y+box.height);
        }:undefined}>{cloneElement(row,{environmentLabel:machine,environmentMachine:'desktop'})}</View>;
      }}/>
  </View>;
}
export const useAtomValue = (value, select) => (select ? select(value) : value),
  useAtomCommand = () => unsupported;
const emptySet = new Set(),
  emptyMap = new Map();
export const threadListEnvironmentsAtom = {
  providersByEnvironmentId: emptyMap,
  machineByEnvironmentId: new Map([['desk', 'desktop']]),
  settlementEnvironmentIds: emptySet,
  snoozeEnvironmentIds: emptySet,
  snoozePresetsByEnvironmentId: emptyMap,
  pinningEnvironmentIds: emptySet,
  autoSettleOptOutEnvironmentIds: emptySet,
  pinReorderEnvironmentIds: emptySet,
  activeReorderEnvironmentIds: emptySet,
  titleRegenerationEnvironmentIds: emptySet,
};
export const threadRowPermissionsAtom = new Map([
    ['desk', { canOperateThread: false, triageOnly: false }],
  ]),
  staleThreadRowEnvironmentIdsAtom = emptySet,
  threadEnvironment = { pendingSyncAtom: () => emptySet },
  useQueuedThreadKeys = () => emptySet,
  usePendingThreadOrder = none,
  useSavedEnvironmentLabels = () => new Map([['desk', 'studio-pc']]);
export const useUniwindTheme = () => dark,
  useScaledTextRole = (role) =>
    role === 'body' ? { fontSize: 13, lineHeight: 17 } : { fontSize: 10, lineHeight: 13 };
export const useThreadRowLayout = () =>
    withoutSidebarRowItem(resolveSidebarRowLayout({...MOBILE_DEFAULT_STORED_LAYOUT,keep:[]}, MOBILE_DEFAULT_STORED_LAYOUT), 'terminals'),
  useThreadSwipes = () => ({ full: 'settle', secondary: 'snooze' }),
  useThreadListNow = () => new Date().toISOString(),
  useNowAfter = Date.now,
  useThreadListV2ShelfPreferences = () => ({
    loaded: true,
    workingShelfEnabled: false,
    settledShelfExpanded: false,
  }),
  useThreadListSearchMatches = () => ({
    search: { query: '' },
    searchMatches: emptyMap,
    projectTitleByKey: emptyMap,
  }),
  useThreadRowProviderInstanceResolver = () => thread => ({ driverKind: thread.modelSelection.provider || thread.modelSelection.instanceId }),
  useOpenThreadPullRequests = () => unsupported,
  useThreadPr = thread => presentThreadLinkedPullRequests(thread?.pullRequests||[]),
  useThreadHostPressureNote = none,
  useCanMoveThreadWorkspace = off,
  canTurnThreadIntoProject = off,
  useThreadListSelection = () => ({ selectionMode: false, selectedThreadKeys: emptySet }),
  ThreadUndoNotice = none,
  insertThreadListShelfSpacer = (items) => items,
  useThreadListShelfAnchor = () => ({ sync: none }),
  useThreadListScrollAnchor = () => ({ maintainVisibleContentPosition: false });
export const scopedKey = (t) => scopedThreadKey(t.environmentId, t.id);
export const threadSearchMatchKey = (t) => scopedThreadKey(t.environmentId, t.threadId);
export const useOlderSettledShelf = () => ({ unloadedCount: zero, isListed: () => true }),
  useOlderSettledShelfGrowth = () => false;
export const isShownUnderParent = () => false,
  movedThreadCopyKeys = () => emptySet,
  foldSearchQuery = (q) => q.trim().toLowerCase();
export const useThreadListShelfPreferences = useThreadListV2ShelfPreferences;
export const relayEnvironmentDiscovery={stateValueAtom:{refreshing:false}};
