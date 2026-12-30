import { useInfiniteQuery, type InfiniteData } from '@tanstack/react-query';
import { githubApi } from '../api/github';
import { transformReleases } from '../utils/transformers';
import type { GitHubRelease } from '../types/github';

// Transform in `select` so that pagination still sees the raw page, drafts included.
function selectReleases(data: InfiniteData<GitHubRelease[], number>) {
  return { pages: data.pages.map(transformReleases), pageParams: data.pageParams };
}

export function useReleases(owner: string, repo: string) {
  return useInfiniteQuery({
    queryKey: ['releases', owner, repo],
    queryFn: ({ pageParam }) => githubApi.getReleasesPage(owner, repo, pageParam),
    initialPageParam: 1,
    getNextPageParam: (lastPage, _allPages, lastPageParam) => {
      // If we got fewer than 20 results, there are no more pages
      if (lastPage.length < 20) return undefined;
      return lastPageParam + 1;
    },
    select: selectReleases,
    enabled: !!owner && !!repo,
  });
}
