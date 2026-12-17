import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { HistoryView } from "../views/HistoryView";
import { ComparisonView } from "../views/ComparisonView";

const emptyHistoryProps = {
  records: [] as const,
  droppedRecords: false,
  selectedRunIds: new Set<string>(),
  onOpenRun: vi.fn(),
  onDeleteRun: vi.fn(),
  onClearHistory: vi.fn(),
  onRerun: vi.fn(),
  onToggleComparison: vi.fn(),
};

const emptyComparisonProps = {
  records: [] as const,
};

describe.each([
  [
    "HistoryView",
    () => <HistoryView {...emptyHistoryProps} />,
    "view-history",
    "empty-history",
    "Run History",
    "No past runs recorded",
  ],
  [
    "ComparisonView",
    () => <ComparisonView {...emptyComparisonProps} />,
    "view-comparison",
    "empty-comparison",
    "Comparison",
    "No runs to compare",
  ],
])("%s", (_name, renderView, viewId, emptyId, title, emptyTitle) => {
  it("renders its heading and empty state", () => {
    render(renderView());
    expect(screen.getByTestId(viewId)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: title })).toBeTruthy();
    expect(screen.getByTestId(emptyId)).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 3, name: emptyTitle })
    ).toBeTruthy();
  });
});
