// Source, read at zizmor v1.33.1 on 2026-12-02:
// - crates/zizmor/src/output/json/v1.rs: a flat array of V1Finding { ident, desc, url, determinations,
//   locations, ignored, fixes }; crates/zizmor/src/main.rs sends `--format json` and `json-v1` there.
// - crates/zizmor/src/finding/location.rs: Location { symbolic, concrete }; SymbolicLocation { key,
//   annotation, route, feature_kind, kind: "Primary" | "Related" | "Hidden" }; feature_kind is "Normal",
//   "KeyOnly" or { "Subfeature": { after, fragment } }; Feature { location, feature, comments }.
// - crates/subfeature/src/lib.rs: fragment is { "Raw": text } or { "Regex": pattern }; `after` is a byte
//   offset inside the parent feature.
// - crates/zizmor/src/registry/input.rs: InputKey is { "Local": { verbatim_path } } or
//   { "Remote": { slug, path } }.
// - crates/yamlpath/src/lib.rs: Route { route: [ { "Key": name } | { "Index": n } ] }.
// Required invocation: `zizmor --no-ignores --no-config --format json`. Without --no-ignores, findings silenced
// by a `# zizmor: ignore` comment or a zizmor.yml `ignore:` rule never reach the JSON
// (crates/zizmor/src/registry.rs:167-175). --no-ignores leaves the rest of a zizmor.yml in force: `disable`
// skips an audit, and `allow` lists, `allow-groups`, unpinned-uses `policies` and dependabot-cooldown `days`
// drop findings (crates/zizmor/src/config/mod.rs:174-189, :219-352, :485-492). --no-config stops all config
// loading (config/mod.rs:576-579; crates/zizmor/src/cli.rs:259-261), and check.mjs --refuse-ignores fails
// on those keys too (ignores.mjs). Plan 131 D1 keeps native ignores and their config out of the gate.
// zizmor always prints an array, so an empty file is refused as a tool that did not run.
//
// rule = ident; file = the primary location's input path; anchor = the route with indices written [*]
// (jobs.build.steps[*].run), "#", the primary location's annotation, then:
// - "#" and a hash of the Subfeature fragment, when the location has one (template-injection names the
//   expression inside a `run:` script; concrete.feature there is the WHOLE script, so hashing it would
//   re-key the finding on any edit to another line);
// - "#" and a hash of concrete.feature, for a Normal feature inside a list entry: the route passes any
//   index (jobs.x.steps[*], jobs.x.steps[*].run, runs.steps[*].with.y, and a dependabot.yml's
//   updates[*].package-ecosystem, where dependabot-cooldown reports every uncooled entry, with concrete.feature
//   `package-ecosystem: npm`). Findings on different entries of one list stay apart, and editing that
//   feature re-keys the finding;
// - nothing else otherwise: with no index on the route, a route like jobs.verify plus its annotation names
//   the finding, and the feature there is the whole job body.
// `after`, rows, columns and offsets are ignored. What the anchor cannot tell apart, so it counts rather than
// identifies (check.mjs prints this as LIMITS.zizmor):
// - a KeyOnly location inside a list entry: concrete.feature is the key name alone (`uses`, `run`;
//   crates/zizmor/src/finding/location.rs:178-184), the same in every step of the job;
// - the same expression (Subfeature), or the same feature text, in two entries of one list.
//
// One finding is dropped, and printed as a SKIPPED line, never silently (findings-baseline VERSION 8,
// ENG-10390): use-trusted-publishing on an `npm publish` that adapters/github-packages.mjs proves goes to GitHub
// Packages, which offers no trusted publishing, so no change to the workflow can clear it. Anything that
// module cannot prove keeps the finding.
import { expectArray, hash, need, nonEmpty, normPath, parseJson } from './shared.mjs';
import { GITHUB_PACKAGES, githubPackagesPublish } from './github-packages.mjs';

function routeOf(components) {
  let route = '';
  for (const part of expectArray(components, 'zizmor .symbolic.route.route')) {
    if (typeof part?.Key === 'string') route += (route ? '.' : '') + part.Key;
    else if (typeof part?.Index === 'number') route += '[*]';
    else throw new Error(`zizmor route component is neither Key nor Index: ${JSON.stringify(part)}`);
  }
  return route;
}

/** The route passes an index anywhere along it: a step, a dependabot update, any list entry. */
const insideEntry = (components) => components.some((part) => typeof part?.Index === 'number');

function fragmentText(featureKind, rule) {
  if (featureKind === 'Normal' || featureKind === 'KeyOnly') return null;
  const fragment = featureKind?.Subfeature?.fragment;
  const text = fragment?.Raw ?? fragment?.Regex;
  if (typeof text !== 'string') {
    throw new Error(`zizmor ${rule} .feature_kind is not Normal, KeyOnly or a Subfeature fragment: ${JSON.stringify(featureKind)}`);
  }
  return text;
}

export default function zizmor(raw, { root = process.cwd() } = {}) {
  const findings = expectArray(parseJson(nonEmpty(raw, 'zizmor'), 'zizmor'), 'zizmor output').map((finding) => {
    const rule = need(finding.ident, 'zizmor .ident');
    const locations = expectArray(finding.locations, `zizmor ${rule} .locations`);
    const primary = locations.find((l) => l?.symbolic?.kind === 'Primary') ?? locations[0];
    if (!primary) throw new Error(`zizmor ${rule} finding has no location`);
    const { symbolic } = primary;
    const input = symbolic?.key ?? {};
    const file = input.Local?.verbatim_path ?? input.Remote?.path;
    const components = expectArray(symbolic?.route?.route, 'zizmor .symbolic.route.route');
    const annotation = typeof symbolic.annotation === 'string' ? symbolic.annotation : '';
    const fragment = fragmentText(symbolic.feature_kind, rule);
    let key = `${routeOf(components)}#${annotation}`;
    if (fragment !== null) key += `#${hash(fragment)}`;
    else if (symbolic.feature_kind === 'Normal' && insideEntry(components)) {
      key += `#${hash(need(primary.concrete?.feature, `zizmor ${rule} .concrete.feature`))}`;
    }
    const id = { rule, file: normPath(need(file, `zizmor ${rule} .symbolic.key`)), anchor: key };
    const proof = rule === 'use-trusted-publishing' ? githubPackagesPublish(root, id.file, primary) : null;
    return { id, proof };
  });
  for (const { id, proof } of findings.filter((f) => f.proof)) {
    console.log(
      `SKIPPED rule=${id.rule} file=${id.file} anchor=${id.anchor}: job ${proof.job} publishes ${proof.dir} to ` +
        `${GITHUB_PACKAGES}, which offers no trusted publishing (adapters/github-packages.mjs; repository code the job runs is trusted, not read).`,
    );
  }
  return findings.filter((f) => !f.proof).map((f) => f.id);
}
