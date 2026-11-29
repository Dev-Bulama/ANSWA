import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Paginated, searchable admin list (debounced search). */
export function useAdminList(path, { per = 25, status: initialStatus = '' } = {}) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState(initialStatus);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(q);
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams({ q: debounced, page: String(page), per: String(per) });
  if (status) params.set('status', status);
  const query = useQuery({
    queryKey: [path, debounced, page, status, per],
    queryFn: () => api.get(`${path}?${params}`),
    placeholderData: keepPreviousData,
  });
  return {
    ...query,
    q,
    setQ,
    page,
    setPage,
    status,
    setStatus: (s) => {
      setStatus(s);
      setPage(1);
    },
  };
}
