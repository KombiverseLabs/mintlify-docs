import { readFileSync, statSync } from "node:fs";
import path from "node:path";

const defaultIgnore = [".git/", ".github/", ".claude/", ".agents/", ".idea/", ".vscode/", ".cursor/", ".mintlify/", "node_modules/",
  "README.md", "LICENSE.md", "CHANGELOG.md", "CONTRIBUTING.md"];

export const escapeRegex = (value) => String(value).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
const lower = (value) => String(value ?? "").toLowerCase();
export const ieq = (left, right) => lower(left) === lower(right);
export const iincludes = (list, value) => list.some((item) => ieq(item, value));
export const sortedUnique = (values) => [...new Map(values.map((value) => [lower(value), value])).values()]
  .sort((left, right) => left.localeCompare(right, "en", { sensitivity: "accent" }));

export function parseValidatorArgs(argv, keys, positional = []) {
  const normalize = (key) => key.toLowerCase().replaceAll("-", "");
  const result = {};
  for (let index = 0, offset = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("-") && positional[offset]) {
      result[positional[offset++]] = token;
      continue;
    }
    const match = /^(--?[a-z][a-z-]*)(?:[=:](.*))?$/is.exec(token);
    const key = match && keys.find((candidate) => normalize(candidate) === normalize(match[1]));
    if (!key) throw new Error(`Unknown argument: ${token}`);
    const value = match[2] ?? argv[++index];
    if (value === undefined) throw new Error(`Missing value for ${token}`);
    result[key] = value;
  }
  return result;
}

export const isFile = (file) => statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
export function readText(file) {
  const bytes = readFileSync(file);
  const bom = bytes.subarray(0, 4).toString("hex");
  if (["fffe0000", "0000feff"].includes(bom)) {
    const littleEndian = bom === "fffe0000";
    if (bytes.length % 4) throw new Error(`Invalid UTF-32 file: ${file}`);
    let text = "";
    for (let offset = 4; offset < bytes.length; offset += 4) {
      text += String.fromCodePoint(littleEndian ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset));
    }
    return text;
  }
  const encoding = bom.startsWith("fffe") ? "utf-16le" : bom.startsWith("feff") ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}

function ignoreRule(line) {
  let pattern = line.trim();
  if (!pattern || pattern.startsWith("#")) return null;
  const negated = pattern.startsWith("!");
  if (negated) pattern = pattern.slice(1);
  const directoryOnly = pattern.endsWith("/");
  pattern = pattern.replace(/\/+$/, "");
  const anchored = pattern.includes("/");
  pattern = pattern.replace(/^\/+/, "");
  if (!pattern) return null;
  const regex = [...pattern.matchAll(/\*\*\/|\*\*|./gs)].map(([token]) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return escapeRegex(token);
  }).join("");
  return { negated, regex: new RegExp(`${anchored ? "^" : "(?:^|/)"}${regex}${directoryOnly ? "/" : "(?:/|$)"}`) };
}

export function mintIgnoreRules(root) {
  const file = path.join(root, ".mintignore");
  return [...defaultIgnore, ...(isFile(file) ? readText(file).split(/\r?\n/) : [])].map(ignoreRule).filter(Boolean);
}

export function mintIgnored(relativePath, rules) {
  const last = rules.findLast(({ regex }) => regex.test(relativePath));
  return last ? !last.negated : false;
}

if (import.meta.main) {
  const [command, root, ...extra] = process.argv.slice(2);
  if (command !== "--ignored-paths" || !root || extra.length) throw new Error("usage: node publication.mjs --ignored-paths <repo-root> (JSON paths on stdin)");
  const paths = JSON.parse(readFileSync(0, "utf8"));
  if (!Array.isArray(paths) || paths.some((file) => typeof file !== "string")) throw new Error("Invalid publication path list");
  const rules = mintIgnoreRules(root);
  console.log(JSON.stringify(paths.filter((file) => mintIgnored(file, rules))));
}
