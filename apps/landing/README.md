# Landing page

The marketing page is served in English at `/` and in French at `/fr/`. Both
are rendered from one template and one copy file per language, so the two can
never drift apart in layout.

| File                  | Purpose                                                        |
| --------------------- | -------------------------------------------------------------- |
| `index.template.html` | Markup, styles and script, with `{{key}}` placeholders         |
| `content/en.json`     | English copy (the reference)                                   |
| `content/fr.json`     | French copy; must define exactly the same keys                 |
| `build.mjs`           | Renders `index.html` and `fr/index.html` (git-ignored outputs) |

```bash
node apps/landing/build.mjs   # writes apps/landing/index.html and apps/landing/fr/index.html
```

`scripts/build-vercel.sh` runs this before it checks the CSP hashes and copies
both pages into `dist/`.

## Placeholders

- `{{ key }}` inserts the copy value, HTML-escaped. Use it for plain text.
- `{{{ key }}}` inserts it as HTML. Use it only for headings that need `<br />`
  or `<span class="grad">`.
- A key the template uses but a language file lacks fails the build.

## Language, SEO and the app

- Each page sets `<html lang>`, a canonical URL, and reciprocal `hreflang`
  links (`en`, `fr`, and `x-default` pointing at English).
- The `EN` / `FR` switcher and the "Start Earning" button store the page's
  language in `localStorage` under `language`, the key the web app reads, so
  the app opens in the language the visitor was reading. Nothing redirects
  automatically.
- Numbers on the page are formatted for the page language (`4.0%` in English,
  `4,0 %` in French). Use a non-breaking space before `%`, `:` and `$` in French.

## Changing the page

The inline `<style>` and `<script>` are pinned by SHA-256 in `vercel.json` and
`scripts/check-security-headers.mjs`. After editing either, run
`pnpm test:csp-hashes`; it prints which hash is missing.

## Adding a language

1. Add `content/<code>.json` with the same keys as `en.json`.
2. Add an entry to `LOCALES` in `build.mjs` (path, output file, `og:locale`,
   switcher label).
3. Add rewrites for the new path and a header rule mirroring `/fr/:path*` in
   `vercel.json`, and map the locale to that route in `scripts/check-csp-hashes.mjs`.
4. Copy the page language onto the app's `language` values if the app supports it.
