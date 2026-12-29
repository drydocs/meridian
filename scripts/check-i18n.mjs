/**
 * Checks web i18n hygiene across `apps/web/src`:
 *
 *  1. Catalogue parity: `en.json` and `fr.json` expose the same leaf keys and
 *     non-empty string values.
 *  2. Key existence: every `t()` / `i18n.t()` / `mapError(..., t, key)` key
 *     used in `apps/web/src` (outside `__tests__`) exists in every catalogue,
 *     supporting i18next plural forms (`_one` + `_other`) and static prefixes
 *     of template-literal keys.
 *  3. Hardcoded JSX text: fails when JSX text nodes, JSX expression string
 *     literals, or user-facing JSX attributes (`aria-label`, `title`,
 *     `placeholder`, `alt`) contain alphanumeric text outside `t()`, unless
 *     explicitly listed with a documented `reason` in
 *     `scripts/i18n-allowlist.json`.
 */

import console from "node:console";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const USER_FACING_ATTRIBUTES = new Set([
  "aria-label",
  "title",
  "placeholder",
  "alt",
]);

const HAS_ALPHANUMERIC = /[\p{L}\p{N}]/u;

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function walkSourceFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") return [];
      return walkSourceFiles(full);
    }
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) return [];
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

function flattenCatalogue(obj, prefix = "", out = new Map()) {
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      flattenCatalogue(value, fullKey, out);
    } else {
      out.set(fullKey, value);
    }
  }
  return out;
}

function hasCatalogueKey(keys, key) {
  if (keys.has(key)) return true;
  if (keys.has(`${key}_one`) && keys.has(`${key}_other`)) return true;
  return false;
}

function hasCataloguePrefix(keys, prefix) {
  for (const key of keys.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

function unwrapExpression(expr) {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function collectTopLevelConstMaps(sourceFile) {
  const stringMaps = new Map();
  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const init = unwrapExpression(decl.initializer);
      if (!ts.isObjectLiteralExpression(init)) continue;
      const values = [];
      let allStrings = true;
      for (const prop of init.properties) {
        if (!ts.isPropertyAssignment(prop)) {
          allStrings = false;
          break;
        }
        const val = unwrapExpression(prop.initializer);
        if (
          ts.isStringLiteral(val) ||
          ts.isNoSubstitutionTemplateLiteral(val)
        ) {
          values.push({ value: val.text, node: val });
        } else {
          allStrings = false;
          break;
        }
      }
      if (allStrings && values.length > 0) {
        stringMaps.set(decl.name.text, values);
      }
    }
  }
  return stringMaps;
}

function extractKeyRefs(expr, constMaps, out = []) {
  const node = unwrapExpression(expr);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    out.push({ kind: "exact", value: node.text, node });
    return out;
  }
  if (ts.isTemplateExpression(node)) {
    if (node.head.text.length > 0) {
      out.push({ kind: "prefix", value: node.head.text, node });
    }
    return out;
  }
  if (ts.isConditionalExpression(node)) {
    extractKeyRefs(node.whenTrue, constMaps, out);
    extractKeyRefs(node.whenFalse, constMaps, out);
    return out;
  }
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  ) {
    extractKeyRefs(node.left, constMaps, out);
    extractKeyRefs(node.right, constMaps, out);
    return out;
  }
  if (ts.isElementAccessExpression(node)) {
    const target = unwrapExpression(node.expression);
    if (ts.isIdentifier(target) && constMaps.has(target.text)) {
      for (const entry of constMaps.get(target.text)) {
        out.push({ kind: "exact", value: entry.value, node: entry.node });
      }
    }
  }
  return out;
}

function extractRenderedStringLiterals(expr, out = []) {
  const node = unwrapExpression(expr);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    out.push({ text: node.text, node });
    return out;
  }
  if (ts.isTemplateExpression(node)) {
    if (node.head.text) out.push({ text: node.head.text, node: node.head });
    for (const span of node.templateSpans) {
      if (span.literal.text) {
        out.push({ text: span.literal.text, node: span.literal });
      }
    }
    return out;
  }
  if (ts.isConditionalExpression(node)) {
    extractRenderedStringLiterals(node.whenTrue, out);
    extractRenderedStringLiterals(node.whenFalse, out);
    return out;
  }
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      extractRenderedStringLiterals(node.right, out);
    } else if (
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    ) {
      extractRenderedStringLiterals(node.left, out);
      extractRenderedStringLiterals(node.right, out);
    }
  }
  return out;
}

