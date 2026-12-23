import { describe, it, expect, beforeEach } from 'vitest';
import {
  writeValuationSnapshot,
  readValuationSnapshots,
  type ValuationSnapshot,
} from './run-history';

class MemoryStorage implements Storage {
  private store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

function makeSnapshot(overrides: Partial<ValuationSnapshot> = {}): ValuationSnapshot {
  return {
    runId: 'run-1',
    timestamp: 1_700_000_000_000,
    values: { usd: 1000, btc: 0.02 },
    prices: { usd: 1, btc: 50_000 },
    ...overrides,
  };
}

describe('valuation snapshot persistence', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('writes a snapshot under the run-history storage path and reads it back', () => {
    const snapshot = makeSnapshot();

    writeValuationSnapshot(snapshot, storage);

    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    expect(keys.some((k) => k !== null && k.includes('run-history'))).toBe(true);

    const result = readValuationSnapshots(snapshot.runId, storage);
    expect(result).toEqual([snapshot]);
  });

  it('returns snapshots for a run sorted by timestamp ascending', () => {
    const runId = 'run-order';
    const later = makeSnapshot({ runId, timestamp: 3_000 });
    const earlier = makeSnapshot({ runId, timestamp: 1_000 });
    const middle = makeSnapshot({ runId, timestamp: 2_000 });

    writeValuationSnapshot(later, storage);
    writeValuationSnapshot(earlier, storage);
    writeValuationSnapshot(middle, storage);

    const result = readValuationSnapshots(runId, storage);
    expect(result.map((s) => s.timestamp)).toEqual([1_000, 2_000, 3_000]);
  });

  it('leaves the originally stored snapshot unchanged when re-written with different values', () => {
    const original = makeSnapshot({
      runId: 'run-immutable',
      timestamp: 5_000,
      values: { usd: 1000 },
      prices: { usd: 1 },
    });
    const replacement = makeSnapshot({
      runId: 'run-immutable',
      timestamp: 5_000,
      values: { usd: 9999 },
      prices: { usd: 2 },
    });

    writeValuationSnapshot(original, storage);
    writeValuationSnapshot(replacement, storage);

    const result = readValuationSnapshots('run-immutable', storage);
    expect(result).toEqual([original]);
  });

  it('skips malformed stored entries without throwing', () => {
    const valid = makeSnapshot({ runId: 'run-malformed', timestamp: 1_000 });
    writeValuationSnapshot(valid, storage);

    // Inject malformed entries into the same storage.
    storage.setItem('run-history:valuation:run-malformed:bad-1', '{not valid json');
    storage.setItem(
      'run-history:valuation:run-malformed:bad-2',
      JSON.stringify({ runId: 'run-malformed' }),
    );
    storage.setItem(
      'run-history:valuation:run-malformed:bad-3',
      JSON.stringify({ runId: 'run-malformed', timestamp: 'nope', values: {}, prices: {} }),
    );

    expect(() => readValuationSnapshots('run-malformed', storage)).not.toThrow();
    const result = readValuationSnapshots('run-malformed', storage);
    expect(result).toEqual([valid]);
  });
});