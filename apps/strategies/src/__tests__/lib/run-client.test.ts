import { describe, expect, it, vi } from "vitest";
import { createRunClient } from "../../lib/run-client";
import type { WorkerLike } from "../../lib/run-client";
import {
  defaultFormValues,
  toScenarioInput,
  toSyntheticMarket,
} from "../../lib/scenario-form";
import { runScenario } from "../../lib/scenario-run";
import { createRunRecord, serializeRecord } from "../../lib/run-history";
import { executeWorkerRequest } from "../../workers/run.worker";
import type {
  RunWorkerRequest,
  RunWorkerResponse,
} from "../../workers/run.worker";

type MessageListener = (event: { readonly data: RunWorkerResponse }) => void;
type ErrorListener = (event: { readonly message?: string }) => void;

class FakeWorker implements WorkerLike {
  readonly posted: RunWorkerRequest[] = [];
  terminated = false;
  private readonly messageListeners = new Set<MessageListener>();
  private readonly errorListeners = new Set<ErrorListener>();
  private readonly onPost: ((request: RunWorkerRequest) => void) | undefined;

  constructor(onPost?: (request: RunWorkerRequest) => void) {
    this.onPost = onPost;
  }

  postMessage(message: RunWorkerRequest): void {
    this.posted.push(message);
    this.onPost?.(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  addEventListener(
    type: "message" | "error",
    listener: MessageListener | ErrorListener
  ): void {
    if (type === "message") {
      this.messageListeners.add(listener as MessageListener);
    } else {
      this.errorListeners.add(listener as ErrorListener);
    }
  }

  removeEventListener(
    type: "message" | "error",
    listener: MessageListener | ErrorListener
  ): void {
    if (type === "message") {
      this.messageListeners.delete(listener as MessageListener);
    } else {
      this.errorListeners.delete(listener as ErrorListener);
    }
  }

  emitMessage(data: RunWorkerResponse): void {
    for (const listener of this.messageListeners) {
      listener({ data });
    }
  }

  emitError(message: string): void {
    for (const listener of this.errorListeners) {
      listener({ message });
    }
  }
}

describe("createRunClient & run.worker", () => {
  it("produces a run that deep equals calling runScenario directly for a fixed seed", async () => {
    const values = { ...defaultFormValues(), seed: "fixed-worker-seed-42" };
    const input = toScenarioInput(values);
    const market = toSyntheticMarket(values);

    const direct = await runScenario(input, market);
    expect(direct.ok).toBe(true);
    if (!direct.ok) return;

    const worker = new FakeWorker((request) => {
      void executeWorkerRequest(request).then((response) => {
        // Round-trip through structuredClone to mirror real postMessage cloning.
        worker.emitMessage(structuredClone(response));
      });
    });

    const client = createRunClient(() => worker);
    const started = client.start(input, market);
    const outcome = await started.promise;

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    // toEqual cannot see FixedPointDecimal values (private #stroops), so compare serialized records.
    const {
      id: _workerId,
      createdAt: _workerCreatedAt,
      ...workerRecord
    } = serializeRecord(outcome.record);
    const {
      id: _directId,
      createdAt: _directCreatedAt,
      ...directRecord
    } = serializeRecord(createRunRecord(direct.run));
    expect(workerRecord).toEqual(directRecord);
    client.dispose();
  });

  it("terminates the worker on cancel and creates a fresh worker for the next run", async () => {
    const workers: FakeWorker[] = [];
    const factory = vi.fn(() => {
      const next = new FakeWorker();
      workers.push(next);
      return next;
    });

    const client = createRunClient(factory);
    const values = defaultFormValues();
    const input = toScenarioInput(values);
    const market = toSyntheticMarket(values);

    const first = client.start(input, market);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(workers[0]!.terminated).toBe(false);

    first.cancel();
    expect(workers[0]!.terminated).toBe(true);
    await expect(first.promise).resolves.toEqual({
      ok: false,
      cancelled: true,
    });

    const second = client.start(input, market);
    expect(factory).toHaveBeenCalledTimes(2);
    expect(workers[1]!.terminated).toBe(false);

    const request = workers[1]!.posted[0]!;
    const response = await executeWorkerRequest(request);
    workers[1]!.emitMessage(structuredClone(response));

    const outcome = await second.promise;
    expect(outcome.ok).toBe(true);
    client.dispose();
  });

  it("maps an uncaught worker error to kind='execution' and resets the worker", async () => {
    const workers: FakeWorker[] = [];
    const client = createRunClient(() => {
      const next = new FakeWorker();
      workers.push(next);
      return next;
    });

    const values = defaultFormValues();
    const started = client.start(
      toScenarioInput(values),
      toSyntheticMarket(values)
    );

    workers[0]!.emitError("Worker crashed");
    await expect(started.promise).resolves.toEqual({
      ok: false,
      error: {
        kind: "execution",
        message: "Worker crashed",
      },
    });
    expect(workers[0]!.terminated).toBe(true);
    client.dispose();
  });
});
