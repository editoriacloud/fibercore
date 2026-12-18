/** Remote collectors (FC-P10-009), shared by the admin page and the OLT forms. */
import { useQuery } from '@tanstack/react-query';
import { api, type Page } from './api.ts';
import type { Collector } from './types.ts';

/** GET /collectors; `enabled` is false for users who may not list them (platform:status). */
export function useCollectors(enabled = true) {
  return useQuery({ queryKey: ['collectors'], enabled, staleTime: 30_000, queryFn: () => api.get<Page<Collector>>('/collectors') });
}
