import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
const WRITABLE_LIFECYCLES = new Set(["active"]);
function runGit(args, cwd) {
 return spawnSync("git", args, {cwd, encoding:"utf8", windowsHide:true});
}

function gitRoot(path) {
  const result = runGit(["rev-parse", "--show-toplevel"], path);
  if (result.status !== 0) throw new Error(`Manifest repository is not a Git checkout: ${path}`);
  return resolve(result.stdout.trim());
}

export function sameFilesystemPath(left, right) {
  const normalizedLeft = realpathSync.native(resolve(left));
  const normalizedRight = realpathSync.native(resolve(right));
  return process.platform === "win32"
    ? normalizedLeft.toLocaleLowerCase("en-US") === normalizedRight.toLocaleLowerCase("en-US")
    : normalizedLeft === normalizedRight;
}

/** Main working tree of a checkout, even when `checkout` is a linked worktree. */
export function gitMainWorkingTree(checkout) {
  const toplevel = gitRoot(checkout);
  const result = runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], checkout);
  if (result.status !== 0 || !result.stdout.trim()) return toplevel;
  const commonDir = resolve(result.stdout.trim());
  return basename(commonDir) === ".git" ? dirname(commonDir) : toplevel;
}

function followRedirect(repositoryRoot) {
  const redirectPath = resolve(repositoryRoot, ".beads", "redirect");
  if (!existsSync(redirectPath)) return null;
  return resolve(repositoryRoot, readFileSync(redirectPath, "utf8").trim());
}

/** Parsed `<trackerDir>/metadata.json`, or null when absent or unreadable. */
export function readTrackerMetadata(trackerDir) {
  const path = resolve(trackerDir, "metadata.json");
  if (!existsSync(path)) return null;
  try {
    const metadata = JSON.parse(readFileSync(path, "utf8"));
    return metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : null;
  } catch {
    return null;
  }
}

/**
 * Store settings of a Cloudflare tracker: tracker, base, token_env. They live in
 * `.beads/cloudflare.json` because upstream bd may rewrite metadata.json and
 * drop unknown keys; older workspaces keep them in metadata.json. The
 * dedicated file wins.
 */
export function readCloudflareConfig(trackerDir) {
  const metadata = readTrackerMetadata(trackerDir) ?? {};
  let dedicated = {};
  try {
    const parsed = JSON.parse(readFileSync(resolve(trackerDir, "cloudflare.json"), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) dedicated = parsed;
  } catch {
    // Absent or unreadable: fall back to metadata.json.
  }
  const pick = (key) => {
    const value = dedicated[key] ?? metadata[key];
    return typeof value === "string" && value ? value : "";
  };
  return { tracker: pick("tracker"), base: pick("base"), tokenEnv: pick("token_env") };
}

/**
 * Per-user credentials file of the Cloudflare backend, shaped
 * {"<base url>":{"token":"..."}}, under the user config directory: %AppData%
 * on Windows, ~/Library/Application Support on macOS, $XDG_CONFIG_HOME or
 * ~/.config elsewhere. Returns null when no directory can be resolved.
 */
export function cloudflareCredentialsFile(env = process.env, platform = process.platform, home = homedir()) {
  const configHome = platform === "win32"
    ? env.APPDATA
    : platform === "darwin"
      ? resolve(home, "Library", "Application Support")
      : env.XDG_CONFIG_HOME || resolve(home, ".config");
  return configHome ? resolve(configHome, "beads-cloudflare", "credentials.json") : null;
}

/** Per-host static agent key file (`~/.config/beads-cloudflare/agent-key.env`), sibling to credentials.json. */
export function cloudflareAgentKeyFile(env = process.env, platform = process.platform, home = env.HOME || env.USERPROFILE || homedir()) {
  const credentials = cloudflareCredentialsFile(env, platform, home);
  return credentials ? resolve(dirname(credentials), "agent-key.env") : null;
}

const AGENT_KEY_TOKEN_SHAPE = /^[!-~]+$/u;

/**
 * Read a host's private `agent-key.env` (`export BEADS_CLOUDFLARE_TOKEN=...`, `export BEADS_CLOUDFLARE_BASE=...`).
 * Fails closed to null when missing, symlinked, non-private (non-Windows), malformed, or unbound to `base`.
 */
export function readCloudflareAgentKey({ base = "", tokenEnv = "BEADS_CLOUDFLARE_TOKEN", env = process.env, platform = process.platform, home = env.HOME || env.USERPROFILE || homedir(), file = cloudflareAgentKeyFile(env, platform, home) } = {}) {
  const expectedBase = String(base ?? "").trim().replace(/\/+$/u, "");
  if (!expectedBase || !file || !existsSync(file)) return null;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) return null;
    if (platform !== "win32" && (stat.mode & 0o077) !== 0) return null;
  } catch {
    return null;
  }
  let raw;
  try { raw = readFileSync(file, "utf8"); }
  catch { return null; }
  const values = {};
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(trimmed);
    if (!match) continue;
    let value = match[2].trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value.trim();
  }
  const token = values[tokenEnv] ?? "";
  if (!token || !AGENT_KEY_TOKEN_SHAPE.test(token)) return null;
  const fileBase = (values.BEADS_CLOUDFLARE_BASE ?? "").replace(/\/+$/u, "");
  if (!fileBase || fileBase !== expectedBase) return null;
  return { token, base: fileBase };
}

/** Missing native metadata requires bootstrap; it never selects a local database. */
export function trackerBackend(trackerDir) {
  const backend = readTrackerMetadata(trackerDir)?.backend;
  return typeof backend === "string" && backend ? backend : "unconfigured";
}

