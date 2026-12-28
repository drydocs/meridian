import { createRunRecord, serializeRecord } from "../lib/run-history";
import type { SerializedRunRecord } from "../lib/run-history";
import { runScenario } from "../lib/scenario-run";
import type { ScenarioRunError, SyntheticMarket } from "../lib/scenario-run";

export interface RunWorkerRequest {
  readonly id: number;
  readonly input: unknown;
  readonly market: SyntheticMarket;
}

export type RunWorkerResponse =
  | {
      readonly id: number;
      readonly ok: true;
      readonly record: SerializedRunRecord;
    }
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: ScenarioRunError;
    };

/**
 * Executes a single scenario worker request and returns a structured-clone-safe
 * response using {@link serializeRecord} (since `FixedPointDecimal` instances
 * carry prototypes that `postMessage` does not preserve).
 */
export async function executeWorkerRequest(
  request: RunWorkerRequest
): Promise<RunWorkerResponse> {
  try {
    const outcome = await runScenario(request.input, request.market);
    if (!outcome.ok) {
      return { id: request.id, ok: false, error: outcome.error };
    }
    const record = createRunRecord(outcome.run);
    return {
      id: request.id,
      ok: true,
      record: serializeRecord(record),
    };
  } catch (caught) {
    return {
      id: request.id,
      ok: false,
      error: {
        kind: "execution",
        message: caught instanceof Error ? caught.message : String(caught),
      },
    };
  }
}

interface WorkerGlobalLike {
  addEventListener: (
    type: "message",
    listener: (event: MessageEvent<RunWorkerRequest>) => void
  ) => void;
  postMessage: (message: RunWorkerResponse) => void;
}

// Only attach the worker message handler when running inside a Web Worker
// context (where `self.postMessage` exists and `window` does not).
if (
  typeof self !== "undefined" &&
  typeof (self as unknown as { document?: unknown }).document === "undefined" &&
  typeof (self as unknown as Partial<WorkerGlobalLike>).postMessage ===
    "function"
) {
  const workerSelf = self as unknown as WorkerGlobalLike;
  workerSelf.addEventListener("message", (event) => {
    void executeWorkerRequest(event.data).then((response) => {
      workerSelf.postMessage(response);
    });
  });
}
