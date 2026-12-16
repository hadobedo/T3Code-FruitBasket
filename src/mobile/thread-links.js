import {makeThreadPullRequests} from '@t3tools/source-control-core/shared/threadPullRequests';

// Shell links already carry host, repository and number. Keep their identity
// instead of trying to discover a forge from a URL on the console.
export const {legacyThreadPullRequestKey,threadPullRequestKeyOf,resolveThreadCurrentPullRequestLink,resolveThreadPullRequestBadge} =
  makeThreadPullRequests({parseChangeRequestUrl:()=>null,canonicalRepositoryKey:key=>key});
