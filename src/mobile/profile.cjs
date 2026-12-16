const path = require('node:path');
module.exports = root => {
  const home = require('../home/profile.cjs')(root);
  const feed = require('../feed/profile.cjs')(root);
  const composer = require('../composer/profile.cjs')(root);
  const modules = {...home.modules,...composer.modules,...feed.modules};
  // Upstream's Android row look, under either name (mobile.cjs maps both when
  // T3 drops "v2"), and the PS5 rows (home/appearance.js) in its place.
  const appearance='apps/mobile/src/features/threads/thread-list-v2-row-appearance';
  modules['fruitbasket/android-row']=modules[appearance];
  for(const name of [appearance,appearance.replace('thread-list-v2-','thread-list-')])
    modules[name]=path.join(__dirname,'../home/appearance.js');
  modules["@t3tools/shared/sidebarRowLayout"]=root+"/packages/shared/src/sidebarRowLayout.ts";
  for(const file of ["usageMerge","usageFormat"])
    modules["packages/shared/src/"+file]=root+"/packages/shared/src/"+file+".ts";
  for(const file of ["features/issues/IssueListRow","components/RelativeTime"])
    modules["apps/mobile/src/"+file]=root+"/apps/mobile/src/"+file+".tsx";
  for(const file of ["features/pull-requests/PullRequestListRow.tsx","features/pull-requests/pullRequestStatus.ts",
    "features/pull-requests/pullRequestList.ts","features/pull-requests/pullRequestGlyphs.ts","lib/changeRequestTerm.ts"])
    modules["apps/mobile/src/"+file.replace(/\.tsx?$/,"")]=root+"/apps/mobile/src/"+file;
  modules['apps/mobile/src/state/thread-pr-presentation']=root+'/apps/mobile/src/state/thread-pr-presentation.ts';
  modules['@t3tools/client-runtime/thread-pull-requests']=path.join(__dirname,'thread-links.js');
  modules['@t3tools/source-control-core/shared/threadPullRequests']=root+'/packages/source-control-core/src/shared/threadPullRequests.ts';
  for(const file of ['git','threadPullRequests'])
    modules['@t3tools/shared/'+file]=root+'/packages/shared/src/'+file+'.ts';
  modules['@t3tools/client-runtime/source-control-clients']=path.join(__dirname,'forge.js');
  home.packages.push('effect/Array','effect/Result');
  const workspace='apps/mobile/src/features/layout/workspace/';
  for(const file of ['AndroidWorkspaceNavigation.android.tsx','navigation-tab-order.ts',
    'workspace-tabs-state.ts','floating-workspace-tabs.ts','android-workspace-navigation-colors.ts'])
    modules[workspace+file.replace(/\.tsx?$/,'')]=root+'/'+workspace+file;
  modules.expo=path.resolve(process.env.FRUITBASKET,'sdk/react-native/native-views.jsx');
  modules[workspace+'WorkspaceTabsContext']=path.join(__dirname,'tabs.jsx');
  modules[workspace+'navigation-tabs']=modules[workspace+'WorkspaceTabsContext'];
  modules[workspace+'AndroidWorkspaceTabsProvider']=modules[workspace+'WorkspaceTabsContext'];
  modules['apps/mobile/src/lib/rootNavigation']=modules[workspace+'WorkspaceTabsContext'];
  modules['apps/mobile/src/lib/mobileTheme']=modules[workspace+'WorkspaceTabsContext'];
  const ui='apps/mobile/src/components/ui/';
  modules[ui+'MenuPopup']=root+'/'+ui+'MenuPopup.android.tsx';
  modules[ui+'AppSymbol.android']=modules[ui+'AppSymbol'];
  const compose=path.resolve(process.env.FRUITBASKET,'sdk/react-native/compose.jsx');
  modules['@expo/ui/jetpack-compose']=compose;
  modules['@expo/ui/jetpack-compose/modifiers']=compose;
  modules['react-native-reanimated'] = path.join(__dirname,'motion.js');
  modules['apps/mobile/src/components/ProviderIcon'] = composer.modules['apps/mobile/src/components/ProviderIcon'];
  delete modules['apps/mobile/src/features/threads/thread-work-log'];
  return {...home,modules,adapter:path.join(__dirname,'services.js')};
};
