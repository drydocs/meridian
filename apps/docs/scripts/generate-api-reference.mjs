import {
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../../..");
const SPEC_PATH = join(REPO_ROOT, "docs/openapi.yaml");
const OUTPUT_DIR = join(REPO_ROOT, "apps/docs/api");
const HTTP_METHODS = new Set([
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
]);
const MAX_REF_DEPTH = 3;

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function resolvePointer(reference) {
  if (!reference.startsWith("#/")) return undefined;
  return reference
    .slice(2)
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((current, part) => current?.[part], spec);
}

function resolveRefs(value, depth = 0, ancestry = new Set()) {
  if (Array.isArray(value)) {
    return value.map((item) => resolveRefs(item, depth, ancestry));
  }
  if (!value || typeof value !== "object") return value;

  if (typeof value.$ref === "string") {
    const reference = value.$ref;
    if (depth >= MAX_REF_DEPTH || ancestry.has(reference)) {
      return { ...value };
    }

    const target = resolvePointer(reference);
    if (!target)
      throw new Error(`Could not resolve OpenAPI reference: ${reference}`);

    const nextAncestry = new Set(ancestry);
    nextAncestry.add(reference);
    const resolved = resolveRefs(target, depth + 1, nextAncestry);
    const siblings = Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "$ref")
        .map(([key, item]) => [key, resolveRefs(item, depth, ancestry)])
    );
    return { ...resolved, ...siblings };
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      resolveRefs(item, depth, ancestry),
    ])
  );
}

function html(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\|/g, "&#124;");
}

function inlineSchema(schema) {
  if (!schema) return "—";
  return `<code>${html(JSON.stringify(schema))}</code>`;
}

function fencedSchema(schema) {
  return `\`\`\`json\n${JSON.stringify(schema, null, 2)}\n\`\`\``;
}

function cell(value) {
  return String(value ?? "—")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, "<br>");
}

function resolveObject(value) {
  return value ? resolveRefs(value) : {};
}

function operationParameters(pathItem, operation) {
  const parameters = new Map();
  for (const parameter of [
    ...(pathItem.parameters ?? []),
    ...(operation.parameters ?? []),
  ]) {
    const resolved = resolveObject(parameter);
    parameters.set(`${resolved.in}:${resolved.name}`, resolved);
  }
  return [...parameters.values()].filter((parameter) =>
    ["path", "query"].includes(parameter.in)
  );
}

function renderParameters(parameters) {
  if (parameters.length === 0) return "_No path or query parameters._\n";
  const lines = [
    "| In | Name | Required | Description | Schema |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const parameter of parameters) {
    lines.push(
      `| ${cell(parameter.in)} | \`${cell(parameter.name)}\` | ${parameter.required ? "Yes" : "No"} | ${cell(parameter.description)} | ${inlineSchema(parameter.schema)} |`
    );
  }
  return `${lines.join("\n")}\n`;
}

function renderRequestBody(body) {
  if (!body) return "_No request body._\n";
  const content = body.content ?? {};
  const sections = [
    `**Required:** ${body.required ? "Yes" : "No"}`,
    body.description ? `\n${body.description}` : "",
  ];
  for (const [mediaType, media] of Object.entries(content)) {
    sections.push(`\n**${mediaType} schema**\n\n${fencedSchema(media.schema)}`);
  }
  return `${sections.join("\n")}\n`;
}

function renderResponses(responses) {
  const lines = [
    "| Status | Description | Response schema |",
    "| --- | --- | --- |",
  ];
  for (const [status, responseValue] of Object.entries(responses ?? {})) {
    const response = resolveObject(responseValue);
    const schemas = Object.entries(response.content ?? {})
      .map(
        ([mediaType, media]) =>
          `<strong>${html(mediaType)}</strong> ${inlineSchema(media.schema)}`
      )
      .join("<br>");
    lines.push(
      `| \`${cell(status)}\` | ${cell(response.description)} | ${schemas || "—"} |`
    );
  }
  return `${lines.join("\n")}\n`;
}

function renderOperation(path, method, operation, pathItem) {
  const parameters = operationParameters(pathItem, operation);
  return [
    `## \`${method.toUpperCase()} ${path}\``,
    "",
    `**Operation ID:** \`${operation.operationId}\``,
    "",
    operation.summary ?? "_No summary provided._",
    "",
    operation.description ? `${operation.description}\n` : "",
    "### Parameters",
    "",
    renderParameters(parameters),
    "### Request body",
    "",
    renderRequestBody(
      operation.requestBody ? resolveObject(operation.requestBody) : undefined
    ),
    "### Responses",
    "",
    renderResponses(operation.responses),
    `[Error details](../architecture/api-errors#endpoint-error-matrix)`,
  ].join("\n");
}

const spec = parse(readFileSync(SPEC_PATH, "utf8"));
const tags = new Map();
const operations = new Set();
for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
  for (const [method, operation] of Object.entries(pathItem)) {
    if (!HTTP_METHODS.has(method)) continue;
    if (!operation.operationId) {
      throw new Error(
        `Missing operationId for ${method.toUpperCase()} ${path}`
      );
    }
    if (operations.has(operation.operationId)) {
      throw new Error(
        `Duplicate OpenAPI operationId: ${operation.operationId}`
      );
    }
    operations.add(operation.operationId);

    const operationTags = operation.tags?.length ? operation.tags : ["Other"];
    for (const tag of operationTags) {
      const slug = slugify(tag);
      if (!slug) throw new Error(`OpenAPI tag has no usable slug: ${tag}`);
      const existing = tags.get(slug);
      if (existing && existing.name !== tag) {
        throw new Error(`OpenAPI tags collide at generated slug "${slug}"`);
      }
      if (!existing) tags.set(slug, { name: tag, operations: [] });
      tags.get(slug).operations.push({ path, method, operation, pathItem });
    }
  }
}

if (tags.size === 0) throw new Error("No tagged OpenAPI operations found");

mkdirSync(OUTPUT_DIR, { recursive: true });
for (const file of readdirSync(OUTPUT_DIR)) {
  if (file.endsWith(".md") && file !== "index.md") {
    unlinkSync(join(OUTPUT_DIR, file));
  }
}

const sidebar = [{ text: "Overview", link: "/api/" }];
const index = [
  "# API Reference",
  "",
  "Generated from [`docs/openapi.yaml`](https://github.com/drydocs/meridian/blob/main/docs/openapi.yaml).",
  "",
  "Select an OpenAPI tag to browse its operations:",
  "",
];

for (const [slug, tag] of tags) {
  const filename = `${slug}.md`;
  const page = [
    `# ${tag.name}`,
    "",
    `This page documents ${tag.operations.length} operation${tag.operations.length === 1 ? "" : "s"} tagged **${tag.name}** in the Meridian API.`,
    "",
    ...tag.operations.flatMap(({ path, method, operation, pathItem }) => [
      renderOperation(path, method, operation, pathItem),
      "",
      "---",
      "",
    ]),
  ].join("\n");
  writeFileSync(join(OUTPUT_DIR, filename), page);

  const link = `/api/${slug}`;
  sidebar.push({ text: tag.name, link });
  index.push(
    `- [${tag.name}](${link}) — ${tag.operations.length} operation${tag.operations.length === 1 ? "" : "s"}`
  );
}

writeFileSync(join(OUTPUT_DIR, "index.md"), `${index.join("\n")}\n`);
writeFileSync(
  join(OUTPUT_DIR, "sidebar.json"),
  `${JSON.stringify(sidebar, null, 2)}\n`
);

console.log(
  `Generated API reference for ${operations.size} operations across ${tags.size} tags.`
);
