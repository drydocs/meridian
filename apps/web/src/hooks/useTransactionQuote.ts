import { useQuery } from "@tanstack/react-query";
import { api, type TransactionQuoteRequest } from "../lib/api";

export function transactionQuoteQueryKey(
  request: TransactionQuoteRequest | null
) {
  return ["transaction-quote", request] as const;
}

export function useTransactionQuote(
  request: TransactionQuoteRequest | null
) {
  return useQuery({
    queryKey: transactionQuoteQueryKey(request),
    queryFn: () => {
      if (!request) throw new Error("A transaction quote request is required");
      return api.quote(request);
    },
    enabled: request !== null,
    staleTime: 0,
    retry: 1,
  });
}
