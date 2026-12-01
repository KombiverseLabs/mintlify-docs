import path from "node:path";
import { escapeRegex, ieq, isFile, parseValidatorArgs, readText } from "./lib/publication.mjs";

const absent = (status) => status === 404 || status === 410;

async function request(uri, { follow = false, content = false } = {}) {
  const signal = AbortSignal.timeout(15_000);
  let url = uri;
  try {
    for (let redirects = 0; ; redirects += 1) {
      const response = await fetch(url, { signal, redirect: "manual" });
      const redirect = response.headers.get("location");
      if (follow && redirect && [301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        if (redirects >= 5) throw new Error("Maximum redirects exceeded");
        url = new URL(redirect, url).href;
        continue;
      }
      if (content && response.status === 200) return { status: response.status, text: await response.text() };
      await response.body?.cancel();
      return { status: response.status, text: "" };
    }
  } catch (error) { throw new Error(`Remote public-safety request failed for ${uri}: ${error.message}`); }
}

function assertProjection(policy, name, content) {
  for (const route of policy.remoteForbiddenPaths) {
    const pattern = `(?:^|[\\s"'(>])(?:https?://[^/\\s<>"')]+)?${escapeRegex(route)}(?:[/#?\\s<>"')]|$)`;
    if (new RegExp(pattern, "im").test(content)) throw new Error(`${name} exposes forbidden path '${route}'`);
  }
  for (const marker of policy.remoteForbiddenMarkers) {
    if (new RegExp(escapeRegex(marker), "i").test(content)) throw new Error(`${name} exposes forbidden marker '${marker}'`);
  }
}

async function main() {
  const keys = ["base-url", "policy-path"];
  const values = parseValidatorArgs(process.argv.slice(2), keys, keys);
  const url = new URL(values["base-url"]);
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("Public-safety base URL must use HTTP or HTTPS");
  const base = url.origin;
  const file = values["policy-path"]?.trim() || path.resolve(import.meta.dirname, "../public-safety-policy.json");
  if (!isFile(file)) throw new Error(`Public-safety policy is missing: ${file}`);
  const policy = JSON.parse(readText(file));
  if (!ieq(policy.publicationMode, "public-only")) throw new Error("Remote public-safety smoke only supports publicationMode 'public-only'");
  for (const route of policy.localSmokePaths) {
    const uri = base + route;
    const { status } = await request(uri, { follow: true });
    if (status !== 200) throw new Error(`Expected public route ${uri} to return 200; got ${status}`);
    console.log(`remote_public_ok: ${uri}`);
  }
  for (const route of policy.remoteForbiddenPaths) {
    const uri = base + route;
    const { status } = await request(uri);
    if (!absent(status)) throw new Error(`Forbidden public route ${uri} must return 404 or 410; got ${status}`);
    console.log(`remote_forbidden_route_absent: ${uri} (${status})`);
  }
  for (const [fileName, label] of [["llms.txt", "llms"], ["sitemap.xml", "sitemap"]]) {
    const uri = `${base}/${fileName}`;
    const { status, text } = await request(uri, { follow: true, content: true });
    if (status === 200) {
      assertProjection(policy, fileName, text);
      console.log(`remote_${label}_projection: safe`);
    } else if (!absent(status)) throw new Error(`Unexpected ${label} response from ${uri}: ${status}`);
    else if (label === "llms") console.log(`remote_llms_projection: absent (${status})`);
  }
  console.log("remote_public_safety: PASS");
}

try { await main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
