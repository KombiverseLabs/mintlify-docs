import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const repository = 'KombiverseLabs/kombify-workspace';
// The plugin source authority is this directory of a kombify-workspace checkout (D-2026-10-30-10).
const PLUGINS_DIR = 'platform/plugins';
const origin = `https://github.com/${repository}.git`;
const sourcePaths = ['package.json', 'tooling/install-kombify-mcp.mjs', 'tooling/kombify-mcp-auth.mjs', 'tooling/codex-mcp-host.mjs', 'tooling/codex-agents-host.mjs', 'tooling/cursor-mcp-config.mjs'];

// Codex chooses its native configuration with CODEX_HOME. Broker/cache/runtime
// overrides are separate authorities and are not silently redirected to default.
export function staffMcpEnvironment(env = process.env) {
  for (const [key, code] of [
    ['KOMBIFY_MCP_HOME', 'mcp_custom_broker_home_unsupported'],
    ['KOMBIFY_MCP_STATE_DIR', 'mcp_custom_broker_state_unsupported'],
    ['KOMBIFY_MCP_SDK_RUNTIME_ROOT', 'mcp_custom_sdk_runtime_unsupported'],
  ]) {
    if (Object.entries(env).some(([name, value]) => name.toUpperCase() === key && value !== undefined && value !== '')) {
      const error = new Error(code); error.code = code; throw error;
    }
  }
  if (env.CODEX_HOME !== undefined && (typeof env.CODEX_HOME !== 'string' || !isAbsolute(env.CODEX_HOME))) {
    const error = new Error('mcp_codex_home_invalid'); error.code = error.message; throw error;
  }
  return Object.fromEntries(Object.entries(env).filter(([key]) => /^(PATH|PATHEXT|COMSPEC|HOME|USERPROFILE|SYSTEMROOT|WINDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|XDG_CONFIG_HOME|XDG_CACHE_HOME|CODEX_HOME|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|HTTPS_PROXY|HTTP_PROXY|NO_PROXY)$/i.test(key)));
}

