import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FixedPointDecimal, buildRegimeScenario } from "@meridian/strategies";
import type { BacktestSnapshot } from "@meridian/strategies";
import { HistoryView } from "../../views/HistoryView";
import {
  createRunRecord,
  exportRunRecords,
  RUN_HISTORY_EXPORT_FORMAT,
  RUN_HISTORY_EXPORT_VERSION,
  serializeRunRecord,
} from "../../lib/run-history";
import type { RunRecord } from "../../lib/run-history";
import type { ScenarioRun } from "../../lib/scenario-run";

function makeRecord(finalValue: string, createdAt: string): RunRecord {
  const final = FixedPointDecimal.fromString(finalValue);
  const initialCash = FixedPointDecimal.fromString("100");
  const snapshots: BacktestSnapshot[] = [
    {
      index: 0,
      timestamp: Date.UTC(2025, 0, 1),
      cash: initialCash,
      positions: [],
      value: initialCash,
    },
    {
      index: 1,
      timestamp: Date.UTC(2025, 0, 2),
      cash: final,
      positions: [],
      value: final,
    },
  ];
  const run: ScenarioRun = {
    scenario: buildRegimeScenario("trending"),
    market: {
      regime: "trending",
      startPrice: "1",
      drift: "0",
      volatility: "0",
      cashRateAnnual: "0.05",
    },
    result: {
      strategyName: "buy-and-hold",
      initialCash,
      snapshots,
      finalValue: final,
      strategyEquity: final,
      totalInterest: FixedPointDecimal.fromString("0"),
      totalFunding: FixedPointDecimal.fromString("0"),
      totalFees: FixedPointDecimal.fromString("0"),
      carriedForwardPriceLookups: 0,
    },
  };
  return createRunRecord(run, new Date(createdAt));
}

