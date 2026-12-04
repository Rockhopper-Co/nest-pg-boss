// Source: knip packages/knip/src/reporters/json.ts (JSONReport, JSONReportEntry, JSONReportItem) and
// packages/knip/src/reporters/util/util.ts `convert`, read at knip@6.50.0 on 2026-12-02; the expected
// output is spelled out in packages/knip/test/cli/cli-reporter-json.test.ts.
// Required invocation: `knip --reporter json`. It always prints `{"issues":[...]}`, so an empty file is
// refused as a tool that did not run.
//
// Shape: { issues: [ { file, owners?, <issueType>: [ { name, namespace?, kind?, specifier?, line?, col?, pos? } ] } ] }
// where <issueType> is files, dependencies, devDependencies, exports, types, enumMembers, unlisted, ...
// and `duplicates` / `cycles` hold arrays of those items instead of single items. Any key other than
// `file` or `owners` that does not hold an array is a shape change: it is thrown, never skipped.
//
// rule = the issue type; anchor = `namespace.name` (or `name`), the items of a duplicate or cycle joined
// with " ~ ". line, col and pos are ignored.
import { expectArray, need, nonEmpty, normPath, parseJson } from './shared.mjs';

const NOT_ISSUE_TYPES = new Set(['file', 'owners']);

const itemKey = (item) =>
  item.namespace ? `${item.namespace}.${need(item.name, 'knip item .name')}` : need(item.name, 'knip item .name');

export default function knip(raw) {
  const report = parseJson(nonEmpty(raw, 'knip'), 'knip');
  const out = [];
  for (const entry of expectArray(report?.issues, 'knip .issues')) {
    const file = normPath(need(entry.file, 'knip entry .file'));
    for (const [rule, items] of Object.entries(entry)) {
      if (NOT_ISSUE_TYPES.has(rule)) continue;
      for (const item of expectArray(items, `knip ${file} .${rule}`)) {
        const key = Array.isArray(item) ? item.map(itemKey).join(' ~ ') : itemKey(item);
        out.push({ rule, file, anchor: key });
      }
    }
  }
  return out;
}
