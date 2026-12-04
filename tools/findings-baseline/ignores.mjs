// check.mjs --refuse-ignores (findings-baseline VERSION in check.mjs). Plan 131 D1 keeps native ignore
// mechanisms out of the gates, because none of them fails when its entry goes stale. This reads the files the
// globs name (resolved against --root) and fails on these inline markers:
// - a trivy or tfsec ignore comment. trivy v0.77.0 pkg/iac/ignore/parse.go:38-86 splits a line on spaces
//   only, strips a part's leading `#`, `/` and `*`, and honours a part that starts with `trivy:` or `tfsec:`
//   and holds an `ignore:<id>` section among key:value sections in any order (:88-126), so
//   `#trivy:exp:2099-12-31:ignore:X` and `# tfsec:ws:prod:ignore:X` count as well as `#trivy:ignore:X`. A tab
//   or a no-break space inside a section does not split it (measured on 0.77.0: `#trivy:x:a<TAB>b:ignore:X`
//   drops X), so a section is anything but a space or a colon. An inline ignore removes the finding from
//   trivy's JSON entirely, so no adapter can see it;
// - `# zizmor: ignore[...]` (zizmor v1.33.1 crates/zizmor/src/finding/location.rs:301);
// - `# tflint-ignore: <rule>` and `# tflint-ignore-file: <rule>` (tflint annotations);
// - `# shellcheck disable=<code>` (also after another directive, as `# shellcheck source=x disable=<code>`),
//   in .yml and .yaml files only: actionlint runs shellcheck on a workflow's `run:` scripts, and a .sh
//   file never reaches it (actionlint passes shellcheck --norc, so a .shellcheckrc drops nothing: measured
//   on actionlint 1.7.12);
// - `ast-grep-ignore`, with or without rule ids.
// Whatever the globs, it also fails on any .trivyignore* file under --root, dot directories included; on
// trivy.yaml or trivy.yml at --root (trivy loads trivy.yaml from the directory it runs in unless given
// `--config ''`, and a config can set severity or skip-dirs; trivy.yml is refused because a step can name
// it with --config); and on a zizmor config file at --root (zizmor.yml, zizmor.yaml, .github/zizmor.yml,
// .github/zizmor.yaml: crates/zizmor/src/config/mod.rs:35-40) holding a key that drops findings: `disable`
// and `ignore` on any rule (:174-189), `allow` (forbidden-uses, secrets-outside-env,
// known-vulnerable-actions: :283-296, :485-492), `allow-groups` (self-hosted-runner, :267-278), `policies`
// (unpinned-uses, :329-352) and `days` (dependabot-cooldown, :219-229). The gate runs trivy with
// `--config ''` and zizmor with --no-config (adapters/), so a step that drops that flag still cannot drop
// a finding silently.
// Not refused, and named in check.mjs's NOTE instead (NOT_REFUSED there): config-level forms such as
// tflint's `enabled = false` and actionlint's `ignore:`, knip's @public and @beta tags, and the step's own
// command-line flags.
// It reads text, not syntax: a marker inside a string or a prose comment counts too, and so does a
// forbidden-uses `allow` list, which adds findings rather than dropping them. A glob that matches no file
// fails, so a mistyped path cannot turn the refusal into a scan of nothing. node_modules and .git are never
// read. Node's `**` does not enter dot directories (measured on Node 26.8.1), so a glob names those
// explicitly; the .trivyignore* search walks them itself.
import { existsSync, globSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ANY_FILE = () => true;
const YAML_FILE = (file) => /\.ya?ml$/.test(file);
const MARKERS = [
  [/(?:trivy|tfsec):(?:[^ :]*:)*ignore/, ANY_FILE],
  [/zizmor: ignore/, ANY_FILE],
  [/tflint-ignore(?:-file)?/, ANY_FILE],
  [/shellcheck\s.*disable=/, YAML_FILE],
  [/ast-grep-ignore/, ANY_FILE],
];
const TRIVY_CONFIGS = ['trivy.yaml', 'trivy.yml'];
const ZIZMOR_CONFIGS = ['zizmor.yml', 'zizmor.yaml', '.github/zizmor.yml', '.github/zizmor.yaml'];
const ZIZMOR_DROPS = /(?:^|[\s{,])["']?(disable|ignore|allow|allow-groups|policies|days)["']?\s*:/;

const SKIP = /(^|\/)(node_modules|\.git)$/;
const skip = (entry) => SKIP.test(String(entry?.name ?? entry));
const files = (glob, root) =>
  globSync(glob, { cwd: root, exclude: skip }).filter((file) => statSync(resolve(root, file)).isFile());
const lines = (root, file) => readFileSync(resolve(root, file), 'utf8').split('\n');

/**
 * Every .trivyignore* entry under root that is not a directory (a symlink counts), dot directories
 * included, node_modules and .git skipped. Symlinked directories are not followed, so a loop cannot hang it.
 */
function trivyignores(root, dir = '') {
  const found = [];
  for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true })) {
    const path = dir ? join(dir, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (!skip(entry)) found.push(...trivyignores(root, path));
    } else if (entry.name.startsWith('.trivyignore')) {
      found.push(path.replace(/\\/g, '/'));
    }
  }
  return found;
}

/** { scanned, hits, errors }: hits and errors are printable lines; any of either fails the gate. */
export function findIgnores(globs, root) {
  const errors = [];
  const scanned = new Set();
  for (const glob of globs) {
    const matched = files(glob, root);
    if (!matched.length) errors.push(`--refuse-ignores ${glob} matched no file under ${root}`);
    for (const file of matched) scanned.add(file);
  }
  const hits = [];
  for (const file of [...scanned].sort()) {
    const markers = MARKERS.filter(([, applies]) => applies(file));
    lines(root, file).forEach((line, i) => {
      for (const [marker] of markers) {
        const found = line.match(marker);
        if (found) hits.push(`IGNORE ${file}:${i + 1} ${found[0]}`);
      }
    });
  }
  for (const file of trivyignores(root).sort()) hits.push(`IGNORE ${file} is a .trivyignore file`);
  for (const file of TRIVY_CONFIGS.filter((f) => existsSync(resolve(root, f)))) {
    hits.push(`IGNORE ${file} is a trivy config file`);
  }
  for (const file of ZIZMOR_CONFIGS.filter((f) => existsSync(resolve(root, f)))) {
    lines(root, file).forEach((line, i) => {
      const found = line.match(ZIZMOR_DROPS);
      if (found) hits.push(`IGNORE ${file}:${i + 1} zizmor config ${found[1]}`);
    });
  }
  return { scanned: scanned.size, hits, errors };
}
