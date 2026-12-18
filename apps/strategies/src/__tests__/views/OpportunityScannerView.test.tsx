import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "../../App";
import { OpportunityScannerView } from "../../views/OpportunityScannerView";

describe("OpportunityScannerView", () => {
  it("renders a ranked matrix and applies filters without rerunning it", async () => {
    render(<OpportunityScannerView />);

    expect(screen.getByTestId("empty-scanner").textContent).toContain(
      "Ready to scan"
    );
    fireEvent.click(screen.getByTestId("run-opportunity-scan"));
    expect(
      (screen.getByTestId("run-opportunity-scan") as HTMLButtonElement).disabled
    ).toBe(true);

    const results = await screen.findByTestId("scanner-results");
    expect(within(results).getAllByTestId("scanner-result-row")).toHaveLength(
      6
    );
    for (const heading of [
      "Score",
      "Final value",
      "PnL",
      "Return",
      "Max drawdown",
      "Annualized Sharpe",
      "VaR (95%)",
      "Fees",
    ]) {
      expect(within(results).getByText(heading)).toBeTruthy();
    }

    fireEvent.change(screen.getByTestId("scanner-filter-regime"), {
      target: { value: "trending" },
    });
    fireEvent.change(screen.getByTestId("scanner-filter-strategy"), {
      target: { value: "buy-and-hold" },
    });
    expect(within(results).getAllByTestId("scanner-result-row")).toHaveLength(
      1
    );

    fireEvent.change(screen.getByTestId("scanner-filter-minimum-length"), {
      target: { value: "25" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("empty-scanner").textContent).toContain(
        "No results match these filters"
      );
    });
  });

  it("adds the scanner as a fourth app navigation view", () => {
    render(<App />);

    fireEvent.click(screen.getByTestId("nav-opportunity-scanner"));

    expect(screen.getByTestId("view-opportunity-scanner")).toBeTruthy();
  });
});
