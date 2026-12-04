// Source, read at trivy v0.77.0 on 2026-12-02:
// - pkg/types/report.go: Report { SchemaVersion, ..., Results (omitempty) }; Result { Target, Class, Type,
//   Packages, Vulnerabilities, MisconfSummary, Misconfigurations, Secrets, Licenses, ...,
//   ModifiedFindings `json:"ExperimentalModifiedFindings"` }.
// - pkg/types/misconfiguration.go: DetectedMisconfiguration { Type, ID, AVDID (deprecated), Title,
//   Message, Severity, Status: "PASS" | "FAIL" | "EXCEPTION", CauseMetadata, ... }.
// - pkg/types/finding.go: ModifiedFinding { Type: "misconfiguration" | ..., Status, Statement, Source,
//   Finding }.
// - pkg/fanal/types/misconf.go: CauseMetadata { Resource, Provider, Service, StartLine, EndLine, ... }.
// Required invocation: `trivy fs --scanners misconfig --show-suppressed --config '' --format json <dir>`,
// run from <dir>, with check.mjs given `--root <dir>`. Measured on trivy 0.77.0 on 2026-12-02:
// - `trivy config` has no --show-suppressed (`FATAL ... unknown flag: --show-suppressed`), so it cannot
//   print the .trivyignore matches below; `trivy fs --scanners misconfig` can, and reads the same checks;
// - trivy loads trivy.yaml from the directory it runs in (global `--config`, default "trivy.yaml"), and a
//   `severity: [HIGH, CRITICAL]` there dropped a LOW AWS-0089 from the JSON without a word. `--config ''`
//   disables loading it (AWS-0089 came back), and check.mjs --refuse-ignores also fails on trivy.yaml or
//   trivy.yml at --root, for a step that drops the flag.
// Trivy always prints a report object, so an empty file is refused as a tool that did not run. That object
// carries SchemaVersion 2 (pkg/report/writer.go:25-27, set by pkg/scan/service.go:88), and anything else,
// such as another tool's `{ "issues": [] }`, is thrown rather than read as a clean report.
//
// rule = ID (AVDID on older output); file = Target; anchor = "<CauseMetadata.Resource> | <Message>".
// StartLine and EndLine are ignored. PASS rows (--include-non-failures) are skipped. EXCEPTION rows (a
// policy exception) appear only with --include-non-failures (pkg/result/filter.go:147) and count when
// present. Native ignores never produce an EXCEPTION row (plan 131 D1 keeps them out of the gate):
// - a .trivyignore match moves to ExperimentalModifiedFindings (filter.go:138-141), which JSON carries
//   only with --show-suppressed (pkg/report/json.go:30-35). Those misconfigurations count here like any
//   other;
// - an inline ignore comment (`trivy:` or `tfsec:` with an `ignore:<id>` section, its sections in any
//   order) sets StatusIgnored (pkg/iac/scan/result.go:282), and pkg/misconf/scanner.go:533-538 keeps only
//   passed and failed, so the finding leaves the JSON entirely and no adapter can see it: the gate step
//   passes check.mjs --refuse-ignores, which fails on the comment, on any .trivyignore file and on a
//   trivy config file.
// This adapter reads misconfigurations only: a result holding vulnerabilities, secrets or licenses,
// suppressed or not, is thrown rather than silently dropped.
import { expectArray, need, nonEmpty, normPath, parseJson, squash } from './shared.mjs';

const UNREAD = ['Vulnerabilities', 'Secrets', 'Licenses'];

function suppressedMisconfigurations(result) {
  return expectArray(result.ExperimentalModifiedFindings ?? [], `trivy ${result.Target} .ExperimentalModifiedFindings`).map(
    (modified) => {
      if (modified?.Type !== 'misconfiguration' || modified.Finding === null || typeof modified.Finding !== 'object') {
        throw new Error(
          `trivy result ${result.Target} holds a suppressed ${modified?.Type} finding; this adapter reads misconfigurations only`,
        );
      }
      return modified.Finding;
    },
  );
}

export default function trivy(raw) {
  const report = parseJson(nonEmpty(raw, 'trivy'), 'trivy');
  if (report === null || typeof report !== 'object' || Array.isArray(report) || report.SchemaVersion !== 2) {
    throw new Error(
      `trivy output is not a SchemaVersion 2 report (expected { SchemaVersion: 2, Results }, got SchemaVersion ${JSON.stringify(report?.SchemaVersion)})`,
    );
  }
  const out = [];
  for (const result of expectArray(report.Results ?? [], 'trivy .Results')) {
    const unread = UNREAD.filter((field) => result[field]?.length);
    if (unread.length) {
      throw new Error(`trivy result ${result.Target} holds ${unread.join(', ')}; this adapter reads Misconfigurations only`);
    }
    const misconfigurations = [...(result.Misconfigurations ?? []), ...suppressedMisconfigurations(result)];
    for (const m of misconfigurations) {
      if (m.Status === 'PASS') continue;
      const resource = m.CauseMetadata?.Resource || '-';
      out.push({
        rule: need(m.ID || m.AVDID, 'trivy misconfiguration .ID'),
        file: normPath(need(result.Target, 'trivy .Target')),
        anchor: squash(`${resource} | ${need(m.Message || m.Title, 'trivy misconfiguration .Message')}`),
      });
    }
  }
  return out;
}