function renderView(
  records: readonly RunRecord[],
  overrides: Partial<Parameters<typeof HistoryView>[0]> = {}
) {
  const props = {
    records,
    droppedRecords: false,
    selectedRunIds: new Set<string>(),
    onOpenRun: vi.fn(),
    onDeleteRun: vi.fn(),
    onClearHistory: vi.fn(),
    onToggleComparison: vi.fn(),
    onImportRuns: vi.fn(),
    ...overrides,
  };
  render(<HistoryView {...props} />);
  return props;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("HistoryView", () => {
  it("shows the empty state when there are no saved runs", () => {
    renderView([]);

    expect(screen.getByTestId("empty-history")).toBeTruthy();
    expect(screen.queryByTestId("history-run")).toBeNull();
    expect(screen.queryByTestId("clear-history")).toBeNull();
  });

  it("lists each saved run with its count and stored size", () => {
    const first = makeRecord("110", "2025-01-03T00:00:00.000Z");
    const second = makeRecord("120", "2025-01-04T00:00:00.000Z");
    renderView([second, first]);

    expect(screen.getAllByTestId("history-run")).toHaveLength(2);
    expect(screen.getByText(/2 saved runs/)).toBeTruthy();
    expect(screen.getByTestId("history-storage-size").textContent).toMatch(
      /\d+(\.\d+)?\s*(B|KB|MB)/
    );
  });

  it("opens a run", () => {
    const record = makeRecord("110", "2025-01-03T00:00:00.000Z");
    const props = renderView([record]);

    fireEvent.click(screen.getByTestId(`open-run-${record.id}`));

    expect(props.onOpenRun).toHaveBeenCalledWith(record);
  });

  it("toggles a run for comparison and reflects the selection", () => {
    const first = makeRecord("110", "2025-01-03T00:00:00.000Z");
    const second = makeRecord("120", "2025-01-04T00:00:00.000Z");
    const props = renderView([second, first], {
      selectedRunIds: new Set([first.id]),
    });

    const firstBox = screen.getByTestId(
      `compare-run-${first.id}`
    ) as HTMLInputElement;
    const secondBox = screen.getByTestId(
      `compare-run-${second.id}`
    ) as HTMLInputElement;
    expect(firstBox.checked).toBe(true);
    expect(secondBox.checked).toBe(false);

    fireEvent.click(secondBox);

    expect(props.onToggleComparison).toHaveBeenCalledWith(second.id);
  });

  it("deletes a single run", () => {
    const record = makeRecord("110", "2025-01-03T00:00:00.000Z");
    const props = renderView([record]);

    fireEvent.click(screen.getByTestId(`delete-run-${record.id}`));

    expect(props.onDeleteRun).toHaveBeenCalledWith(record.id);
  });

  it("clears the whole history", () => {
    const props = renderView([makeRecord("110", "2025-01-03T00:00:00.000Z")]);

    fireEvent.click(screen.getByTestId("clear-history"));

    expect(props.onClearHistory).toHaveBeenCalledTimes(1);
  });

  it("tells the user when saved runs were skipped", () => {
    renderView([makeRecord("110", "2025-01-03T00:00:00.000Z")], {
      droppedRecords: true,
    });

    expect(screen.getByTestId("history-notice").textContent).toContain(
      "could not be read"
    );
  });

  it("shows an eviction notice when runs were removed to fit browser storage", () => {
    renderView([makeRecord("110", "2025-01-03T00:00:00.000Z")], {
      evictedCount: 3,
    });

    const notice = screen.getByTestId("history-eviction-notice");
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain(
      "3 oldest runs were removed to fit browser storage."
    );
  });

  it("flags downsampled records in the UI", () => {
    const record: RunRecord = {
      ...makeRecord("110", "2025-01-03T00:00:00.000Z"),
      snapshotsDownsampled: true,
    };
    renderView([record]);

    expect(
      screen.getByTestId(`downsampled-flag-${record.id}`).textContent
    ).toContain("Downsampled");
  });

  it("exports all runs and a single run via Blob downloads and revokes URLs", () => {
    const first = makeRecord("110", "2025-01-03T00:00:00.000Z");
    const second = makeRecord("120", "2025-01-04T00:00:00.000Z");
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:meridian-test");
    const revokeObjectURL = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const clickedDownloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clickedDownloads.push(this.download);
    });

    renderView([second, first]);

    const exportAllButton = screen.getByTestId("export-all-history");
    expect(exportAllButton.tagName).toBe("BUTTON");
    fireEvent.click(exportAllButton);

    const exportRowButton = screen.getByTestId(`export-run-${first.id}`);
    expect(exportRowButton.tagName).toBe("BUTTON");
    fireEvent.click(exportRowButton);

    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:meridian-test");
    expect(clickedDownloads[0]).toMatch(
      /^meridian-runs-\d{4}-\d{2}-\d{2}\.json$/
    );
    expect(clickedDownloads[1]).toBe(`meridian-run-${first.id}.json`);
  });

  it("imports runs from a JSON file and announces counts via role=status", async () => {
    const existing = makeRecord("110", "2025-01-03T00:00:00.000Z");
    const fresh = makeRecord("130", "2025-01-05T00:00:00.000Z");
    const payload = JSON.stringify({
      format: RUN_HISTORY_EXPORT_FORMAT,
      version: RUN_HISTORY_EXPORT_VERSION,
      records: [
        serializeRunRecord(existing),
        serializeRunRecord(fresh),
        { id: "bad", version: 1 },
      ],
    });
    const onImportRuns = vi.fn();
    renderView([existing], { onImportRuns });

    const importButton = screen.getByTestId("import-history");
    expect(importButton.tagName).toBe("BUTTON");

    const file = new File([payload], "runs.json", {
      type: "application/json",
    });
    Object.defineProperty(file, "text", {
      value: () => Promise.resolve(payload),
    });

    const input = screen.getByTestId("import-history-input");
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      const status = screen.getByTestId("history-import-status");
      expect(status.getAttribute("role")).toBe("status");
      expect(status.textContent).toBe(
        "Imported 1 runs. Skipped 1 invalid and 1 duplicates."
      );
    });
    expect(onImportRuns).toHaveBeenCalledTimes(1);
    const importedArg = onImportRuns.mock.calls[0]?.[0] as RunRecord[];
    expect(importedArg.map((r) => r.id)).toEqual([fresh.id, existing.id]);
  });

  it("allows importing into an empty history and announces errors cleanly", async () => {
    const fresh = makeRecord("140", "2025-01-06T00:00:00.000Z");
    const props = renderView([]);

    const badFile = new File(["{bad"], "broken.json", {
      type: "application/json",
    });
    Object.defineProperty(badFile, "text", {
      value: () => Promise.resolve("{bad"),
    });
    const input = screen.getByTestId("import-history-input");
    fireEvent.change(input, { target: { files: [badFile] } });

    await waitFor(() => {
      const status = screen.getByTestId("history-import-status");
      expect(status.getAttribute("role")).toBe("status");
      expect(status.textContent).toContain("not valid JSON");
    });
    expect(props.onImportRuns).not.toHaveBeenCalled();

    const goodPayload = exportRunRecords([fresh]);
    const goodFile = new File([goodPayload], "good.json", {
      type: "application/json",
    });
    Object.defineProperty(goodFile, "text", {
      value: () => Promise.resolve(goodPayload),
    });
    fireEvent.change(input, { target: { files: [goodFile] } });

    await waitFor(() => {
      expect(screen.getByTestId("history-import-status").textContent).toBe(
        "Imported 1 runs. Skipped 0 invalid and 0 duplicates."
      );
    });
    expect(props.onImportRuns).toHaveBeenCalledTimes(1);
  });
});
