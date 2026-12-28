import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type {
  RunClientOutcome,
  StartedScenarioRun,
} from "../../lib/run-client";
import { createRunRecord } from "../../lib/run-history";
import {
  defaultFormValues,
  toScenarioInput,
  toSyntheticMarket,
} from "../../lib/scenario-form";
import { runScenario } from "../../lib/scenario-run";
import type { SyntheticMarket } from "../../lib/scenario-run";

interface PendingCall {
  readonly input: unknown;
  readonly market: SyntheticMarket;
  readonly resolve: (outcome: RunClientOutcome) => void;
  readonly cancel: ReturnType<typeof vi.fn>;
}

const pendingCalls: PendingCall[] = [];

vi.mock("../../lib/run-client", () => ({
  startScenarioRun: vi.fn(
    (input: unknown, market: SyntheticMarket): StartedScenarioRun => {
      let resolve!: (outcome: RunClientOutcome) => void;
      const promise = new Promise<RunClientOutcome>((res) => {
        resolve = res;
      });
      const cancel = vi.fn(() => {
        resolve({ ok: false, cancelled: true });
      });
      pendingCalls.push({ input, market, resolve, cancel });
      return { promise, cancel };
    }
  ),
}));

import { SingleRunView } from "../../views/SingleRunView";

function change(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

describe("SingleRunView with worker client", () => {
  beforeEach(() => {
    pendingCalls.length = 0;
  });

  it("stays responsive during a 5,000 step, 2 asset run and announces progress", async () => {
    const onRunComplete = vi.fn();
    render(<SingleRunView onRunComplete={onRunComplete} />);

    // 5,000 hourly steps = 208 days + 8 hours: 2026-01-01T00:00:00Z -> 2026-07-28T08:00:00Z
    change("input-windowStart", "2026-01-01T00:00:00Z");
    change("input-windowEnd", "2026-07-28T08:00:00Z");
    change("input-windowStep", "PT1H");
    change("input-assets", "USDC, EURC");

    fireEvent.click(screen.getByTestId("run-scenario"));

    expect(pendingCalls).toHaveLength(1);
    const status = screen.getByTestId("run-status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe("Running 5000 steps");
    expect(screen.getByTestId("cancel-scenario")).toBeTruthy();

    // Form state updates continue to apply immediately while the worker run is pending.
    change("input-seed", "edited-while-running");
    expect((screen.getByTestId("input-seed") as HTMLInputElement).value).toBe(
      "edited-while-running"
    );

    const sampleValues = defaultFormValues();
    const sampleOutcome = await runScenario(
      toScenarioInput(sampleValues),
      toSyntheticMarket(sampleValues)
    );
    expect(sampleOutcome.ok).toBe(true);
    if (!sampleOutcome.ok) return;

    await act(async () => {
      pendingCalls[0]!.resolve({
        ok: true,
        run: sampleOutcome.run,
        record: createRunRecord(sampleOutcome.run),
      });
    });

    expect(screen.getByTestId("run-status").textContent).toBe("Run finished");
    expect(screen.queryByTestId("cancel-scenario")).toBeNull();
    expect(onRunComplete).toHaveBeenCalledTimes(1);
  });

  it("cancels an in-flight run, leaves history unchanged, and keeps the form editable", async () => {
    const onRunComplete = vi.fn();
    const onRunCleared = vi.fn();
    render(
      <SingleRunView
        onRunComplete={onRunComplete}
        onRunCleared={onRunCleared}
      />
    );

    fireEvent.click(screen.getByTestId("run-scenario"));
    expect(pendingCalls).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId("cancel-scenario"));
    });

    expect(pendingCalls[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("run-status").textContent).toBe("Run cancelled");
    expect(screen.queryByTestId("cancel-scenario")).toBeNull();
    expect(onRunComplete).not.toHaveBeenCalled();
    expect(onRunCleared).not.toHaveBeenCalled();
    expect(screen.queryByTestId("run-error")).toBeNull();

    // Form remains editable and can be submitted again.
    change("input-seed", "post-cancel-seed");
    expect((screen.getByTestId("input-seed") as HTMLInputElement).value).toBe(
      "post-cancel-seed"
    );
    expect(
      (screen.getByTestId("run-scenario") as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("renders a worker error as kind='execution' in the run-error alert", async () => {
    const onRunCleared = vi.fn();
    render(<SingleRunView onRunCleared={onRunCleared} />);

    fireEvent.click(screen.getByTestId("run-scenario"));
    expect(pendingCalls).toHaveLength(1);

    await act(async () => {
      pendingCalls[0]!.resolve({
        ok: false,
        error: {
          kind: "execution",
          message: "Worker crashed unexpectedly",
        },
      });
    });

    const alert = await screen.findByTestId("run-error");
    expect(alert.getAttribute("data-error-kind")).toBe("execution");
    expect(alert.textContent).toContain("Worker crashed unexpectedly");
    expect(onRunCleared).toHaveBeenCalledTimes(1);
  });
});
