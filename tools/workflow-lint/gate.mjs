#!/usr/bin/env node
/**
 * `npm run lint:workflows` — workflow lint, VERSION=2. ENG-10146, plan 131 (static quality gates) SP06,
 * DESIGN D1 and D2, rulings Q1 and Q2.
 *
 * VENDORED unchanged (with tools.mjs) into backend, frontend, addin, admin, identity, mcp-gateway and
 * mcp-server; backend's copy is canonical. It needs those repositories' tools/findings-baseline/ and
 * tools/quality-gates/base.mjs, which are vendored the same way. Node built-ins only.
 *
 * Runs actionlint and zizmor over this repository's GitHub workflows, at the pinned releases tools.mjs
 * downloads and checks by sha256, and hands each tool's JSON to tools/findings-baseline/check.mjs. That
 * fails on a NEW finding and on a STALE baseline entry, identified by rule, file and anchor, never a line.
 * Baselines: tools/findings-baseline/actionlint.json and tools/findings-baseline/zizmor.json. With none
 * committed, check.mjs writes findings-baseline-<tool>.json beside it and prints VERDICT=NO_BASELINE; the
 * workflow uploads both as the `plan131-seeds` artifact and the builder commits them under the baseline names.
 *
 * Invocations, as each adapter's header requires:
 *   actionlint -verbose -config-file .github/actionlint.yaml -shellcheck <pinned> -pyflakes= -format '{{json .}}'
 *     exit 0 clean, 1 findings; anything else is the tool failing. -verbose logs to stderr only
 *     (command.go:175), so stdout stays the JSON.
 *   zizmor --offline --no-exit-codes --no-ignores --no-config --strict-collection --format json .
 *     --offline: no token and no network, so the online audits (known-vulnerable-actions, impostor-commit,
 *     ref-confusion, stale-action-refs and the like) do not run. --no-exit-codes: exit 0 with findings,
 *     so any non-zero exit is the tool failing. --strict-collection: an input that fails to parse or
 *     validate fails the run instead of being skipped with a warning (registry/input.rs:607-617).
 * check.mjs runs with --refuse-ignores over every workflow, composite action and dependabot file, plus the
 * actionlint config: an inline ignore marker or a zizmor config key that drops findings fails the gate.
 *
 * A clean report does not prove a file was read, so each tool's own log is checked against the files found:
 * - actionlint (v1.7.12 linter.go:305): `verbose: Collected N YAML files` once, N = the .yml and .yaml
 *   files under .github/workflows, recursively (linter.go:289-298 walks it that way); and never
 *   `Rule "shellcheck" was disabled` (linter.go:579, :582).
 * - zizmor (v1.33.1 main.rs:388-391): one `🌈 completed <path>` per input, and that set equals the found
 *   files zizmor takes from a repository root (registry/input.rs:195-223): direct children of
 *   .github/workflows, any action.yml or action.yaml, and .github/dependabot.yml or .yaml. RUST_LOG is
 *   removed from its environment, so the INFO level those lines need is the default (cli.rs:141).
 * And .github/actionlint.yaml may hold only `self-hosted-runner` and `config-variables` at the top level
 * and no `ignore` key anywhere: `paths` and its `ignore` (config.go:51, :69) drop findings unrefused.
 *
 * Two checks around check.mjs, as tools/knip-gate.mjs does (DESIGN D1, SP02 review finding F1): against
 * the merge base with the base branch (tools/quality-gates/base.mjs), an entry the pull request added to a
 * baseline prints RAISED and fails, and deleting a baseline the base holds fails.
 *
 * Output: TOOL lines (version, sha256, binary), each tool's exit line, INPUTS lines, check.mjs's lines (its
 * FINDINGS line among them), RAISED lines, then one WORKFLOW_LINT line with VERDICT=PASS|FAIL|NO_BASELINE
 * and, on FAIL, every reason (check.mjs's own `reason=` among them). Exit 0 on PASS.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { absentNote, addedOverBase, changesSince, noBaseNote, readAtBase } from '../quality-gates/base.mjs';
import { ensureTools, removeTools } from './tools.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = join(ROOT, 'tools', 'findings-baseline', 'check.mjs');
const CONFIG = '.github/actionlint.yaml';
const CONFIG_KEYS = ['self-hosted-runner', 'config-variables'];
const TIMEOUT_MS = 10 * 60 * 1000;
const MAX_BUFFER = 256 * 1024 * 1024;
const baselineOf = (tool) => `tools/findings-baseline/${tool}.json`;

console.log(
  'NOTE not refused, so a finding they drop still passes: this gate\'s own command-line flags, among them ' +
    '`-pyflakes=` (a `shell: python` step\'s script is not checked) and zizmor\'s --offline (its online audits do not run).',
);

/** Every file zizmor or actionlint reads under .github, as literal paths, so no glob can match nothing. */
function workflowFiles() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.ya?ml$/.test(entry.name)) found.push(path);
    }
  };
  if (existsSync(join(ROOT, '.github'))) walk('.github');
  return found.sort();
}

