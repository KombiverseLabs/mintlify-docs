// The names of the company values and where each lies in 1Password (SECRETS-ACCESS-STANDARD.md §2).
//
// internal/standards-enforcement/secret-names.json lists sets of environment names, one per purpose, and for every
// name the item and field of the vault `kombify`:
//   { "vault": "kombify", "sets": { "<project>/<config>": { "NAME": "item/field" } } }
// The list is the whole truth: a listed name is read from its place and from nowhere else, a name that is not listed is
// refused, and a failed read fails the caller. Names and places only, never a value.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SECRET_NAMES_FILE = 'internal/standards-enforcement/secret-names.json';
export const HOST_NAMES_FILE = join(homedir(), '.kombify', 'secret-names.json');
const SET = /^[a-z0-9][a-z0-9-]{0,99}\/[a-z0-9][a-z0-9_-]{0,99}$/;
const NAME = /^[A-Z][A-Z0-9_]{0,199}$/;
const PLACE = /^[a-z0-9][a-z0-9-]{0,99}\/[a-z0-9][a-z0-9-]{0,99}$/;
const VAULT = /^[a-z0-9][a-z0-9-]{0,99}$/;

export const setOf = ({ project, config }) => `${project}/${config}`;
const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// The whole list or a refusal: a list that cannot be trusted serves no name, so no reader goes elsewhere for one.
export function parseSecretNames(text) {
  const invalid = (detail) => { throw new Error(`SECRET_NAMES_INVALID ${SECRET_NAMES_FILE}: ${detail}; no name is read until it is repaired`); };
  let list;
  try { list = typeof text === 'string' ? JSON.parse(text) : text; } catch { invalid('not JSON'); }
  if (!plain(list) || !VAULT.test(list.vault ?? '') || !plain(list.sets)) invalid('no vault or sets');
  for (const [set, names] of Object.entries(list.sets)) {
    if (!SET.test(set) || !plain(names)) invalid(`set ${set}`);
    for (const [name, place] of Object.entries(names)) if (!NAME.test(name) || typeof place !== 'string' || !PLACE.test(place)) invalid(`${set} ${name}`);
  }
  return list;
}

// The list of this checkout; a checkout without one (a product repository) uses the copy the workspace left on this host.
export function loadSecretNames({ root, exists = existsSync, read = readFileSync } = {}) {
  const file = [join(root, SECRET_NAMES_FILE), HOST_NAMES_FILE].find((path) => exists(path));
  return file ? parseSecretNames(read(file, 'utf8')) : { vault: 'kombify', sets: {} };
}

export const listedNames = (scope, list) => Object.keys(own(list.sets, setOf(scope)) ?? {});

// { item, field, reference, label } of one name; a name its set does not list is refused with the sets that do.
export function placeOf(scope, list) {
  const place = own(own(list.sets, setOf(scope)) ?? {}, scope.name);
  if (!place) {
    const others = Object.keys(list.sets).filter((set) => own(list.sets[set], scope.name));
    throw new Error(`SECRET_NAME_UNKNOWN ${scope.name} is not in the set ${setOf(scope)}${others.length ? `; it is in ${others.join(', ')}` : ''}. Look it up: node scripts/op.mjs find ${scope.name}. A new value enters through SECRETS-ACCESS-STANDARD.md §3`);
  }
  const [item, field] = place.split('/');
  return { item, field, reference: `op://${list.vault}/${place}`, label: `1password:${place}` };
}

// The names of several sets at once: `NAME`, or `<set>/NAME` where the same name means different values.
export function findNames(asked, list) {
  const all = Object.entries(list.sets).flatMap(([set, names]) => Object.entries(names).map(([name, place]) => ({ set, name, place })));
  return asked.map((one) => {
    const cut = one.lastIndexOf('/');
    const name = one.slice(cut + 1);
    const wanted = cut < 0 ? '' : one.slice(0, cut);
    const hits = all.filter((entry) => entry.name === name && (!wanted || entry.set === wanted || entry.set.endsWith(`/${wanted}`)));
    if (!hits.length) throw new Error(`SECRET_NAME_UNKNOWN ${one}. Look it up: node scripts/op.mjs find ${name}`);
    const places = new Set(hits.map((hit) => hit.place));
    if (places.size > 1) throw new Error(`SECRET_NAME_AMBIGUOUS ${name} has different values: ${hits.map((hit) => `${hit.set}/${name}`).join(', ')}. Name the set`);
    const [project, config] = hits[0].set.split('/');
    return { project, config, name };
  });
}

const refused = (scope, place, reason) => new Error(`SECRET_READ_REFUSED ${scope.name} (${setOf(scope)}) lies in ${place.reference}: ${reason}. No other place holds it (SECRETS-ACCESS-STANDARD.md §4)`);

// The values of listed names, all in one go: { NAME: value }. One failed name fails the whole read. `access` is
// scripts/lib/op-access.mjs (injected in tests). A value is returned, never printed.
export async function readListed(scopes, list, { env = process.env, access } = {}) {
  const wanted = scopes.map((scope) => ({ scope, place: placeOf(scope, list) }));
  if (!wanted.length) return {};
  let mod = access;
  if (!mod) {
    try { mod = await import('./op-access.mjs'); } catch { throw refused(wanted[0].scope, wanted[0].place, 'scripts/lib/op-access.mjs is not in this checkout'); }
  }
  const token = await mod.resolveOpToken({ env });
  if (!token.token) throw refused(wanted[0].scope, wanted[0].place, `no 1Password service account token (${token.reason ?? 'no route'})`);
  const read = await mod.opReadMany(token.token, wanted.map((one) => one.place.reference), { env });
  const values = {};
  for (const { scope, place } of wanted) {
    const value = read.values.get(place.reference);
    if (!value) throw refused(scope, place, read.reasons.get(place.reference) ?? 'an empty value');
    values[scope.name] = value;
  }
  return values;
}
