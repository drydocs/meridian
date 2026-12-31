import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { VaultSelect } from "../../components/admin/VaultSelect";
import { useVaults } from "../../hooks/useVaults";

vi.mock("../../hooks/useVaults", () => ({
  useVaults: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const MOCK_VAULTS = [
  {
    id: "vault-1",
    protocol: "meridian" as const,
    asset: "USDC",
    name: "Meridian USDC",
    label: "Meridian USDC",
    apy: 5.0,
    tvl: 1_000_000,
    userBalance: 0,
    riskLevel: "safe" as const,
  },
  {
    id: "vault-2",
    protocol: "blend" as const,
    asset: "USDC",
    name: "Blend USDC",
    label: "Blend USDC",
    apy: 4.5,
    tvl: 2_000_000,
    userBalance: 0,
    riskLevel: "safe" as const,
  },
];

function createMockResult(
  overrides: Partial<{
    vaults: typeof MOCK_VAULTS;
    recommendedVaultId: string | null;
  }> = {}
) {
  const result = {
    data: {
      vaults: overrides.vaults ?? MOCK_VAULTS,
      recommendedVaultId: overrides.recommendedVaultId ?? "vault-1",
    },
    isLoading: false,
    isError: false,
    isSuccess: true,
    isPending: false,
    isIdle: false,
    error: null,
    refetch: vi.fn(),
    fetchStatus: "idle",
    status: "success",
    dataUpdatedAt: Date.now(),
    errorUpdatedAt: 0,
    failureCount: 0,
    failureReason: null,
    isFetched: true,
    isFetchedAfterMount: true,
    isPaused: false,
    isPlaceholderData: false,
    isRefetchError: false,
    isStale: false,
    remove: vi.fn(),
    failed: false,
  };
  return result as unknown as ReturnType<typeof useVaults>;
}

function setupUrl(vaultId: string | null) {
  window.history.replaceState(
    {},
    "",
    vaultId ? `/admin?vault=${vaultId}` : "/admin"
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setupUrl(null);
});

describe("VaultSelect", () => {
  it("renders nothing when there is only one vault", () => {
    vi.mocked(useVaults).mockReturnValue(
      createMockResult({ vaults: [MOCK_VAULTS[0]] })
    );

    render(<VaultSelect />);

    expect(screen.queryByLabelText("admin.vaultSelect.label")).toBeNull();
  });

  it("renders the selector when there are multiple vaults", () => {
    vi.mocked(useVaults).mockReturnValue(createMockResult());

    render(<VaultSelect />);

    expect(screen.getByLabelText("admin.vaultSelect.label")).toBeDefined();
    const select = screen.getByRole("combobox");
    expect(select).toBeDefined();
  });

  it("shows both vaults with asset and shortened contract id", () => {
    vi.mocked(useVaults).mockReturnValue(createMockResult());

    render(<VaultSelect />);

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain("USDC");
    expect(options[0].textContent).toContain("vault-1".slice(0, 8));
    expect(options[1].textContent).toContain("USDC");
    expect(options[1].textContent).toContain("vault-2".slice(0, 8));
  });

  it("selects the vault from URL parameter", () => {
    setupUrl("vault-2");

    vi.mocked(useVaults).mockReturnValue(createMockResult());

    render(<VaultSelect />);

    const select = screen.getByRole("combobox");
    expect((select as HTMLSelectElement).value).toBe("vault-2");
  });

  it("ignores an unknown vault in the URL", () => {
    setupUrl("unknown-vault");

    vi.mocked(useVaults).mockReturnValue(createMockResult());

    render(<VaultSelect />);

    const select = screen.getByRole("combobox");
    expect((select as HTMLSelectElement).value).toBe("vault-1");
  });

  it("defaults to the Meridian vault when it is not listed first", () => {
    vi.mocked(useVaults).mockReturnValue(
      createMockResult({
        vaults: [MOCK_VAULTS[0], { ...MOCK_VAULTS[1], id: "meridian-usdc" }],
      })
    );

    render(<VaultSelect />);

    const select = screen.getByRole("combobox");
    expect((select as HTMLSelectElement).value).toBe("meridian-usdc");
  });

  it("updates URL and selection when selection changes", () => {
    vi.mocked(useVaults).mockReturnValue(createMockResult());

    render(<VaultSelect />);

    const select = screen.getByRole("combobox");
    act(() => {
      fireEvent.change(select, { target: { value: "vault-2" } });
    });

    expect(window.location.search).toBe("?vault=vault-2");
    expect((select as HTMLSelectElement).value).toBe("vault-2");
  });
});