/** Reasons the actionlint config could hide findings: a top-level key not allowed, or `ignore` anywhere. */
function configKeys() {
  if (!existsSync(join(ROOT, CONFIG))) return [];
  const bad = [];
  readFileSync(join(ROOT, CONFIG), 'utf8')
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (/^\s*(#|$)/.test(line) || /^(---|\.\.\.)\s*$/.test(line)) return;
      const key = /^\s*(?:-\s+)?["']?([^"'\s:#][^"':#]*?)["']?\s*:(\s|$)/.exec(line)?.[1];
      if (/^\S/.test(line) && !CONFIG_KEYS.includes(key)) bad.push(`top-level key \`${key ?? line.trim()}\` (line ${i + 1})`);
      else if (key === 'ignore') bad.push(`key \`ignore\` (line ${i + 1})`);
    });
  for (const what of bad) {
    console.log(
      `ERROR ${CONFIG} holds ${what}. Only ${CONFIG_KEYS.join(' and ')} may sit at its top level and \`ignore\` ` +
        'nowhere: `paths` and its `ignore` drop findings that no baseline entry or ignore refusal would show.',
    );
  }
  return bad.length ? ['actionlint-config-key'] : [];
}

/** Runs one tool into a JSON file; returns { file, stderr }, or null when the tool failed rather than reported. */
function runTool(name, bin, args, okExits, env = process.env) {
  const out = join(mkdtempSync(join(tmpdir(), `workflow-lint-${name}-`)), `${name}.json`);
  const run = spawnSync(bin, args, { cwd: ROOT, env, encoding: 'utf8', maxBuffer: MAX_BUFFER, timeout: TIMEOUT_MS });
  writeFileSync(out, run.stdout ?? '');
  if (run.stderr) process.stdout.write(run.stderr);
  const bytes = Buffer.byteLength(run.stdout ?? '');
  console.log(`${name.toUpperCase()} exit=${run.status}${run.signal ? ` signal=${run.signal}` : ''} output=${out} bytes=${bytes}`);
  if (run.error || !okExits.includes(run.status) || bytes === 0) {
    console.log(
      `ERROR ${name} did not run to completion (${run.error?.message ?? `exit ${run.status}`}, ${bytes} byte(s) of JSON); ` +
        `exit ${okExits.join(' or ')} is a report, anything else is the tool failing, not a finding.`,
    );
    return null;
  }
  return { file: out, stderr: run.stderr ?? '' };
}

/** actionlint collected every workflow file and kept its shellcheck rule, by its own -verbose log. */
function actionlintRead(stderr, found) {
  const workflows = found.filter((f) => f.startsWith('.github/workflows/')).length;
  const collected = [...stderr.matchAll(/^verbose: Collected (\d+) YAML files\r?$/gm)].map((m) => Number(m[1]));
  const disabled = stderr.includes('Rule "shellcheck" was disabled');
  console.log(
    `INPUTS actionlint collected=${collected.join('+') || 'none'} workflow_files=${workflows} ` +
      `shellcheck=${disabled ? 'disabled' : 'enabled'}`,
  );
  const reasons = [];
  if (collected.length !== 1 || collected[0] !== workflows) {
    console.log(
      `ERROR actionlint printed ${collected.length} "Collected N YAML files" line(s) (${collected.join(', ') || 'none'}) ` +
        `for ${workflows} .yml/.yaml file(s) under .github/workflows; it did not read exactly those files.`,
    );
    reasons.push('actionlint-collected');
  }
  if (disabled) {
    console.log('ERROR actionlint printed `Rule "shellcheck" was disabled`: no `run:` script was checked.');
    reasons.push('actionlint-shellcheck-disabled');
  }
  return reasons;
}

/** The found files zizmor takes when it audits a repository root. */
const zizmorTakes = (f) =>
  /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f) || /(^|\/)action\.ya?ml$/.test(f) || /^\.github\/dependabot\.ya?ml$/.test(f);

