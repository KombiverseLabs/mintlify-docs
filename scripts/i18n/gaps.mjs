#!/usr/bin/env node
// Prints a Markdown translation-gap summary for one or more locales, for a
// release-docs job summary. Read-only; it never fails the job.
//
//   node scripts/i18n/gaps.mjs de
//   node scripts/i18n/gaps.mjs de es
//
// The queue comes from check.mjs --list-stale: missing counterparts are
// pending, and generated reference pages whose English source moved ahead are
// stale. Refresh them in a translation pull request (D-2026-09-28-05).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const codes = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
if (!codes.length) codes.push("de");

for (const code of codes) {
  const run = spawnSync(process.execPath, [join(here, "check.mjs"), code, "--list-stale"], { encoding: "utf8" });
  const lines = String(run.stdout || "").trim().split("\n").filter(Boolean);
  const summary = lines.find((line) => line.startsWith(`locale=${code} `)) || `locale=${code} check did not report`;
  const field = (name) => summary.match(new RegExp(`${name}=([0-9]+)`))?.[1] ?? "?";
  const stale = lines.filter((line) => line.startsWith(" ~ "));
  const problems = lines.filter((line) => line.startsWith(" - "));
  console.log(`### ${code} translation gaps`);
  console.log("");
  console.log(`- pending: ${field("pending_translation")}`);
  console.log(`- stale: ${field("stale_translation")}`);
  console.log(`- problems: ${field("problems")}`);
  if (stale.length) {
    console.log("");
    console.log("Stale pages (the English source moved ahead; refresh in a translation pull request):");
    for (const line of stale.slice(0, 30)) console.log(`- ${line.slice(3)}`);
    if (stale.length > 30) console.log(`- ... and ${stale.length - 30} more`);
  }
  if (problems.length) {
    console.log("");
    console.log("Problems:");
    for (const line of problems) console.log(`- ${line.slice(3)}`);
  }
  console.log("");
}
