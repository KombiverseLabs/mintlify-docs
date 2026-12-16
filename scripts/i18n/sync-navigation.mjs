#!/usr/bin/env node
// Rebuilds the non-English language branches of docs.json from the English
// tree, so every locale keeps the same structure. English paths never change.
//
//   node scripts/i18n/sync-navigation.mjs            sync every configured locale
//   node scripts/i18n/sync-navigation.mjs de         sync one locale
//
// A locale is configured by scripts/i18n/labels/<code>.json (translated tab and
// group names, keyed by the English name) and an entry in LOCALES below.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const docsPath = join(root, "docs.json");

// code = Mintlify language code = folder prefix = URL prefix.
export const LOCALES = {
  de: { language: "de" },
  es: { language: "es" },
  "zh-Hans": { language: "zh-Hans" },
  hi: { language: "hi" },
  ar: { language: "ar" },
  fr: { language: "fr" },
};

const { allowedOpenApiReferences } = JSON.parse(readFileSync(join(root, "public-safety-policy.json"), "utf8"));

function localize(node, code, labels, previous) {
  if (Array.isArray(node)) {
    // Partial locales only publish guides and API references available in that language.
    return node
      .filter((n) => typeof n !== "string" || existsSync(join(root, code, `${n}.mdx`)))
      .filter((n) => !n.openapi || allowedOpenApiReferences.some((ref) =>
        ref.source === n.openapi.source && ref.directory === `${code}/${n.openapi.directory}`))
      .map((n) => {
        const prior = previous?.find((item) => n.root ? (typeof item === "string" ? item : item.root) === `${code}/${n.root}` :
          n.tab ? item.tab === (labels[n.tab] ?? n.tab) : false);
        return localize(n, code, labels, prior);
      })
      .filter((n) => !n.root || existsSync(join(root, n.root + ".mdx")))
      .filter((n) => !Array.isArray(n.groups) || n.groups.length > 0)
      .filter((n) => typeof n === "string" || !Array.isArray(n.pages) || n.pages.length > 0);
  }
  if (typeof node === "string") return `${code}/${node}`;
  // An English use case can gain a new Technology branch before its
  // translations are approved. Preserve links to the older app guides.
  if (previous && node.pages?.some((child) =>
    child.root?.endsWith("/architecture") && !existsSync(join(root, code, child.root + ".mdx")))) return previous;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if ((key === "tab" || key === "group") && typeof value === "string") {
      out[key] = labels[value] ?? value;
    } else if (key === "root" && typeof value === "string") {
      out[key] = `${code}/${value}`;
    } else if (key === "openapi" && value && typeof value === "object" && typeof value.directory === "string") {
      // One shared English spec; each locale renders its pages under its own prefix.
      out[key] = { ...value, directory: `${code}/${value.directory}` };
    } else if (key === "pages" || key === "groups" || key === "tabs") {
      out[key] = localize(value, code, labels, previous?.[key]);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function sync(docs, codes) {
  const nav = docs.navigation;
  if (!nav.languages) throw new Error("docs.json has no navigation.languages; run the initial migration first");
  const en = nav.languages.find((l) => l.language === "en");
  if (!en) throw new Error("navigation.languages has no en branch");
  const branches = new Map(nav.languages.map((branch) => [branch.language, branch]));
  for (const code of codes) {
    const cfg = LOCALES[code];
    if (!cfg) throw new Error(`locale ${code} is not configured in LOCALES`);
    const labelPath = join(root, "scripts", "i18n", "labels", `${code}.json`);
    const labels = existsSync(labelPath) ? JSON.parse(readFileSync(labelPath, "utf8")) : {};
    const { language: _l, default: _d, ...rest } = en;
    branches.set(code, { language: cfg.language, ...localize(rest, code, labels, branches.get(code)) });
  }
  nav.languages = [...branches.values()];
  return docs;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const docs = JSON.parse(readFileSync(docsPath, "utf8"));
  const requested = process.argv.slice(2);
  const codes = requested.length ? requested : Object.keys(LOCALES);
  writeFileSync(docsPath, JSON.stringify(sync(docs, codes), null, 2) + "\n");
  console.log(`synced ${codes.join(", ")}`);
}