/** zizmor completed exactly the found files it takes, by its own `🌈 completed` log lines. */
function zizmorRead(stderr, found) {
  const expected = new Set(found.filter(zizmorTakes));
  const completed = new Set();
  // ANSI colour codes stripped first, should a CI force colour on.
  const plain = stderr.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '');
  for (const m of plain.matchAll(/🌈 completed (.+?)\r?$/gm)) {
    completed.add(m[1].trim().replace(/\\/g, '/').replace(/^\.\//, ''));
  }
  const missing = [...expected].filter((f) => !completed.has(f)).sort();
  const extra = [...completed].filter((f) => !expected.has(f)).sort();
  console.log(`INPUTS zizmor completed=${completed.size} expected=${expected.size} missing=${missing.length} extra=${extra.length}`);
  if (missing.length) console.log(`ERROR zizmor never completed ${missing.join(', ')}; it audited no finding there.`);
  if (extra.length) console.log(`ERROR zizmor completed ${extra.join(', ')}, which the gate did not find under .github.`);
  return missing.length || extra.length ? ['zizmor-inputs'] : [];
}

/** check.mjs's verdict for one tool's findings file, PASS, FAIL or NO_BASELINE, and its own reason if any. */
function check(tool, findings, refuse) {
  const run = spawnSync(
    process.execPath,
    [CHECK, tool, findings, '--baseline', baselineOf(tool), '--refuse-ignores', ...refuse],
    { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: MAX_BUFFER, timeout: TIMEOUT_MS },
  );
  process.stdout.write(run.stdout ?? '');
  const found = (run.stdout ?? '').match(/^FINDINGS .* VERDICT=(PASS|FAIL|NO_BASELINE)(?: reason=(\S+))?/m);
  if (!found || (found[1] === 'PASS') !== (run.status === 0)) {
    console.log(`ERROR check.mjs exited ${run.status} and printed ${found ? `VERDICT=${found[1]}` : 'no FINDINGS line'}.`);
    return { verdict: 'FAIL', reason: null };
  }
  return { verdict: found[1], reason: found[2] ?? null };
}

/** Reasons this tool's baseline loosened against the base branch; prints RAISED and ERROR lines. */
function loosened(tool) {
  const path = baselineOf(tool);
  const base = readAtBase(path, { cwd: ROOT });
  if (base.state === 'no-base') console.log(noBaseNote(path, base));
  if (base.state === 'absent') console.log(absentNote(path, base));
  if (base.state !== 'present') return [];
  if (!existsSync(join(ROOT, path))) {
    console.log(`ERROR ${base.ref} holds ${path} and this branch deleted it. Restore it: a baseline is never re-seeded.`);
    return ['baseline-deleted'];
  }
  const entries = (text, where) => {
    const parsed = JSON.parse(text);
    if (parsed?.tool !== tool || !Array.isArray(parsed.findings)) throw new Error(`${where} is not a ${tool} baseline`);
    return parsed.findings;
  };
  const head = entries(readFileSync(join(ROOT, path), 'utf8'), path);
  const renames = changesSince(base.commit, { cwd: ROOT }).renames;
  const added = addedOverBase(head, entries(base.text, `${base.ref}:${path}`), renames);
  for (const f of added) {
    console.log(`RAISED rule=${f.rule} file=${f.file} anchor=${f.anchor}: ${path} never takes an entry ${base.ref}'s copy lacks`);
  }
  return added.length ? ['raised'] : [];
}

async function run() {
  const reasons = [];
  const tools = await ensureTools();
  if (!existsSync(join(ROOT, CONFIG))) {
    console.log(`ERROR ${CONFIG} is missing; it declares the self-hosted runner label actionlint must accept.`);
    reasons.push('no-config');
  }
  reasons.push(...configKeys());
  const found = workflowFiles();
  console.log(
    `NOTE ${found.length} file(s) found under .github, each read for ignore markers; ` +
      'the INPUTS lines count the files each tool itself read.',
  );
  const zizmorEnv = { ...process.env };
  delete zizmorEnv.RUST_LOG;
  const runs = {
    actionlint: () =>
      runTool(
        'actionlint',
        tools.actionlint,
        ['-verbose', '-config-file', CONFIG, '-shellcheck', tools.shellcheck, '-pyflakes=', '-format', '{{json .}}'],
        [0, 1],
      ),
    zizmor: () =>
      runTool(
        'zizmor',
        tools.zizmor,
        ['--offline', '--no-exit-codes', '--no-ignores', '--no-config', '--strict-collection', '--format', 'json', '.'],
        [0],
        zizmorEnv,
      ),
  };
  const inputsRead = { actionlint: actionlintRead, zizmor: zizmorRead };
  const verdicts = {};
  for (const [tool, start] of Object.entries(runs)) {
    const result = start();
    if (result) reasons.push(...inputsRead[tool](result.stderr, found));
    const checked = result ? check(tool, result.file, found) : { verdict: 'FAIL', reason: null };
    verdicts[tool] = checked.verdict;
    if (checked.verdict === 'FAIL') reasons.push(`${tool}-findings`);
    if (checked.reason) reasons.push(`${tool}-${checked.reason}`);
    reasons.push(...loosened(tool));
  }
  const pending = Object.values(verdicts).includes('NO_BASELINE');
  const final = reasons.length ? 'FAIL' : pending ? 'NO_BASELINE' : 'PASS';
  console.log(
    `WORKFLOW_LINT actionlint=${verdicts.actionlint} zizmor=${verdicts.zizmor} VERDICT=${final}` +
      (reasons.length ? ` reason=${reasons.join(',')}` : ''),
  );
  return final === 'PASS' ? 0 : 1;
}

try {
  process.exitCode = await run();
} catch (error) {
  console.log(`ERROR ${error.message}`);
  console.log('WORKFLOW_LINT VERDICT=FAIL reason=gate-error');
  process.exitCode = 1;
} finally {
  removeTools();
}
