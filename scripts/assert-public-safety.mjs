import { readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { escapeRegex, ieq, iincludes, isFile, mintIgnored, mintIgnoreRules, parseValidatorArgs, readText, sortedUnique } from "./lib/publication.mjs";

const normalizePage = (page) => page.trim().replaceAll("\\", "/").replace(/^\/+/, "").replace(/\.mdx$/i, "").replace(/\/+$/, "");
const trimSlashes = (value) => value.replace(/^\/+|\/+$/g, "");
const publishedText = new Set([".css", ".csv", ".html", ".js", ".json", ".jsonl", ".jsx", ".md", ".svg", ".txt", ".xml", ".yaml", ".yml"]);

function collectNavigation(node, branches, field) {
  if (Array.isArray(node)) return node.flatMap((item) => collectNavigation(item, branches, field));
  if (typeof node === "string") return field ? [] : [normalizePage(node)];
  if (!node || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) => {
    if (field && ieq(key, field)) return [value];
    return iincludes(branches, key) ? collectNavigation(value, branches, field) : [];
  });
}

function frontmatterValue(body, key) {
  const match = new RegExp(`^${escapeRegex(key)}:\\s*(.*?)\\s*$`, "im").exec(body);
  return match ? match[1].trim().replace(/^["']+|["']+$/g, "") : null;
}

function localLinkExists(root, file, raw) {
  let target = raw.trim().replace(/^[<>"']+|[<>"']+$/g, "");
  if (!target.trim() || /^(?:#|https?:|mailto:|tel:|data:|javascript:|\/\/)/i.test(target) || /^\{.*\}$/.test(target)) return true;
  try { target = decodeURIComponent(target.split(/[?#]/, 1)[0]); }
  catch { return false; }
  if (!target.trim()) return true;
  target = target.replaceAll("\\", "/");
  const directoryLink = target.endsWith("/");
  const candidate = target.startsWith("/") ? path.resolve(root, target.replace(/^\/+/, "")) : path.resolve(path.dirname(file), target);
  const relative = path.relative(root, candidate);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
  if (directoryLink) return isFile(path.join(candidate, "index.mdx"));
  return isFile(candidate) || (!path.extname(candidate) && (isFile(`${candidate}.mdx`) || isFile(path.join(candidate, "index.mdx"))));
}

const dotNetSpace = "\\p{Z}\\t-\\r\\u0085";
const dotNetWord = "\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}";
const bmpWord = (characters) => `(?:(?=[\\u0000-\\uFFFF])[${characters}])`;
const boundaryWord = bmpWord(`${dotNetWord}\\u200C\\u200D`);
const dotNetBoundary = `(?:(?<=${boundaryWord})(?!${boundaryWord})|(?<!${boundaryWord})(?=${boundaryWord}))`;
const strictEnd = "(?![\\s\\S])";
const caseLocale = process.platform === "win32" ? Intl.DateTimeFormat().resolvedOptions().locale
  : process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "C";
const invariantCase = /^(?:1|true)$/i.test(process.env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT ?? "") || /^(?:C|POSIX)(?:[.@]|$)/i.test(caseLocale);
const turkicCase = !invariantCase && /^(?:tr|az)(?:[-_.@]|$)/i.test(caseLocale);

function asciiCase(letters) {
  const start = letters.charCodeAt(0);
  const end = letters.charCodeAt(letters.length - 1);
  const variants = new Set();
  for (let code = start; code <= end; code += 1) {
    const letter = String.fromCharCode(code);
    const lower = letter.toLowerCase();
    const upper = letter.toUpperCase();
    if (turkicCase && lower === "i") {
      variants.add(letter);
      variants.add(letter === "I" ? "ı" : "İ");
      continue;
    }
    variants.add(lower);
    variants.add(upper);
    if (lower === "k") variants.add("K");
    if (lower === "i" && !invariantCase) variants.add("İ");
  }
  return [...variants].join("");
}

function compilePolicyPattern(pattern, defaultInsensitive = false) {
  const options = /^\(\?([ims]+)\)/.exec(pattern);
  const flags = options?.[1] ?? "";
  const fold = defaultInsensitive || flags.includes("i");
  const multiline = flags.includes("m");
  const escapes = new Map([["\\\"", '"'], ["\\'", "'"], ["\\s", `[${dotNetSpace}]`], ["\\w", bmpWord(dotNetWord)], ["\\b", dotNetBoundary]]);
  const translateClass = (characterClass) => characterClass.replace(/\\.|[a-z](?:-[a-z])?/gi, (token) => {
    if (token === "\\s") return dotNetSpace;
    if (token === "\\\"" || token === "\\'") return token.slice(1);
    if (token.startsWith("\\")) return token;
    return fold ? asciiCase(token) : token;
  });
  const source = pattern.slice(options?.[0].length ?? 0).replace(/\[(?:\\.|[^\\\]])*\]|\\.|[$^.]|[a-z]/gi, (token) => {
    if (token.startsWith("[")) return translateClass(token);
    if (token === "$") return multiline ? `(?=\\n|${strictEnd})` : `(?=\\n?${strictEnd})`;
    if (token === "^" && multiline) return "(?<![^\\n])";
    if (token === "." && !flags.includes("s")) return "[^\\n]";
    if (escapes.has(token)) return escapes.get(token);
    return fold && /^[a-z]$/i.test(token) ? `[${asciiCase(token)}]` : token;
  });
  return new RegExp(source, flags.includes("s") ? "su" : "u");
}

function policyPatterns(rules) {
  if (!Array.isArray(rules)) throw new Error("Public-safety policy must declare forbiddenContentPatterns");
  return rules.map(({ pattern, id }) => {
    try {
      const regex = compilePolicyPattern(pattern);
      return { id, regex, openApiRegex: pattern.startsWith("(?i") ? regex : compilePolicyPattern(pattern, true) };
    } catch (error) { throw new Error(`Invalid public-safety regex '${id}': ${error.message}`); }
  });
}

function publishedContentFindings(relative, content, patterns) {
  return patterns.filter(({ regex }) => regex.test(content)).map(({ id }) => `published file '${relative}' matches forbidden content rule '${id}'`);
}

function main() {
  const selfTest = process.argv[2] === "--self-test";
  const keys = ["repo-root", "docs-config-path", "policy-path"];
  const values = parseValidatorArgs(process.argv.slice(selfTest ? 3 : 2), keys, keys);
  const root = realpathSync(values["repo-root"]?.trim() || path.resolve(import.meta.dirname, ".."));
  const docsFile = values["docs-config-path"]?.trim() || path.join(root, "docs.json");
  const policyFile = values["policy-path"]?.trim() || path.join(root, "public-safety-policy.json");
  if (!isFile(policyFile)) throw new Error(`Required public-safety input is missing: ${policyFile}`);
  const policy = JSON.parse(readText(policyFile));
  if (Number(policy.version) !== 2) throw new Error(`Unsupported public-safety policy version '${policy.version}'`);
  if (!ieq(policy.publicationMode, "public-only")) throw new Error(`mintlify-docs must use publicationMode 'public-only'; got '${policy.publicationMode}'`);
  const patterns = policyPatterns(policy.forbiddenContentPatterns);
  if (selfTest) {
    const findings = publishedContentFindings("notes.md", "Contact us at https://kombify-x.onrender.com\n", patterns);
    const expected = "published file 'notes.md' matches forbidden content rule 'provider-origin'";
    if (!findings.includes(expected)) throw new Error("Public-safety self-test accepted a provider origin before a final newline");
    console.log(expected);
    console.log("public_safety_self_test: PASS");
    return;
  }
  if (!isFile(docsFile)) throw new Error(`Required public-safety input is missing: ${docsFile}`);
  const docsRaw = readText(docsFile);
  const { navigation } = JSON.parse(docsRaw);
  if (!navigation || typeof navigation !== "object") throw new Error("docs.json is missing navigation");
  const errors = [];
  if (/"public"\s*:\s*false/im.test(docsRaw)) errors.push("docs.json contains public:false; this repository has no restricted navigation mode");
  if (/"(?:audience|authentication|restricted)"\s*:/im.test(docsRaw)) errors.push("docs.json contains a restricted-audience property; all navigation is public");

  const publicPages = sortedUnique(collectNavigation(navigation, ["pages", "groups", "tabs", "languages", "root"]).filter(Boolean));
  const tabs = collectNavigation(navigation, ["languages", "tabs", "groups"], "tab").filter((tab) => typeof tab === "string" && tab.trim());
  const languages = Object.entries(navigation).filter(([key]) => ieq(key, "languages")).flatMap(([, entries]) => entries)
    .map((entry) => Object.entries(entry).find(([key]) => ieq(key, "language"))?.[1]).filter(Boolean);
  for (const tab of tabs) if (!iincludes(policy.allowedNavigationTabs, tab)) errors.push(`navigation tab '${tab}' is outside the approved public scope`);
  for (const language of languages) if (!iincludes(policy.allowedNavigationLanguages, language)) errors.push(`navigation language '${language}' is outside the approved public scope`);
  const exactPages = policy.allowedExactPages.map(normalizePage);
  const prefixes = policy.allowedPagePrefixes.map((prefix) => `${normalizePage(prefix).toLowerCase()}/`);
  for (const page of publicPages) {
    if (!iincludes(exactPages, page) && !prefixes.some((prefix) => page.toLowerCase().startsWith(prefix))) errors.push(`public page '${page}.mdx' is outside the approved public scope`);
  }

  const apiKey = (source, directory) => `${String(source ?? "").replace(/^\/+/, "")}|${trimSlashes(String(directory ?? ""))}`;
  const allowedApis = (policy.allowedOpenApiReferences ?? []).map(({ source, directory }) => apiKey(source, directory));
  for (const reference of collectNavigation(navigation, ["pages", "groups", "tabs", "languages", "anchors", "dropdowns", "versions"], "openapi")) {
    const source = String(typeof reference === "string" ? reference : reference?.source ?? "").replace(/^\/+/, "");
    const key = apiKey(source, reference?.directory);
    if (!iincludes(allowedApis, key)) { errors.push(`navigation OpenAPI reference '${key}' is outside the approved public scope`); continue; }
    const specFile = path.join(root, source);
    if (!isFile(specFile)) { errors.push(`navigation OpenAPI reference '${source}' does not exist`); continue; }
    const spec = readText(specFile);
    if (/^\s*(?:-\s+)?['"]?x-kombify-[a-z-]+['"]?\s*:/m.test(spec)) errors.push(`OpenAPI reference '${source}' carries x-kombify-* annotations; only the published public artifact may be referenced`);
    for (const { id, openApiRegex } of patterns) {
      if (openApiRegex.test(spec)) errors.push(`OpenAPI reference '${source}' matches forbidden public content '${id}'`);
    }
  }

  const files = readdirSync(root, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .filter((file) => !file.split("/").some((part) => iincludes(policy.excludedDirectories, part)));
  const mdx = files.filter((file) => /\.mdx$/i.test(file));
  const mdxPages = sortedUnique(mdx.map(normalizePage));
  for (const page of publicPages) if (!iincludes(mdxPages, page)) errors.push(`public navigation references missing page '${page}.mdx'`);
  for (const page of mdxPages) if (!iincludes(publicPages, page)) errors.push(`MDX page '${page}.mdx' is directly publishable but absent from the public docs.json allowlist`);

  let links = 0;
  for (const relative of mdx) {
    const file = path.join(root, relative);
    const content = readText(file);
    const frontmatter = /^---\r?\n(.*?)\r?\n---(?:\r?\n|$)/s.exec(content)?.[1];
    if (frontmatter === undefined) { errors.push(`'${relative}' has missing or malformed frontmatter`); continue; }
    const field = (key) => frontmatterValue(frontmatter, key);
    for (const key of ["title", "description"]) if (!field(key)?.trim()) errors.push(`'${relative}' is missing required frontmatter '${key}'`);
    for (const [key, expected] of [["public", "true"], ["audience", "public"]]) {
      const value = field(key);
      if (value !== null && !ieq(value, expected)) errors.push(`'${relative}' declares ${key}:${value}; only ${key}:${expected} is permitted`);
    }
    for (const key of policy.forbiddenFrontmatterKeys) if (field(key) !== null) errors.push(`'${relative}' uses forbidden restricted-publication frontmatter '${key}'`);
    for (const key of ["draft", "hidden"]) if (ieq(field(key), "true")) errors.push(`'${relative}' uses ${key}:true; hidden routes are still directly publishable`);
    for (const prefix of policy.forbiddenPathPrefixes) if (normalizePage(relative).toLowerCase().startsWith(prefix.toLowerCase())) errors.push(`'${relative}' is under forbidden public path prefix '${prefix}'`);
    for (const { id, regex } of patterns) if (regex.test(content)) errors.push(`'${relative}' matches forbidden content rule '${id}'`);
    for (const [, target] of [...content.matchAll(/\]\(([^)]+)\)/g), ...content.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)]) {
      links += 1;
      if (!localLinkExists(root, file, target)) errors.push(`'${relative}' contains unresolved local link '${target}'`);
    }
  }

  const ignore = mintIgnoreRules(root);
  let published = 0;
  for (const relative of files) {
    if (!publishedText.has(path.extname(relative).toLowerCase()) || mintIgnored(relative, ignore)) continue;
    published += 1;
    const content = readText(path.join(root, relative));
    errors.push(...publishedContentFindings(relative, content, patterns));
  }
  if (errors.length) {
    console.log("public safety errors:");
    for (const error of sortedUnique(errors)) console.log(` - ${error}`);
    throw new Error(`Public documentation safety validation failed with ${errors.length} finding(s)`);
  }
  console.log(["publication_mode: public-only", `approved_navigation_tabs: ${policy.allowedNavigationTabs.length}`,
    `public_allowlist_pages: ${publicPages.length}`, "direct_hidden_pages: 0", "forbidden_content_findings: 0",
    `local_links_checked: ${links}`, `published_files_checked: ${published}`, "public_safety: PASS"].join("\n"));
}

try { main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
