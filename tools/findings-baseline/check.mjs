#!/usr/bin/env node
/**
 * findings-baseline — VERSION=8
 *
 * CANONICAL COPY: backend, tools/findings-baseline/ (check.mjs, ignores.mjs plus adapters/). Every other
 * repository vendors those files unchanged; change them here, bump VERSION, then re-copy. Plan 131
 * (static quality gates) DESIGN D1, sub-plan SP01. No dependencies: Node built-ins only (Node 22+).
 *
 * Fails when a tool reports a finding the committed baseline does not hold (NEW), and when the
 * baseline holds an entry the tool no longer reports (STALE), so a baseline only ever gets shorter.
 *
 * Identity is (tool, rule, file, anchor). The anchor is a symbol, a workflow route, a resource or a
 * hash of the matched text, NEVER a line number, so code that moves keeps its identity. Identities are
 * compared as a multiset: a finding reported twice needs two baseline entries. Each adapter's header
 * states the invocation its tool requires and what its anchor cannot tell apart.
 *
 * The field is `anchor`, not `key` (VERSION 6, ENG-10141): gitleaks' default `generic-api-key` rule
 * fires on the word key, a colon and a long mixed value, so a baseline entry naming a symbol with a
 * digit in it read as a leaked secret and failed backend's secret scan (run 47024385230). A VERSION 5
 * baseline still holding `key` is refused by name; rename the field, never the scanner's rules.
 *
 * Usage:
 *   node tools/findings-baseline/check.mjs <tool> <findings.json> [--baseline <path>] [--root <dir>]
 *        [--refuse-ignores <glob...>]
 *   <tool>: knip | ast-grep | actionlint | zizmor | tflint | trivy
 *   --baseline: default tools/findings-baseline/<tool>.json
 *   --root: the directory the tool ran in (default: the current directory). tflint ranges and the
 *           --refuse-ignores globs resolve against it.
 *   --refuse-ignores: every argument up to the next --option is a glob. Fails with
 *           VERDICT=FAIL reason=ignore-comment when a matched file holds a trivy or tfsec ignore
 *           comment (its sections in any order, as `trivy:exp:<date>:ignore:<id>`), `zizmor: ignore`,
 *           `tflint-ignore`, `ast-grep-ignore` or (in a .yml or .yaml file) `shellcheck disable=`; when a
 *           .trivyignore* file exists under --root, dot directories included; when trivy.yaml or trivy.yml
 *           exists at --root; or when a zizmor config file at --root holds a key that drops findings
 *           (ignores.mjs). A glob that matches nothing fails with reason=ignore-glob-empty. Its NOTE names
 *           the suppressions it does not refuse (NOT_REFUSED below).
 * Any other argument is a usage error.
 *
 * VERSION 8 (ENG-10390): the zizmor adapter drops use-trusted-publishing only on a proof that the step runs
 * `npm publish` of one package to GitHub Packages, which offers no trusted publishing, and prints a SKIPPED
 * line for each (adapters/github-packages.mjs). Anything it cannot prove keeps the finding.
 *
 * Output: a SKIPPED line per finding an adapter drops, a NEW, STALE or IGNORE line per difference, then
 *   FINDINGS tool=<t> consumed=C new=N stale=M baseline=K VERDICT=PASS|FAIL|NO_BASELINE [reason=<r>]
 * Exit 0 on PASS, 1 on FAIL or NO_BASELINE, 2 on a usage error.
 *
 * No baseline file: writes findings-baseline-<tool>.json beside where the baseline belongs, for the
 * workflow to upload as an artifact; it is committed under the baseline's name. Seeded in CI, never
 * on a laptop.
 *
 * What a PASS does not say: that the tool scanned every file it should have. consumed=0 against a
 * non-empty baseline FAILS. An empty findings file is zero findings for ast-grep only
 * (`--json=stream` prints nothing when clean); every other adapter refuses it, on the check and on
 * the seed path, because those tools print a JSON document even when clean. The calling step must
 * still tell a tool that crashed from one that found something: knip, tflint and zizmor exit
 * non-zero on findings, so the step checks for their error codes, not for zero.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import actionlint from './adapters/actionlint.mjs';
import astGrep from './adapters/ast-grep.mjs';
import knip from './adapters/knip.mjs';
import tflint from './adapters/tflint.mjs';
import trivy from './adapters/trivy.mjs';
import zizmor from './adapters/zizmor.mjs';
import { findIgnores } from './ignores.mjs';

const ADAPTERS = { knip, 'ast-grep': astGrep, actionlint, zizmor, tflint, trivy };
const USAGE =
  'usage: check.mjs <tool> <findings.json> [--baseline <path>] [--root <dir>] [--refuse-ignores <glob...>]\n' +
  `  <tool>: ${Object.keys(ADAPTERS).join(' | ')}`;
// What each tool's anchor cannot tell apart, printed with the NOTE so the limit is in the output.
const LIMITS = {
  actionlint:
    ' shellcheck and pyflakes findings are keyed by message only (the JSON names no step), so two with ' +
    'the same message in one file are counted, not told apart. Every other finding is keyed by its message ' +
    'and source line, so the same line in two jobs of one file (one too-old `uses:` in both) is counted too.',
  'ast-grep': ' A finding is keyed by its matched text, so the same text matched twice in one file is counted, not told apart.',
  tflint:
    ' Two findings with one rule, message and source text in one file (the same interpolation in two ' +
    'outputs) are counted, not told apart. A finding whose range covers no text (a file the module lacks) ' +
    'is keyed by its message and file only.',
  zizmor:
    ' Inside a list entry (a step, a dependabot update), a finding is keyed by its feature\'s text, so editing ' +
    'that text re-keys it. Counted, not told apart: a key-only location (the key name alone, like `uses`) in ' +
    'two entries of one list, and the same expression or feature text in two entries of one list. ' +
    'use-trusted-publishing is dropped, with a SKIPPED line, only when the step is `npm publish` of one ' +
    'package whose publishConfig.registry, every .npmrc registry in the repository and every setup-node ' +
    'registry-url in its job is https://npm.pkg.github.com. Not seen: a registry set outside the repository (the ' +
    'runner\'s environment, a global npmrc), and repository code the job runs (npm lifecycle scripts, scripts a ' +
    'step calls), which is trusted and could rewrite that configuration at run time.',
};
// Native suppressions --refuse-ignores does not refuse, printed with its NOTE so the limit is in the output.
// Each is a config setting or a documentation tag rather than an inline ignore marker (ignores.mjs).
const NOT_REFUSED = {
  actionlint: [
    '`ignore:` in .github/actionlint.yaml or another -config-file',
    'a shellcheck directive spelled with YAML escapes inside a double-quoted `run:`',
  ],
  'ast-grep': ['rule and sgconfig.yml settings such as `ignores:` or `severity: off`'],
  knip: [
    'the @public and @beta tags, which knip hides by default (@internal and @alpha still report)',
    'knip config `ignore*` keys and rules set to off',
  ],
  tflint: [
    '`enabled = false` on a rule, or `disabled_by_default`, in .tflint.hcl',
    'an inline marker in a dot directory the --refuse-ignores globs do not name',
  ],
  trivy: [
    'ignore comments inside a Terraform module trivy loads from outside the globs (a registry or git module it downloads, or one under .terraform/)',
    'an inline marker in a dot directory the --refuse-ignores globs do not name',
  ],
  zizmor: ['a config key spelled with YAML escapes (`"\\x64isable"`), which the required --no-config keeps zizmor from loading'],
};

const identity = (f) => JSON.stringify([f.rule, f.file, f.anchor]);
const show = (f) => `rule=${f.rule} file=${f.file} anchor=${f.anchor}`;
const byIdentity = (a, b) => (identity(a) < identity(b) ? -1 : identity(a) > identity(b) ? 1 : 0);

function requireEntries(list, where) {
  for (const f of list) {
    if (![f?.rule, f?.file, f?.anchor].every((v) => typeof v === 'string' && v !== '')) {
      const legacy = f && Object.hasOwn(f, 'key') ? ' (VERSION 5 called the anchor `key`; rename that field to `anchor`)' : '';
      throw new Error(`${where}: entry without a string rule, file and anchor${legacy}: ${JSON.stringify(f)}`);
    }
  }
  return list;
}

function loadBaseline(tool, baselinePath) {
  if (!existsSync(baselinePath)) return null;
  const parsed = JSON.parse(readFileSync(baselinePath, 'utf8'));
  if (parsed?.tool !== tool || !Array.isArray(parsed.findings)) {
    throw new Error(`${baselinePath} is not a ${tool} baseline (expected {"tool":"${tool}","findings":[...]})`);
  }
  return requireEntries(parsed.findings, baselinePath);
}

/** Entries of `a` beyond what `b` holds, counting duplicates. */
function minus(a, b) {
  const left = new Map();
  for (const f of b) left.set(identity(f), (left.get(identity(f)) ?? 0) + 1);
  return a.filter((f) => {
    const n = left.get(identity(f)) ?? 0;
    left.set(identity(f), n - 1);
    return n <= 0;
  });
}