function getTranslationKeyArg(callExpr) {
  const callee = callExpr.expression;
  // Direct t(key, ...), i18n.t(key, ...), this.props.t(key, ...)
  if (ts.isIdentifier(callee) && callee.text === "t") {
    return callExpr.arguments[0] ?? null;
  }
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "t") {
    const obj = callee.expression;
    if (
      (ts.isIdentifier(obj) && obj.text === "i18n") ||
      (ts.isPropertyAccessExpression(obj) && obj.name.text === "props")
    ) {
      return callExpr.arguments[0] ?? null;
    }
  }
  // mapError(err, t, fallbackKey)
  if (
    ts.isIdentifier(callee) &&
    callee.text === "mapError" &&
    callExpr.arguments.length >= 3
  ) {
    return callExpr.arguments[2];
  }
  // translateWithFallback(t, key, ...) / invokeTranslator(t, key, ...)
  if (
    ts.isIdentifier(callee) &&
    (callee.text === "translateWithFallback" ||
      callee.text === "invokeTranslator") &&
    callExpr.arguments.length >= 2
  ) {
    return callExpr.arguments[1];
  }
  return null;
}

function lineNumber(sourceFile, node) {
  return (
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
  );
}

function loadAllowlist(allowlistPath, errors) {
  const allowed = new Map();
  if (!allowlistPath || !fs.existsSync(allowlistPath)) {
    return allowed;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(allowlistPath, "utf8"));
  } catch (err) {
    errors.push(
      `Failed to parse i18n allowlist ${allowlistPath}: ${err.message}`
    );
    return allowed;
  }

  if (!parsed || !Array.isArray(parsed.entries)) {
    errors.push(
      `i18n allowlist ${allowlistPath} must contain an "entries" array`
    );
    return allowed;
  }

  parsed.entries.forEach((entry, index) => {
    const label = `Allowlist entry #${index + 1}`;
    if (!entry || typeof entry !== "object") {
      errors.push(`${label} must be an object`);
      return;
    }
    if (typeof entry.file !== "string" || entry.file.trim() === "") {
      errors.push(`${label} is missing a non-empty "file"`);
      return;
    }
    if (typeof entry.text !== "string" || entry.text.trim() === "") {
      errors.push(`${label} (${entry.file}) is missing a non-empty "text"`);
      return;
    }
    if (typeof entry.reason !== "string" || entry.reason.trim() === "") {
      errors.push(
        `${label} (${entry.file}: ${JSON.stringify(entry.text)}) is missing a non-empty "reason"`
      );
      return;
    }
    const normalizedFile = toPosix(entry.file);
    const key = `${normalizedFile}\0${entry.text}`;
    allowed.set(key, {
      file: normalizedFile,
      text: entry.text,
      reason: entry.reason,
      used: false,
    });
  });

  return allowed;
}

/**
 * Validates i18n catalogues, `t()` keys, and JSX literals.
 *
 * @param {object} [options]
 * @param {string} [options.rootDir] - Repository root (used for relative paths)
 * @param {string} [options.srcDir] - Source directory to scan
 * @param {Record<string, string>} [options.catalogues] - Map of locale name -> JSON file path
 * @param {string | null} [options.allowlistPath] - Path to the JSON allowlist
 * @returns {string[]} List of error messages (empty when all checks pass)
 */
