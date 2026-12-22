import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../../..");
const SCRIPT_PATH = join(REPO_ROOT, "scripts", "dev-setup.ts");
const TSX_BIN = join(
  REPO_ROOT,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tsx.cmd" : "tsx"
);

const SAMPLE_ENV_EXAMPLE = `PORT=3001
ALLOWED_ORIGIN=http://localhost:3000
STELLAR_NETWORK=testnet
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
MERIDIAN_ADMIN_SESSION_SECRET=
REDIS_URL=
VITE_API_URL=http://localhost:3001
`;

function runSetup(envDir: string) {
  return spawnSync(
    TSX_BIN,
    [SCRIPT_PATH, "--skip-build", "--env-dir", envDir],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      shell: process.platform === "win32",
    }
  );
}

describe("scripts/dev-setup.ts", () => {
  it("creates .env.local from .env.example with local Redis, Upstash proxy, and a generated secret", () => {
    const dir = mkdtempSync(join(tmpdir(), "meridian-dev-setup-"));
    try {
      writeFileSync(join(dir, ".env.example"), SAMPLE_ENV_EXAMPLE, "utf8");

      const res = runSetup(dir);
      expect(res.status).toBe(0);

      const generated = readFileSync(join(dir, ".env.local"), "utf8");
      expect(generated).toContain("REDIS_URL=redis://localhost:6379");
      expect(generated).toContain(
        "UPSTASH_REDIS_REST_URL=http://localhost:8079"
      );
      expect(generated).toContain("UPSTASH_REDIS_REST_TOKEN=local-dev-token");
      expect(generated).toMatch(/^MERIDIAN_ADMIN_SESSION_SECRET=.{32,}$/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not overwrite an existing .env.local when run twice", () => {
    const dir = mkdtempSync(join(tmpdir(), "meridian-dev-setup-"));
    try {
      writeFileSync(join(dir, ".env.example"), SAMPLE_ENV_EXAMPLE, "utf8");

      expect(runSetup(dir).status).toBe(0);
      const before = readFileSync(join(dir, ".env.local"), "utf8");

      const second = runSetup(dir);
      expect(second.status).toBe(0);
      expect(second.stdout).toContain("not overwritten");

      const after = readFileSync(join(dir, ".env.local"), "utf8");
      expect(after).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails with an error naming any missing required variable", () => {
    const dir = mkdtempSync(join(tmpdir(), "meridian-dev-setup-"));
    try {
      writeFileSync(join(dir, ".env.example"), SAMPLE_ENV_EXAMPLE, "utf8");
      writeFileSync(
        join(dir, ".env.local"),
        `PORT=3001
ALLOWED_ORIGIN=http://localhost:3000
STELLAR_NETWORK=testnet
REDIS_URL=redis://localhost:6379
UPSTASH_REDIS_REST_URL=http://localhost:8079
UPSTASH_REDIS_REST_TOKEN=local-dev-token
MERIDIAN_ADMIN_SESSION_SECRET=
VITE_API_URL=http://localhost:3001
`,
        "utf8"
      );

      const res = runSetup(dir);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain("MERIDIAN_ADMIN_SESSION_SECRET");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