function writeSeed(tool, baselinePath, findings) {
  const seedPath = join(dirname(baselinePath), `findings-baseline-${tool}.json`);
  const seed = [...findings].sort(byIdentity).map(({ rule, file, anchor }) => ({ rule, file, anchor }));
  mkdirSync(dirname(seedPath), { recursive: true });
  writeFileSync(seedPath, `${JSON.stringify({ tool, findings: seed }, null, 2)}\n`);
  console.log(
    `SEED no baseline at ${baselinePath}. Wrote ${seed.length} finding(s) to ${seedPath}: ` +
      `upload it as an artifact, then commit it as ${baselinePath}.`,
  );
}

/** Prints IGNORE and ERROR lines; returns the reason to fail with, or null. */
function refuseIgnores(globs, root, tool) {
  if (!globs) return null;
  const { scanned, hits, errors } = findIgnores(globs, root);
  for (const line of hits) console.log(line);
  for (const line of errors) console.log(`ERROR ${line}`);
  const notRefused = [...NOT_REFUSED[tool], "the step's command-line flags and environment"];
  console.log(
    `NOTE --refuse-ignores read ${scanned} file(s) from ${globs.length} glob(s) under ${root}. ` +
      `Not refused, so a finding they drop still passes: ${notRefused.join('; ')}.`,
  );
  if (hits.length) {
    console.log(
      '  Remove the ignore comment(s), .trivyignore file(s), trivy config and zizmor config key(s): findings go in the baseline instead.',
    );
    return 'ignore-comment';
  }
  return errors.length ? 'ignore-glob-empty' : null;
}

