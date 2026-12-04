// Source: actionlint error.go `ErrorTemplateFields` json tags (message, filepath, line, column, kind,
// snippet, end_column) and docs/usage.md "Example: Serialized into JSON" and "Serialized in JSON Lines",
// read at v1.7.12 on 2026-12-02.
// Required invocation: `actionlint -format '{{json .}}'` (one array). It prints `[]` when clean
// (error.go:301-306), so an empty file is refused as a tool that did not run. JSON Lines are accepted
// too, but they print nothing when clean, which is refused the same way.
//
// rule = kind; anchor = a hash of the message plus the snippet's first line (the offending source line; the
// second line is the ^~~~ indicator). Positions that messages embed are masked:
// - ast.go `Pos.String()` writes "line:%d,col:%d" and reusable_workflow.go writes "line:%d, col:%d";
// - rule_shellcheck.go:231 writes "SC%d:%s:<line>:<col>: " with the line INSIDE the `run:` script;
// - rule_pyflakes.go:143-168 writes "<line>:<col>: msg" once it strips `<stdin>:`, and four pyflakes
//   messages name another line of the script: "from line %r" (pyflakes messages.py:29,37,365) and
//   "on line %r" (:96), read at pyflakes 5324946c.
// The JSON carries no job or step id, and a shellcheck or pyflakes snippet's first line is `run: |`, so
// those findings are told apart by message only: two with the same message in one file are counted, not
// identified. line and column are ignored.
import { hash, need, nonEmpty, normPath, parseArrayOrLines } from './shared.mjs';

const POSITION = /line:\s*\d+,\s*col:\s*\d+/g;
const SHELLCHECK = /(SC\d+:\w+:)-?\d+:-?\d+:/g;
const PYFLAKES = /(pyflakes reported issue in this script: )\d+(?::\d+)?:([^\n]*)/g;
const PYFLAKES_LINE = / (from|on) line \d+/g;

const mask = (message) =>
  message
    .replace(POSITION, 'line:?,col:?')
    .replace(SHELLCHECK, '$1?:?:')
    .replace(PYFLAKES, (_, prefix, rest) => `${prefix}?:?:${rest.replace(PYFLAKES_LINE, ' $1 line ?')}`);

export default function actionlint(raw) {
  return parseArrayOrLines(nonEmpty(raw, 'actionlint'), 'actionlint').map((error) => {
    const message = mask(need(error.message, 'actionlint .message'));
    const sourceLine = String(error.snippet ?? '').split('\n')[0];
    return {
      rule: need(error.kind, 'actionlint .kind'),
      file: normPath(need(error.filepath, 'actionlint .filepath')),
      anchor: hash(`${message}\n${sourceLine}`),
    };
  });
}
