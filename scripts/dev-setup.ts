#!/usr/bin/env tsx
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

export const LOCAL_REDIS_URL = "redis://localhost:6379";
export const LOCAL_UPSTASH_REST_URL = "http://localhost:8079";
export const LOCAL_UPSTASH_REST_TOKEN = "local-dev-token";

export const REQUIRED_LOCAL_ENV_VARS = [
  "PORT",
  "ALLOWED_ORIGIN",
  "STELLAR_NETWORK",
  "REDIS_URL",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "MERIDIAN_ADMIN_SESSION_SECRET",
  "VITE_API_URL",
] as const;

export function parseEnvText(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function setEnvValue(content: string, key: string, value: string): string {
  const pattern = new RegExp(`^${key}=.*$`, "m");
  if (pattern.test(content)) {
    return content.replace(pattern, `${key}=${value}`);
  }
  return `${content.trimEnd()}\n${key}=${value}\n`;
}

export interface BootstrapEnvOptions {
  examplePath?: string;
  targetPath?: string;
  generateSecret?: () => string;
}

export interface BootstrapEnvResult {
  created: boolean;
  targetPath: string;
  env: Record<string, string>;
}

/**
 * Copies `.env.example` to `.env.local` if `.env.local` does not already exist,
 * populating a fresh `MERIDIAN_ADMIN_SESSION_SECRET` and pointing the Redis /
 * Upstash variables at the local `docker-compose.yml` services. Never
 * overwrites an existing `.env.local`.
 */
export function bootstrapEnvFile(
  options: BootstrapEnvOptions = {}
): BootstrapEnvResult {
  const examplePath = options.examplePath ?? join(REPO_ROOT, ".env.example");
  const targetPath = options.targetPath ?? join(REPO_ROOT, ".env.local");
  const generateSecret =
    options.generateSecret ?? (() => randomBytes(32).toString("base64"));

  if (existsSync(targetPath)) {
    const existing = readFileSync(targetPath, "utf8");
    return {
      created: false,
      targetPath,
      env: parseEnvText(existing),
    };
  }

  if (!existsSync(examplePath)) {
    throw new Error(`Missing template env file at ${examplePath}`);
  }

  let content = readFileSync(examplePath, "utf8");
  content = setEnvValue(content, "REDIS_URL", LOCAL_REDIS_URL);
  content = setEnvValue(
    content,
    "UPSTASH_REDIS_REST_URL",
    LOCAL_UPSTASH_REST_URL
  );
  content = setEnvValue(
    content,
    "UPSTASH_REDIS_REST_TOKEN",
    LOCAL_UPSTASH_REST_TOKEN
  );
  content = setEnvValue(
    content,
    "MERIDIAN_ADMIN_SESSION_SECRET",
    generateSecret()
  );

  writeFileSync(targetPath, content, "utf8");
  return {
    created: true,
    targetPath,
    env: parseEnvText(content),
  };
}

/**
 * Verifies every variable required by the local stack is non-empty, throwing
 * an error that names every missing variable.
 */
export function validateRequiredEnv(
  env: Record<string, string | undefined>,
  required: readonly string[] = REQUIRED_LOCAL_ENV_VARS
): void {
  const missing = required.filter((key) => !env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing required local development environment variable${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}`
    );
  }
}

function buildWorkspaceDeps(): void {
  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  execFileSync(
    pnpmCmd,
    [
      "--filter",
      "@meridian/shared",
      "--filter",
      "@meridian/stellar-sdk-helpers",
      "--filter",
      "@meridian/api-core",
      "build",
    ],
    {
      cwd: REPO_ROOT,
      stdio: "inherit",
      // Windows refuses to spawn `.cmd` shims without a shell (EINVAL).
      shell: process.platform === "win32",
    }
  );
}

export function runDevSetup(argv = process.argv.slice(2)): void {
  const dirFlagIndex = argv.indexOf("--env-dir");
  const envDir =
    dirFlagIndex >= 0 && argv[dirFlagIndex + 1]
      ? resolve(argv[dirFlagIndex + 1]!)
      : REPO_ROOT;

  const { created, targetPath, env } = bootstrapEnvFile({
    examplePath: join(envDir, ".env.example"),
    targetPath: join(envDir, ".env.local"),
  });
  if (created) {
    console.log(`Created ${targetPath} from .env.example`);
  } else {
    console.log(`Keeping existing ${targetPath} (not overwritten)`);
  }

  validateRequiredEnv(env);
  console.log("Verified all required local environment variables.");

  if (!argv.includes("--skip-build")) {
    console.log("Building workspace dependencies...");
    buildWorkspaceDeps();
  }

  console.log(
    "Local setup complete. Run `docker compose up -d && pnpm dev` to start the stack."
  );
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    runDevSetup();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