/** Returns the verdict; every path prints exactly one FINDINGS line. */
function run({ tool, findingsPath, baseline: baselinePath, root, refuse }) {
  let reason = null;
  const verdictLine = (c, verdict) => {
    const final = reason ? 'FAIL' : verdict;
    console.log(
      `FINDINGS tool=${tool} consumed=${c.consumed} new=${c.new} stale=${c.stale} baseline=${c.baseline} ` +
        `VERDICT=${final}${reason ? ` reason=${reason}` : ''}`,
    );
    return final;
  };
  let baseline;
  let findings;
  try {
    reason = refuseIgnores(refuse, root, tool);
    baseline = loadBaseline(tool, baselinePath);
    findings = requireEntries(ADAPTERS[tool](readFileSync(findingsPath, 'utf8'), { root }), `${tool} adapter`);
  } catch (error) {
    console.log(`ERROR ${error.message}`);
    return verdictLine({ consumed: 0, new: 0, stale: 0, baseline: baseline?.length ?? 0 }, 'FAIL');
  }
  const consumed = findings.length;
  console.log(
    `NOTE identity is ${tool} rule, file and anchor, never a line, so a finding that moves still matches. ` +
      `This checks the findings in the file it was given, not that the tool scanned every file.${LIMITS[tool] ?? ''}`,
  );
  if (baseline === null) {
    writeSeed(tool, baselinePath, findings);
    return verdictLine({ consumed, new: consumed, stale: 0, baseline: 0 }, 'NO_BASELINE');
  }
  const added = minus(findings, baseline).sort(byIdentity);
  const stale = minus(baseline, findings).sort(byIdentity);
  for (const f of added) console.log(`NEW ${show(f)}`);
  for (const f of stale) console.log(`STALE ${show(f)}`);
  if (added.length) console.log('  Fix the NEW finding(s). The baseline only shrinks; it never takes new entries.');
  if (stale.length) console.log(`  Delete the STALE entries from ${baselinePath} in this commit.`);
  const silent = consumed === 0 && baseline.length > 0;
  if (silent) {
    console.log(
      `ERROR ${tool} produced no findings while the baseline holds ${baseline.length}: ` +
        'an empty result is read as the tool not running, not as every finding fixed at once.',
    );
  }
  const failed = added.length > 0 || stale.length > 0 || silent;
  return verdictLine({ consumed, new: added.length, stale: stale.length, baseline: baseline.length }, failed ? 'FAIL' : 'PASS');
}

/** The parsed options, or null for a usage error: an unknown, repeated or empty option, or a stray argument. */
function parseArgs(argv) {
  const opts = { positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--baseline' || arg === '--root') {
      const name = arg.slice(2);
      const value = argv[i + 1];
      if (name in opts || value === undefined || value.startsWith('--')) return null;
      opts[name] = value;
      i += 1;
    } else if (arg === '--refuse-ignores') {
      if ('refuse' in opts) return null;
      opts.refuse = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.refuse.push(argv[(i += 1)]);
      if (!opts.refuse.length) return null;
    } else if (arg.startsWith('-')) {
      return null;
    } else {
      opts.positional.push(arg);
    }
  }
  const [tool, findingsPath] = opts.positional;
  if (opts.positional.length !== 2 || !Object.hasOwn(ADAPTERS, tool)) return null;
  return {
    tool,
    findingsPath,
    baseline: opts.baseline ?? join('tools', 'findings-baseline', `${tool}.json`),
    root: opts.root ?? process.cwd(),
    refuse: opts.refuse ?? null,
  };
}

const options = parseArgs(process.argv.slice(2));
if (options === null) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  // exitCode, never process.exit(): exiting early can cut off stdout written to a pipe.
  process.exitCode = run(options) === 'PASS' ? 0 : 1;
}
