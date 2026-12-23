import { deserializeRecord, toScenarioRun } from "./run-history";
import type { RunRecord } from "./run-history";
import {
  buildValuationSnapshot,
  writeValuationSnapshot,
} from "./valuation-snapshots";
import type {
  ScenarioRun,
  ScenarioRunError,
  SyntheticMarket,
} from "./scenario-run";
import { executeWorkerRequest } from "../workers/run.worker";
import type {
  RunWorkerRequest,
  RunWorkerResponse,
} from "../workers/run.worker";

export type RunClientOutcome =
  | {
      readonly ok: true;
      readonly run: ScenarioRun;
      readonly record: RunRecord;
    }
  | {
      readonly ok: false;
      readonly cancelled: true;
    }
  | {
      readonly ok: false;
      readonly cancelled?: false;
      readonly error: ScenarioRunError;
    };

export interface StartedScenarioRun {
  readonly promise: Promise<RunClientOutcome>;
  readonly cancel: () => void;
}

export interface WorkerLike {
  postMessage: (message: RunWorkerRequest) => void;
  terminate: () => void;
  addEventListener: {
    (
      type: "message",
      listener: (event: { readonly data: RunWorkerResponse }) => void
    ): void;
    (
      type: "error",
      listener: (event: { readonly message?: string }) => void
    ): void;
  };
  removeEventListener: {
    (
      type: "message",
      listener: (event: { readonly data: RunWorkerResponse }) => void
    ): void;
    (
      type: "error",
      listener: (event: { readonly message?: string }) => void
    ): void;
  };
}

export interface ScenarioRunClient {
  start: (input: unknown, market: SyntheticMarket) => StartedScenarioRun;
  dispose: () => void;
}

function defaultWorkerFactory(): WorkerLike {
  return new Worker(new URL("../workers/run.worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as WorkerLike;
}

function decodeWorkerResponse(response: RunWorkerResponse): RunClientOutcome {
  if (!response.ok) {
    return { ok: false, error: response.error };
  }
  const record = deserializeRecord(response.record);
  if (record === null) {
    return {
      ok: false,
      error: {
        kind: "execution",
        message: "Worker returned an invalid run record",
      },
    };
  }
  const run = toScenarioRun(record);
  persistSnapshot(record, run);
  return {
    ok: true,
    run,
    record,
  };
}

function persistSnapshot(record: RunRecord, run: ScenarioRun): void {
  try {
    const storage = getDefaultStorage();
    if (storage === null) return;
    const snapshot = buildValuationSnapshot(record, run);
    writeValuationSnapshot(snapshot, storage);
  } catch {
    // Snapshot persistence must never fail a completed run.
  }
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined") return null;
    const candidate = (globalThis as { localStorage?: Storage }).localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

/**
 * Owns a single Web Worker for scenario execution, correlates replies by
 * request id, and terminates + recreates the worker on cancellation or crash.
 */
export function createRunClient(
  workerFactory?: () => WorkerLike
): ScenarioRunClient {
  let worker: WorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, (outcome: RunClientOutcome) => void>();

  const handleMessage = (event: { readonly data: RunWorkerResponse }) => {
    const response = event.data;
    const resolve = pending.get(response.id);
    if (!resolve) return;
    pending.delete(response.id);
    resolve(decodeWorkerResponse(response));
  };

  const handleError = (event: { readonly message?: string }) => {
    const message = event.message || "Worker execution failed";
    const active = worker;
    worker = null;
    active?.terminate();
    const callbacks = Array.from(pending.values());
    pending.clear();
    for (const resolve of callbacks) {
      resolve({
        ok: false,
        error: { kind: "execution", message },
      });
    }
  };

  const ensureWorker = (): WorkerLike => {
    if (worker !== null) return worker;
    const create = workerFactory ?? defaultWorkerFactory;
    const instance = create();
    instance.addEventListener("message", handleMessage);
    instance.addEventListener("error", handleError);
    worker = instance;
    return instance;
  };

  const terminateWorker = () => {
    if (worker === null) return;
    const active = worker;
    worker = null;
    active.removeEventListener("message", handleMessage);
    active.removeEventListener("error", handleError);
    active.terminate();
  };

  const start = (
    input: unknown,
    market: SyntheticMarket
  ): StartedScenarioRun => {
    const id = nextId;
    nextId += 1;

    // In environments without Web Workers (e.g. jsdom unit tests that do not
    // mock this module), fall back to running the worker request asynchronously
    // through the exact same serialization round-trip.
    if (!workerFactory && typeof Worker !== "function") {
      let cancelled = false;
      let resolveCancelled: ((outcome: RunClientOutcome) => void) | null = null;
      const promise = new Promise<RunClientOutcome>((resolve) => {
        resolveCancelled = resolve;
        void Promise.resolve()
          .then(() => executeWorkerRequest({ id, input, market }))
          .then((response) => {
            if (cancelled) return;
            resolveCancelled = null;
            resolve(decodeWorkerResponse(response));
          });
      });
      return {
        promise,
        cancel: () => {
          if (cancelled) return;
          cancelled = true;
          resolveCancelled?.({ ok: false, cancelled: true });
          resolveCancelled = null;
        },
      };
    }

    let resolveOutcome!: (outcome: RunClientOutcome) => void;
    const promise = new Promise<RunClientOutcome>((resolve) => {
      resolveOutcome = resolve;
    });
    pending.set(id, resolveOutcome);

    try {
      const active = ensureWorker();
      active.postMessage({ id, input, market });
    } catch (caught) {
      pending.delete(id);
      terminateWorker();
      resolveOutcome({
        ok: false,
        error: {
          kind: "execution",
          message: caught instanceof Error ? caught.message : String(caught),
        },
      });
    }

    return {
      promise,
      cancel: () => {
        const resolve = pending.get(id);
        if (!resolve) return;
        pending.delete(id);
        terminateWorker();
        resolve({ ok: false, cancelled: true });
      },
    };
  };

  return {
    start,
    dispose: () => {
      terminateWorker();
      const callbacks = Array.from(pending.values());
      pending.clear();
      for (const resolve of callbacks) {
        resolve({ ok: false, cancelled: true });
      }
    },
  };
}

const defaultClient = createRunClient();

export function startScenarioRun(
  input: unknown,
  market: SyntheticMarket
): StartedScenarioRun {
  return defaultClient.start(input, market);
}