// Obtains the owning installer; registration, SDK policy and actual host proof
// remain in Plugins. No provider credential/config is returned by this adapter.
export async function prepareStaffMcp({ root, host, checkout, surface = 'connect', install = false, inspectOnly = false, run = spawnSync, env = process.env } = {}) {
  if (surface !== 'connect') return { status: 'pending', code: 'mcp_surface_unsupported' };
  if (inspectOnly && install) return { status: 'pending', code: 'mcp_inspection_cannot_install' };
  if (env.GITHUB_ACTIONS === 'true') return { status: 'not-required', code: 'mcp_staff_host_not_ci' };
  const selected = host ?? (env.CODEX_THREAD_ID ? 'codex' : undefined);
  if (selected !== 'codex') return { status: 'pending', code: selected ? 'mcp_selected_host_unsupported' : 'mcp_host_selection_pending' };
  let childEnv;
  try { childEnv = staffMcpEnvironment(env); }
  catch (error) { return { status: 'pending', code: error.code, host: selected }; }
  childEnv.KOMBIFY_MCP_AUTH_MODE = 'staff-machine';
  // This workspace checkout or worktree, the workspace a product checkout sits in,
  // an explicit --plugins-source workspace checkout, else a dedicated sparse clone.
  const owner = [root, dirname(root)].find(p => existsSync(join(p, '.git')) && existsSync(join(p, PLUGINS_DIR, 'tooling', 'install-kombify-mcp.mjs')));
  const workspace = resolve(checkout || owner || join(homedir(), '.kombify', 'workspace-source'));
  const source = join(workspace, PLUGINS_DIR);
  const invoke = (command, args, cwd = root, timeout = 60_000, github = false) => run(command, args, { cwd, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...childEnv, ...(github ? Object.fromEntries(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR'].filter(k => env[k]).map(k => [k, env[k]])) : {}), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1' } });
  const authentication = ['-c', 'credential.https://github.com.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential'];
  const pending = code => ({ status: 'pending', code, host: selected, source, surface });
  const repairCommand = `node scripts/kombify-bootstrap.mjs mcp --mcp-host codex --mcp-surface ${surface} --install`;
  if (!existsSync(workspace)) {
    if (!install) return pending('mcp_plugins_source_missing');
    mkdirSync(dirname(workspace), { recursive: true });
    const cloned = invoke('git', [...authentication, 'clone', '--depth', '1', '--filter=blob:none', '--sparse', '--branch', 'main', '--single-branch', origin, workspace], root, 300_000, true);
    if (cloned.error || cloned.status !== 0) return pending('mcp_plugins_source_access_failed');
    const sparse = invoke('git', [...authentication, '-C', workspace, 'sparse-checkout', 'set', PLUGINS_DIR], root, 300_000, true);
    if (sparse.error || sparse.status !== 0) return pending('mcp_plugins_source_access_failed');
    const mark = invoke('git', ['-C', workspace, 'config', 'kombify.pluginsSource', 'dedicated'], root, 60_000);
    if (mark.error || mark.status !== 0) return pending('mcp_plugins_source_access_failed');
  }
  const git = args => invoke('git', ['-C', workspace, ...args], root, 60_000, true);
  // Only a clone this bootstrap made is moved; any other checkout is compared.
  const dedicated = git(['config', '--get', 'kombify.pluginsSource']).stdout?.trim() === 'dedicated';
  const remote = git(['remote', 'get-url', 'origin']);
  if (remote.status !== 0 || ![origin, origin.slice(0, -4), `git@github.com:${repository}.git`].some(url => url.toLowerCase() === remote.stdout.trim().toLowerCase())) return pending('mcp_plugins_source_identity_mismatch');
  // Only the dedicated clone follows main; a shared workspace checkout or worktree
  // is never moved, its plugin tree must equal the one on origin/main.
  if (dedicated) {
    const branch = git(['branch', '--show-current']);
    if (branch.status !== 0 || branch.stdout.trim() !== 'main') return pending('mcp_plugins_source_not_main');
  }
  if (install) {
    const fetch = git([...authentication, 'fetch', '--quiet', 'origin', 'main']);
    if (fetch.error || fetch.status !== 0) return pending('mcp_plugins_source_refresh_failed');
    if (dedicated) {
      const merge = git([...authentication, 'merge', '--ff-only', '--quiet', 'origin/main']);
      if (merge.error || merge.status !== 0) return pending('mcp_plugins_source_shared_unsettled');
    }
  }
  // The reported revision is origin/main: a shared checkout's HEAD may be an unpublished branch.
  const head = git(['rev-parse', 'origin/main']), trees = git(['rev-parse', `HEAD:${PLUGINS_DIR}`, `origin/main:${PLUGINS_DIR}`]);
  const [local, upstream] = trees.stdout?.trim().split(/\s+/) ?? [];
  if (head.status !== 0 || trees.status !== 0 || !local || local !== upstream) return pending('mcp_plugins_source_not_current');
  const dirty = git(['status', '--porcelain', '--', ...sourcePaths.map(p => `${PLUGINS_DIR}/${p}`)]);
  if (dirty.status !== 0 || dirty.stdout.trim()) return pending('mcp_plugins_source_unpublished');
  if (sourcePaths.some(p => !existsSync(join(source, p)))) return pending('mcp_plugins_bootstrap_adapter_unavailable');
  // The native broker verifies execution by renewing credentials. Inspection
  // must not invoke that probe or load a broker source that may be persisted.
  if (inspectOnly) return { ...pending('mcp_execution_unverified'), repair_command: repairCommand };
  const installer = join(source, 'tooling', 'install-kombify-mcp.mjs');
  {
    const installed = invoke(process.execPath, [installer, '--agents-only', '--staff-machine', ...(!install ? ['--check'] : [])], source);
    if (installed.error || installed.status !== 0) {
      let receipt; try { receipt = JSON.parse(installed.stdout); } catch { /* exact pending below */ }
      return pending(/^[a-z_]{1,100}$/.test(receipt?.code ?? '') ? receipt.code : 'mcp_installer_failed');
    }
  }
  const broker = join(homedir(), '.config', 'kombify-mcp', 'current', 'kombify-mcp-auth.mjs');
  if (!existsSync(broker)) return pending('mcp_broker_not_installed');
  const checkArgs = ['check', 'connect', '--verify', '--host', 'codex', '--profile', 'codex', '--isolated-state'];
  const checked = invoke(process.execPath, [broker, ...checkArgs], root);
  let proof; try { proof = JSON.parse(checked.stdout); } catch { /* reported below */ }
  if (!proof) return pending('mcp_native_receipt_unreadable');
  if (checked.error || checked.status !== 0 || proof?.ready !== true || proof.configuration !== 'passed' || proof.execution !== 'passed' || proof.credential_renewal !== 'passed' || proof.state_boundary !== 'empty_isolated_native_cache') {
    return { ...pending('mcp_native_machine_renewal_or_execution_pending'), failed_stage: proof?.failed_stage, credential_renewal: 'pending', repair_command: repairCommand };
  }
  return { status: 'ready', host: selected, surface, source, revision: head.stdout.trim(), sdk: proof.sdk, configuration: proof.configuration, identity_discovery: proof.discovery, identity_execution: proof.execution, credential_renewal: proof.credential_renewal, state_boundary: proof.state_boundary, checked_at: proof.checked_at };
}
