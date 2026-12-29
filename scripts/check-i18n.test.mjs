import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkI18n } from "./check-i18n.mjs";

function makeFixture({
  en = {
    greeting: "Hello",
    items_one: "{{count}} item",
    items_other: "{{count}} items",
  },
  fr = {
    greeting: "Bonjour",
    items_one: "{{count}} élément",
    items_other: "{{count}} éléments",
  },
  files = {},
  allowlist = { entries: [] },
} = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "meridian-i18n-"));
  const srcDir = path.join(rootDir, "apps/web/src");
  const messagesDir = path.join(rootDir, "apps/web/messages");
  const scriptsDir = path.join(rootDir, "scripts");

  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(messagesDir, { recursive: true });
  fs.mkdirSync(scriptsDir, { recursive: true });

  const enPath = path.join(messagesDir, "en.json");
  const frPath = path.join(messagesDir, "fr.json");
  const allowlistPath = path.join(scriptsDir, "i18n-allowlist.json");

  fs.writeFileSync(enPath, JSON.stringify(en, null, 2));
  fs.writeFileSync(frPath, JSON.stringify(fr, null, 2));
  fs.writeFileSync(allowlistPath, JSON.stringify(allowlist, null, 2));

  for (const [relFile, content] of Object.entries(files)) {
    const full = path.join(srcDir, relFile);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }

  return {
    rootDir,
    srcDir,
    catalogues: { "en.json": enPath, "fr.json": frPath },
    allowlistPath,
  };
}

test("passes on valid translated JSX, plural keys, and documented allowlist entries", () => {
  const fixture = makeFixture({
    files: {
      "Page.tsx": `
        export function Page({ t, count }: { t: (k: string, o?: object) => string; count: number }) {
          return (
            <main>
              <p>404</p>
              <h1>{t("greeting")}</h1>
              <p>{t("items", { count })}</p>
            </main>
          );
        }
      `,
    },
    allowlist: {
      entries: [
        {
          file: "apps/web/src/Page.tsx",
          text: "404",
          reason: "HTTP status code; identical across locales.",
        },
      ],
    },
  });

  const errors = checkI18n(fixture);
  assert.deepEqual(errors, []);
});

test("fails when a t() key is missing from both catalogues", () => {
  const fixture = makeFixture({
    files: {
      "Missing.tsx": `
        export function Missing({ t }: { t: (k: string) => string }) {
          return <p>{t("does.not.exist")}</p>;
        }
      `,
    },
  });

  const errors = checkI18n(fixture);
  assert.ok(
    errors.some((e) => e.includes('missing key "does.not.exist" in en.json')),
    `Expected en.json missing-key error, got: ${errors.join("\n")}`
  );
  assert.ok(
    errors.some((e) => e.includes('missing key "does.not.exist" in fr.json')),
    `Expected fr.json missing-key error, got: ${errors.join("\n")}`
  );
});

test("fails when a t() key is missing from only one catalogue", () => {
  const fixture = makeFixture({
    en: { greeting: "Hello", onlyInEnglish: "Only English" },
    fr: { greeting: "Bonjour" },
    files: {
      "Partial.tsx": `
        export function Partial({ t }: { t: (k: string) => string }) {
          return <p>{t("onlyInEnglish")}</p>;
        }
      `,
    },
  });

  const errors = checkI18n(fixture);
  assert.ok(
    errors.some((e) => e.includes('missing key "onlyInEnglish" in fr.json')),
    `Expected fr.json missing-key error, got: ${errors.join("\n")}`
  );
});

test("fails on hardcoded JSX text outside t()", () => {
  const fixture = makeFixture({
    files: {
      "Hardcoded.tsx": `
        export function Hardcoded() {
          return <h1>Page not found</h1>;
        }
      `,
    },
  });

  const errors = checkI18n(fixture);
  assert.ok(
    errors.some(
      (e) =>
        e.includes("apps/web/src/Hardcoded.tsx") &&
        e.includes('hardcoded JSX text "Page not found" outside t()')
    ),
    `Expected hardcoded JSX text error, got: ${errors.join("\n")}`
  );
});

test("fails on hardcoded JSX expression literals and user-facing attributes", () => {
  const fixture = makeFixture({
    files: {
      "Attrs.tsx": `
        export function Attrs({ ready }: { ready: boolean }) {
          return (
            <div>
              <button aria-label="Close modal">{ready ? "Done" : "Working"}</button>
              <input placeholder="Enter amount" />
            </div>
          );
        }
      `,
    },
  });

  const errors = checkI18n(fixture);
  assert.ok(
    errors.some((e) => e.includes('attribute "aria-label" "Close modal"')),
    `Expected aria-label error, got: ${errors.join("\n")}`
  );
  assert.ok(
    errors.some((e) => e.includes('attribute "placeholder" "Enter amount"')),
    `Expected placeholder error, got: ${errors.join("\n")}`
  );
  assert.ok(
    errors.some((e) => e.includes('hardcoded JSX expression "Done"')),
    `Expected ternary expression error, got: ${errors.join("\n")}`
  );
});

test("fails when an allowlist entry omits its reason", () => {
  const fixture = makeFixture({
    files: {
      "Undocumented.tsx": `
        export function Undocumented() {
          return <p>404</p>;
        }
      `,
    },
    allowlist: {
      entries: [
        {
          file: "apps/web/src/Undocumented.tsx",
          text: "404",
          reason: "",
        },
      ],
    },
  });

  const errors = checkI18n(fixture);
  assert.ok(
    errors.some((e) => e.includes('missing a non-empty "reason"')),
    `Expected missing reason error, got: ${errors.join("\n")}`
  );
});

test("fails when a template-literal t() key prefix matches no catalogue entry", () => {
  const fixture = makeFixture({
    files: {
      "Dynamic.tsx": `
        export function Dynamic({ t, id }: { t: (k: string) => string; id: string }) {
          return <p>{t(\`unknownPrefix.\${id}\`)}</p>;
        }
      `,
    },
  });

  const errors = checkI18n(fixture);
  assert.ok(
    errors.some((e) =>
      e.includes('missing key prefix "unknownPrefix." in en.json')
    ),
    `Expected missing key prefix error, got: ${errors.join("\n")}`
  );
});

test("passes on the real repository", () => {
  const errors = checkI18n();
  assert.deepEqual(errors, []);
});