/**
 * Removes a `.beads/redirect` from a Cloudflare tracker directory. The file is
 * git-ignored local state of the retired Dolt transport, but upstream bd still
 * follows it even with BEADS_DIR set: reads and writes would reach the
 * redirected tracker while the caller believes it addressed this one. Returns
 * true when a redirect was (or, with `check`, would be) removed; throws a fixed
 * message when it cannot be removed, so no bd call runs against the wrong store.
 */
export function dropLeftoverRedirect(trackerDir, { log = (message) => console.error(message), check = false } = {}) {
  const redirect = resolve(trackerDir, "redirect");
  if (!existsSync(redirect) || trackerBackend(trackerDir) !== "cloudflare") return false;
  if (check) return true;
  try {
    rmSync(redirect, { force: true });
  } catch {
    throw new Error(`Refusing to run bd: the leftover ${redirect} could not be removed and would redirect bd to another tracker; delete it and retry.`);
  }
  if (existsSync(redirect)) {
    throw new Error(`Refusing to run bd: the leftover ${redirect} is still present and would redirect bd to another tracker; delete it and retry.`);
  }
  log(`removed the leftover ${redirect} (this tracker is the Cloudflare store; bd would otherwise follow the redirect)`);
  return true;
}

// Cloud and the folded Core share the workspace tracker; every other repository
// owns the tracker named by its lower-cased manifest id.
const WORKSPACE_TRACKER_REPOS = new Set(["kombify-Cloud", "kombify-Core"]);

export function cloudflareTrackerId(repo) {
  if (repo.path === "." || WORKSPACE_TRACKER_REPOS.has(repo.id)) return "kombify-workspace";
  // The store addresses a tracker as [a-z0-9]+(-[a-z0-9]+)*; `.github` folds to `github`.
  return repo.id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function hasCompleteTracker(repositoryRoot) {
  return trackerBackend(resolve(repositoryRoot, ".beads")) === "cloudflare";
}

export function resolveTarget(workspace, manifest, requestedRepo, standaloneRoot = "") {
  if (!requestedRepo) throw new Error("--repo is required");
  const repo = manifest.repos.find(
    (candidate) => candidate.id === requestedRepo || candidate.path === requestedRepo,
  );
  if (!repo) throw new Error(`Unknown manifest repository: ${requestedRepo}`);
  if (!WRITABLE_LIFECYCLES.has(repo.lifecycle)) {
    throw new Error(`Repository ${repo.id} is ${repo.lifecycle}; Beads writes are not allowed`);
  }

  const declaredPath = standaloneRoot ? resolve(standaloneRoot) : resolve(workspace, repo.path);
  if (standaloneRoot) {
    if (repo.kind === "subtree" || repo.path === ".") throw new Error("Standalone override requires an independent repository, not a folded component or workspace.");
    const origin = runGit(["remote", "get-url", "origin"], declaredPath);
    const allowed = [`https://github.com/KombiverseLabs/${repo.id}.git`, `https://github.com/KombiverseLabs/${repo.id}`, `git@github.com:KombiverseLabs/${repo.id}.git`];
    if (origin.status !== 0 || !allowed.some(url => url.toLowerCase() === origin.stdout.trim().toLowerCase())) throw new Error("Standalone checkout origin does not match the selected manifest repository; no tracker operation was performed.");
    if (!sameFilesystemPath(gitRoot(declaredPath), declaredPath)) throw new Error("Standalone override must be the repository root.");
  }
  if (!existsSync(declaredPath)) throw new Error(`Repository checkout is missing: ${declaredPath}`);
  const repositoryRoot = gitRoot(declaredPath);

  // Folded components (for example kombify-Core) share the workspace Git and
  // tracker authority. A stale nested .beads directory must not override it.
  if (!sameFilesystemPath(repositoryRoot, declaredPath)) {
    return trackerTarget(repo, declaredPath, repositoryRoot, repositoryRoot, "git-owner", workspace);
  }

  const redirectedTracker = repo.id === "kombify-Cloud" ? followRedirect(repositoryRoot) : null;
  if (redirectedTracker) {
    if (redirectedTracker !== resolve(workspace, ".beads") || trackerBackend(redirectedTracker) !== "cloudflare") throw new Error("Canonical Cloud workspace tracker is unavailable");
    return trackerTarget(repo, declaredPath, repositoryRoot, dirname(redirectedTracker), "redirect", workspace);
  }
  if (trackerBackend(resolve(repositoryRoot, ".beads")) === "cloudflare") return trackerTarget(repo, declaredPath, repositoryRoot, repositoryRoot, "direct", workspace);

  // Product worktrees live under the workspace directory tree. `bd -C` then
  // walks up into the workspace store. Bind an incomplete worktree tracker to
  // this Git repository's main working tree instead.
  const mainRoot = gitMainWorkingTree(repositoryRoot);
  if (!sameFilesystemPath(mainRoot, repositoryRoot) && !hasCompleteTracker(repositoryRoot)) {
    if (existsSync(resolve(mainRoot, ".beads"))) {
      return trackerTarget(repo, declaredPath, repositoryRoot, mainRoot, "linked-worktree", workspace);
    }
  }

  return trackerTarget(repo, declaredPath, repositoryRoot, repositoryRoot, "direct", workspace);
}

function trackerTarget(repo, declaredPath, repositoryRoot, trackerRoot, routing, workspaceRoot) {
  const trackerDir = resolve(trackerRoot, ".beads");
  return { repo, declaredPath, repositoryRoot, trackerRoot, trackerDir, routing, workspaceRoot, backend: trackerBackend(trackerDir) };
}
