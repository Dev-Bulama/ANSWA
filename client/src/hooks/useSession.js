import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export function useBootstrap() {
  return useQuery({
    queryKey: ['bootstrap'],
    queryFn: () => api.get('/public/bootstrap'),
    staleTime: 60_000,
  });
}

/** Current user, their workspaces and impersonation info. */
export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => api.get('/auth/me'), staleTime: 60_000 });
}

export function useSetMe() {
  const qc = useQueryClient();
  return (data) => qc.setQueryData(['me'], (old) => ({ ...(old ?? {}), ...data }));
}
