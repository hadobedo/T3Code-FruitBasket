const path = require('node:path');
const {execFileSync} = require('node:child_process');
module.exports = root => {
  const revision = require('node:fs').readFileSync(path.join(__dirname,'../upstream.rev'),'utf8').trim();
  if (execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim() !== revision)
    throw Error('Expected pingdotgg/t3code at '+revision);
  const sdk = path.resolve(process.env.FRUITBASKET,'sdk/react-native');
  const src = 'apps/mobile/src/';
  const modules = {
    'apps/mobile/src/features/usage/providerColors':root+'/apps/mobile/src/features/usage/providerColors.ts',
    'gt-i18n':path.join(__dirname,'messages.js'),
    'gt-runtime':path.resolve(process.env.RNPS5,'mobile-deps/node_modules/gt-i18n/dist/index.mjs'),
    'fruitbasket/intl':path.join(sdk,'intl.js'),
    'fruitbasket/markdown':path.join(sdk,'markdown.jsx'),
    'fruitbasket/compose':path.join(sdk,'compose.jsx'),
    'mobile-theme.css':root+'/apps/mobile/generated-uniwind-themes.css',
    '@t3tools/client-runtime/clock':root+'/packages/client-runtime/src/clock.ts',
    '@t3tools/client-runtime/state/models':root+'/packages/client-runtime/src/state/models.ts',
    '@t3tools/client-runtime/thread-row-layout':root+'/packages/client-runtime/src/threadRowLayout.ts',
    '@t3tools/shared/orchestrationTimingCopy':root+'/packages/shared/src/orchestrationTimingCopy.ts',
    // Thread rows ask these whether background work holds an idle thread
    // (upstream models.ts, threadStatus.ts). Left out, any idle thread threw
    // "Unavailable: ...backgroundWorkHoldsCompletion" and froze Chats.
    '@t3tools/shared/orchestrationV2PendingBackgroundWork':root+'/packages/shared/src/orchestrationV2PendingBackgroundWork.ts',
    'packages/shared/src/t3McpToolPresentation.ts':root+'/packages/shared/src/t3McpToolPresentation.ts',
    // The same files under the other name they are imported by, so no
    // importer gets a placeholder for a module the bundle already has.
    'packages/client-runtime/src/state/threadStatus.ts':root+'/packages/client-runtime/src/state/threadStatus.ts',
    '@t3tools/shared/usageFormat':root+'/packages/shared/src/usageFormat.ts',
    'uniwind':path.resolve(process.env.FRUITBASKET,'sdk/react-native/uniwind.jsx'),
    'gt-react-native':path.join(__dirname,'platform.jsx'),
  };
  for (const file of ['features/threads/thread-list-v2-items.tsx','features/threads/thread-context-divider.tsx',
    'features/threads/thread-list-v2-row-appearance.android.ts','features/threads/thread-row-emphasis.ts',
    'features/pull-requests/pullRequestGlyphs.ts','features/pull-requests/pullRequestStatus.ts',
    'components/ui/AppSymbol.android.tsx','components/ui/AppText.tsx','components/EnvironmentMachineSymbol.tsx','lib/cn.ts','lib/typography.ts']) {
    const target = root+'/'+src+file;
    const source = require("node:fs").existsSync(target) ? target : target.replace("thread-list-v2-", "thread-list-");
    modules[src+file.replace(/(\.android)?\.tsx?$/,'')] = source;
    if(source!==target)modules[src+file.replace('thread-list-v2-','thread-list-').replace(/(\.android)?\.tsx?$/,'')]=source;
  }
  for (const name of ['features/threads/use-visible-second-clock','features/threads/thread-work-log','components/ProjectFavicon','components/ProviderIcon','i18n/messages'])
    modules[src+name] = path.join(__dirname,'platform.jsx');
  return {root,modules,packages:['clsx','tailwind-merge','gt-i18n','effect/Predicate'],nodePaths:[path.resolve(process.env.RNPS5,'mobile-deps/node_modules')]};
};
