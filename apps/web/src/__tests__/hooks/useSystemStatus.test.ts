import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import {
  useSystemStatus,
  deriveOverallState,
  isAccrualStale,
  type SystemStatus,
} from "../../hooks/useSystemStatus";

vi.mock("../../lib/api", () => ({
  api: {
    getReadiness: vi.fn(),
    getKeeperHealth: vi.fn(),
  },
  isNetworkError: vi.fn(),
}));

import { api, isNetworkError } from "../../lib/api";

const getReadiness = vi.mocked(api.getReadiness);
const getKeeperHealth = vi.mocked(api.getKeeperHealth);
const mockIsNetworkError = vi.mocked(isNetworkError);

const HEALTH = {
  keepers: [
    {
      id: "accrual" as const,
      intervalMs: 60_000,
      lastSuccessMs: Date.now() - 10_000,
      healthy: true,
    },
  ],
  checkedAt: "2026-09-30T12:00:00.000Z",
};

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0, retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return renderHook(() => useSystemStatus(), { wrapper });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsNetworkError.mockReturnValue(false);
});

describe("deriveOverallState", () => {
  it("returns operational when API is ready and all keepers are healthy", () => {
    const status: SystemStatus = {
      api: "operational",
      keepers: [
        {
          id: "accrual",
          intervalMs: 60_000,
          lastSuccessMs: Date.now(),
          healthy: true,
        },
      ],
      checkedAt: null,
    };
    expect(deriveOverallState(status)).toBe("operational");
  });

  it("returns degraded when API is degraded", () => {
    const status: SystemStatus = {
      api: "degraded",
      keepers: [],
      checkedAt: null,
    };
    expect(deriveOverallState(status)).toBe("degraded");
  });

  it("returns degraded when any keeper is unhealthy", () => {
    const status: SystemStatus = {
      api: "operational",
      keepers: [
        {
          id: "accrual",
          intervalMs: 60_000,
          lastSuccessMs: null,
          healthy: false,
        },
      ],
      checkedAt: null,
    };
    expect(deriveOverallState(status)).toBe("degraded");
  });

  it("returns outage when API is unreachable", () => {
    const status: SystemStatus = {
      api: "unreachable",
      keepers: [],
      checkedAt: null,
    };
    expect(deriveOverallState(status)).toBe("outage");
  });
});

describe("isAccrualStale", () => {
  it("returns false when lastSuccessMs is null", () => {
    expect(
      isAccrualStale(
        {
          id: "accrual",
          intervalMs: 60_000,
          lastSuccessMs: null,
          healthy: true,
        },
        Date.now()
      )
    ).toBe(false);
  });

  it("returns false when age is exactly 2× interval", () => {
    const now = 1_000_000;
    expect(
      isAccrualStale(
        {
          id: "accrual",
          intervalMs: 60_000,
          lastSuccessMs: now - 120_000,
          healthy: true,
        },
        now
      )
    ).toBe(false);
  });

  it("returns true when age is more than 2× interval", () => {
    const now = 1_000_000;
    expect(
      isAccrualStale(
        {
          id: "accrual",
          intervalMs: 60_000,
          lastSuccessMs: now - 120_001,
          healthy: true,
        },
        now
      )
    ).toBe(true);
  });
});

describe("useSystemStatus", () => {
  it("reports operational state when both endpoints succeed", async () => {
    getReadiness.mockResolvedValue({ status: "ok" });
    getKeeperHealth.mockResolvedValue(HEALTH);

    const { result } = setup();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.status.api).toBe("operational");
    expect(result.current.overall).toBe("operational");
  });

  it("reports degraded state when /health/ready returns 503", async () => {
    getReadiness.mockRejectedValue(new Error("503 Service Unavailable"));
    getKeeperHealth.mockResolvedValue(HEALTH);

    const { result } = setup();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.status.api).toBe("degraded");
    expect(result.current.overall).toBe("degraded");
  });

  it("reports outage when the API is unreachable (network error)", async () => {
    mockIsNetworkError.mockReturnValue(true);
    getReadiness.mockRejectedValue(new TypeError("Failed to fetch"));
    getKeeperHealth.mockResolvedValue(HEALTH);

    const { result } = setup();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.status.api).toBe("unreachable");
    expect(result.current.overall).toBe("outage");
  });

  it("reports degraded when a keeper is stalled", async () => {
    getReadiness.mockResolvedValue({ status: "ok" });
    getKeeperHealth.mockResolvedValue({
      keepers: [
        {
          id: "accrual" as const,
          intervalMs: 60_000,
          lastSuccessMs: Date.now() - 10_000_000,
          healthy: false,
        },
      ],
      checkedAt: new Date().toISOString(),
    });

    const { result } = setup();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.overall).toBe("degraded");
  });
});
