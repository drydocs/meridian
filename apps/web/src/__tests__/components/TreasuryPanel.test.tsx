import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { TreasuryPanel } from "../../components/admin/TreasuryPanel";
import { useTreasurySummary } from "../../hooks/useTreasurySummary";

vi.mock("../../hooks/useTreasurySummary", () => ({
  useTreasurySummary: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count === undefined ? key : `${key}:${opts.count}`,
    i18n: { language: "en" },
  }),
}));

const TREASURY = "GTREASURYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "GOTHERTREASURYBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const page = {
  treasury: TREASURY,
  treasuryShareBalance: "123456789",
  events: [
    {
      id: "1-0",
      ledger: 1200,
      txHash: "aaaa1111",
      eventIndex: 0,
      caller: "GCALLER",
      treasury: TREASURY,
      fee: "10000000",
      treasuryShares: "9900000",
      treasuryMismatch: false,
    },
    {
      id: "2-3",
      ledger: 1201,
      txHash: "bbbb2222",
      eventIndex: 3,
      caller: "GCALLER",
      treasury: OTHER,
      fee: "5000000",
      treasuryShares: "4900000",
      treasuryMismatch: true,
    },
  ],
  totals: { feeStroops: "15000000", treasurySharesStroops: "14800000" },
};

const refetch = vi.fn();

function mock(overrides: Record<string, unknown>) {
  vi.mocked(useTreasurySummary).mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: false,
    refetch,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    isFetchingNextPage: false,
    ...overrides,
  } as unknown as ReturnType<typeof useTreasurySummary>);
}

const FIXTURE_CSV = [
  "ledger,tx_hash,event_index,caller,treasury,fee,treasury_shares",
  `1200,aaaa1111,0,GCALLER,${TREASURY},10000000,9900000`,
  `1201,bbbb2222,3,GCALLER,${OTHER},5000000,4900000`,
  "",
].join("\n");

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("TreasuryPanel", () => {
  it("shows an error state with a retry button", () => {
    mock({ isError: true });
    render(<TreasuryPanel />);
    expect(screen.getByText("admin.treasury.loadError")).toBeDefined();
    fireEvent.click(screen.getByText("common.retry"));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows the address, balance, totals, rows and the mismatch warning", () => {
    mock({ data: { pages: [page] } });
    render(<TreasuryPanel />);

    expect(screen.getByTestId("treasury-address").textContent).toBe(TREASURY);
    expect(screen.getByTestId("treasury-balance").textContent).toBe(
      "12.3456789"
    );
    expect(screen.getByTestId("treasury-fee-total").textContent).toBe("1.50");
    expect(screen.getByTestId("treasury-shares-total").textContent).toBe(
      "1.48"
    );
    expect(screen.getAllByTestId("treasury-row")).toHaveLength(2);
    expect(screen.getAllByTestId("treasury-mismatch-badge")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toBe(
      "admin.treasury.mismatchWarning:1"
    );
  });

  it("downloads a CSV that matches the fixture", async () => {
    mock({ data: { pages: [page] } });
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((b: Blob) => {
      blob = b;
      return "blob:csv";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      () => undefined
    );

    render(<TreasuryPanel />);
    fireEvent.click(screen.getByText("admin.treasury.downloadCsv"));

    await waitFor(() => expect(blob).toBeDefined());
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob!);
    });
    await waitFor(() => expect(text).toBe(FIXTURE_CSV));
  });

  describe("with more pages to load", () => {
    const second = {
      ...page,
      events: [
        {
          id: "3-0",
          ledger: 1300,
          txHash: "cccc3333",
          eventIndex: 0,
          caller: "GCALLER",
          treasury: TREASURY,
          fee: "1",
          treasuryShares: "1",
          treasuryMismatch: false,
        },
      ],
      totals: { feeStroops: "1", treasurySharesStroops: "1" },
    };

    function captureDownload() {
      let blob: Blob | undefined;
      URL.createObjectURL = vi.fn((b: Blob) => {
        blob = b;
        return "blob:csv";
      });
      URL.revokeObjectURL = vi.fn();
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => undefined);
      return {
        click,
        text: () =>
          new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsText(blob!);
          }),
      };
    }

    it("loads every remaining page before it writes the CSV", async () => {
      const fetchNextPage = vi.fn(async () => ({
        isError: false,
        hasNextPage: false,
        data: { pages: [page, second] },
      }));
      mock({ data: { pages: [page] }, hasNextPage: true, fetchNextPage });
      const download = captureDownload();

      render(<TreasuryPanel />);
      fireEvent.click(screen.getByText("admin.treasury.downloadCsv"));

      await waitFor(() => expect(download.click).toHaveBeenCalledTimes(1));
      expect(fetchNextPage).toHaveBeenCalledTimes(1);
      const csv = await download.text();
      expect(csv).toBe(
        FIXTURE_CSV +
          `1300,cccc3333,0,GCALLER,${TREASURY},1,1
`
      );
    });

    it("downloads nothing and warns when a page fails to load", async () => {
      const fetchNextPage = vi.fn(async () => ({
        isError: true,
        hasNextPage: true,
        data: { pages: [page] },
      }));
      mock({ data: { pages: [page] }, hasNextPage: true, fetchNextPage });
      const download = captureDownload();

      render(<TreasuryPanel />);
      fireEvent.click(screen.getByText("admin.treasury.downloadCsv"));

      await waitFor(() =>
        expect(screen.getByText("admin.treasury.exportFailed")).toBeDefined()
      );
      expect(download.click).not.toHaveBeenCalled();
    });
  });
});
