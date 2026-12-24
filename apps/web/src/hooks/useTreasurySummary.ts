import { useInfiniteQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

export function useTreasurySummary(enabled = true) {
  return useInfiniteQuery({
    queryKey: ["admin", "treasury"],
    queryFn: ({ pageParam }) => api.getTreasurySummary(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
    staleTime: 30_000,
    retry: 1,
  });
}
