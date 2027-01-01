import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { retryQuery } from '../../../api/session-token';
import { fetchIngestStatus, ingestRepo } from '../api/rag';

export function useIngestStatus(repo: string, login: string | undefined) {
  return useQuery({
    queryKey: ['rag-status', repo, login],
    queryFn: () => fetchIngestStatus(repo),
    enabled: !!login,
    staleTime: 60_000,
    retry: retryQuery,
  });
}

export function useIngestRepo(repo: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => ingestRepo(repo),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rag-status', repo] });
    },
  });
}
