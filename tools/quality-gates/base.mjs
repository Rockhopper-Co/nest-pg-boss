/**
 * The base branch's copy of a committed baseline — ENG-10142 review finding F1, plan 131 (static quality
 * gates) DESIGN D1: a baseline only shrinks.
 *
 * Each SP02 gate compares its tool with the baseline committed on the pull request's own branch, so on that
 * comparison alone it cannot tell a fixed finding from a baseline the author loosened in the same commit.
 * These helpers read the baseline at the MERGE BASE with the base branch, so each gate can also refuse a
 * loosened baseline: an entry added, a count raised, the file deleted.
 *
 * Base: the merge base of `origin/$GITHUB_BASE_REF` and HEAD. GitHub sets GITHUB_BASE_REF on pull_request
 * runs, and epic-branch.yml `verify` checks out full history (`fetch-depth: 0`). There HEAD is the merge
 * commit, so the merge base is exactly the base the merge was computed against; a base that moved since
 * cannot make a pull request look loosened. No GITHUB_BASE_REF (a dispatch, a laptop): no comparison, and
 * the gate prints why. GITHUB_BASE_REF set and the ref unreadable: an error, never a skip.
 *
 * Renames: a file renamed since the merge base keeps its base entries under its new path (`git diff -M`),
 * so moving a file is not read as adding findings. A split or a copy is not followed.
 */
import { execFileSync } from 'node:child_process';

const git = (args, cwd) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

/**
 * { state: 'no-base', why } | { state: 'absent' | 'present', ref, commit, text? }.
 * Throws when GITHUB_BASE_REF names a branch this clone cannot read.
 */
export function readAtBase(path, { cwd, env = process.env, run = git } = {}) {
  const branch = env.GITHUB_BASE_REF;
  if (!branch) return { state: 'no-base', why: 'GITHUB_BASE_REF is unset, so this is not a pull request run' };
  const ref = `origin/${branch}`;
  let commit;
  try {
    commit = run(['merge-base', ref, 'HEAD'], cwd).trim();
  } catch (error) {
    throw new Error(`GITHUB_BASE_REF=${branch}, but no merge base of ${ref} and HEAD is readable (${error.message.trim()}); the checkout needs fetch-depth: 0`);
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`git merge-base ${ref} HEAD printed ${JSON.stringify(commit)}, not a commit`);
  // ls-tree tells "no such file at the base" from "unreadable"; `git show` fails the same way for both.
  const listed = run(['ls-tree', '--name-only', commit, '--', path], cwd).trim();
  if (listed !== path) return { state: 'absent', ref, commit };
  return { state: 'present', ref, commit, text: run(['show', `${commit}:${path}`], cwd) };
}

/** `git diff -z --name-status` output as [{ status, paths }]. */
export function parseNameStatus(raw) {
  const parts = raw.split('\0');
  const out = [];
  for (let i = 0; i < parts.length && parts[i] !== ''; ) {
    const status = parts[i];
    const count = /^[RC]/.test(status) ? 2 : 1;
    out.push({ status, paths: parts.slice(i + 1, i + 1 + count) });
    i += 1 + count;
  }
  return out;
}

/** { renames: Map(old path -> new path), changed: Set(new paths) } between `commit` and HEAD. */
export function changesSince(commit, { cwd, run = git } = {}) {
  const renames = new Map();
  const changed = new Set();
  for (const { status, paths } of parseNameStatus(run(['diff', '-z', '-M', '--name-status', commit, 'HEAD'], cwd))) {
    if (status.startsWith('R')) renames.set(paths[0], paths[1]);
    if (!status.startsWith('D')) changed.add(paths[paths.length - 1]);
  }
  return { renames, changed };
}

/**
 * Findings in `head` beyond what `base` holds, compared as a multiset of rule, file and anchor (check.mjs's
 * identity). A base finding in a renamed file moves to the new path, and so does an anchor that IS the path
 * (knip's `files` rule).
 *
 * A base copy written before findings-baseline VERSION 6 names the anchor `key`, so a base entry is read
 * from either field: otherwise the pull request that renamed the field reads as every entry added. Head
 * entries are read from `anchor` only; check.mjs refuses a head baseline still holding `key`.
 */
export function addedOverBase(head, base, renames = new Map()) {
  const id = (f) => JSON.stringify([f.rule, f.file, f.anchor]);
  const moved = (path) => renames.get(path) ?? path;
  const left = new Map();
  for (const f of base) {
    const anchor = f.anchor ?? f.key;
    const k = id({ rule: f.rule, file: moved(f.file), anchor: anchor === f.file ? moved(anchor) : anchor });
    left.set(k, (left.get(k) ?? 0) + 1);
  }
  return head.filter((f) => {
    const n = left.get(id(f)) ?? 0;
    left.set(id(f), n - 1);
    return n <= 0;
  });
}

/** The line every gate prints when there is no base to compare with. */
export function noBaseNote(file, base) {
  return (
    `NOTE base=none: ${base.why}. ${file} is not compared with the base branch's copy in this run, so a ` +
    'loosened baseline is refused only on a pull request run.'
  );
}

/** The line every gate prints when the base branch holds no copy yet (the seeding pull request). */
export function absentNote(file, base) {
  return `NOTE base=${base.ref}@${base.commit.slice(0, 9)} holds no ${file}, so there is nothing to compare it with.`;
}