export function checkI18n(options = {}) {
  const defaultRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    ".."
  );
  const rootDir = path.resolve(options.rootDir ?? defaultRoot);
  const srcDir = path.resolve(
    options.srcDir ?? path.join(rootDir, "apps/web/src")
  );
  const cataloguePaths = options.catalogues ?? {
    "en.json": path.join(rootDir, "apps/web/messages/en.json"),
    "fr.json": path.join(rootDir, "apps/web/messages/fr.json"),
  };
  const allowlistPath =
    options.allowlistPath === undefined
      ? path.join(rootDir, "scripts/i18n-allowlist.json")
      : options.allowlistPath;

  const errors = [];
  const catalogues = new Map();

  for (const [name, filePath] of Object.entries(cataloguePaths)) {
    if (!fs.existsSync(filePath)) {
      errors.push(`Missing message catalogue: ${name} (${filePath})`);
      continue;
    }
    try {
      const json = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const flat = flattenCatalogue(json);
      for (const [key, value] of flat) {
        if (typeof value !== "string" || value.trim() === "") {
          errors.push(`${name}: key "${key}" must be a non-empty string`);
        }
      }
      catalogues.set(name, flat);
    } catch (err) {
      errors.push(`Failed to parse ${name}: ${err.message}`);
    }
  }

  // Catalogue parity: every key present in one catalogue must exist in all others.
  const catalogueEntries = Array.from(catalogues.entries());
  for (const [name, keys] of catalogueEntries) {
    for (const [otherName, otherKeys] of catalogueEntries) {
      if (name === otherName) continue;
      for (const key of keys.keys()) {
        if (!otherKeys.has(key)) {
          errors.push(
            `Catalogue mismatch: key "${key}" exists in ${name} but is missing from ${otherName}`
          );
        }
      }
    }
  }

  const allowlist = loadAllowlist(allowlistPath, errors);
  const sourceFiles = walkSourceFiles(srcDir);

  const checkJsxLiteral = (relPath, text, sourceFile, node, context) => {
    const normalized = text.replace(/\s+/g, " ").trim();
    if (!normalized || !HAS_ALPHANUMERIC.test(normalized)) return;

    const allowKey = `${relPath}\0${normalized}`;
    const allowed = allowlist.get(allowKey);
    if (allowed) {
      allowed.used = true;
      return;
    }

    errors.push(
      `${relPath}:${lineNumber(sourceFile, node)}: hardcoded JSX ${context} ${JSON.stringify(normalized)} outside t()`
    );
  };

  for (const file of sourceFiles) {
    const code = fs.readFileSync(file, "utf8");
    const isTsx = file.endsWith(".tsx");
    const sourceFile = ts.createSourceFile(
      file,
      code,
      ts.ScriptTarget.Latest,
      true,
      isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const relPath = toPosix(path.relative(rootDir, file));
    const constMaps = collectTopLevelConstMaps(sourceFile);

    const visit = (node) => {
      // 1. Check translation calls in all .ts and .tsx files
      if (ts.isCallExpression(node)) {
        const keyArg = getTranslationKeyArg(node);
        if (keyArg) {
          const refs = extractKeyRefs(keyArg, constMaps);
          for (const ref of refs) {
            for (const [catName, catKeys] of catalogueEntries) {
              const ok =
                ref.kind === "exact"
                  ? hasCatalogueKey(catKeys, ref.value)
                  : hasCataloguePrefix(catKeys, ref.value);
              if (!ok) {
                const descriptor =
                  ref.kind === "exact"
                    ? `missing key ${JSON.stringify(ref.value)}`
                    : `missing key prefix ${JSON.stringify(ref.value)}`;
                errors.push(
                  `${relPath}:${lineNumber(sourceFile, ref.node)}: ${descriptor} in ${catName}`
                );
              }
            }
          }
        }
      }

      // 2. Check hardcoded user-facing JSX text and attributes in .tsx files
      if (isTsx) {
        if (ts.isJsxText(node)) {
          checkJsxLiteral(
            relPath,
            node.getText(sourceFile),
            sourceFile,
            node,
            "text"
          );
        } else if (ts.isJsxAttribute(node)) {
          const attrName = node.name.getText(sourceFile);
          if (USER_FACING_ATTRIBUTES.has(attrName) && node.initializer) {
            if (ts.isStringLiteral(node.initializer)) {
              checkJsxLiteral(
                relPath,
                node.initializer.text,
                sourceFile,
                node.initializer,
                `attribute "${attrName}"`
              );
            } else if (
              ts.isJsxExpression(node.initializer) &&
              node.initializer.expression
            ) {
              const literals = extractRenderedStringLiterals(
                node.initializer.expression
              );
              for (const lit of literals) {
                checkJsxLiteral(
                  relPath,
                  lit.text,
                  sourceFile,
                  lit.node,
                  `attribute "${attrName}"`
                );
              }
            }
          }
        } else if (
          ts.isJsxExpression(node) &&
          node.expression &&
          !ts.isJsxAttribute(node.parent)
        ) {
          const literals = extractRenderedStringLiterals(node.expression);
          for (const lit of literals) {
            checkJsxLiteral(
              relPath,
              lit.text,
              sourceFile,
              lit.node,
              "expression"
            );
          }
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  for (const entry of allowlist.values()) {
    if (!entry.used) {
      errors.push(
        `Stale i18n allowlist entry: ${entry.file} (${JSON.stringify(entry.text)}) did not match any JSX literal`
      );
    }
  }

  return errors;
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : "";
if (invokedPath === import.meta.url) {
  const errors = checkI18n();
  if (errors.length > 0) {
    console.error(
      "i18n check failed:\n" + errors.map((e) => `  - ${e}`).join("\n")
    );
    process.exit(1);
  }
  console.log("i18n checks passed.");
}
