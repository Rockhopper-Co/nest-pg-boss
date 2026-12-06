// Source: tflint formatter/json.go (JSONOutput { issues: [JSONIssue], errors: [JSONError] }; JSONIssue
// { rule: { name, severity, link }, message, range: { filename, start, end }, callers, fixable, fixed };
// JSONRange { filename, start: { line, column }, end: { line, column } }, 1-based, end exclusive;
// JSONError { summary?, message, severity, range? }), read at v0.66.0 on 2026-12-02.
// Required invocation: `tflint --format json` (with `--recursive` for a tree of modules), and check.mjs
// given `--root <dir>`, the directory tflint ran in, so range.filename resolves (default: the current
// directory). tflint always prints a JSON object, so an empty file is refused as a tool that did not run.
//
// rule = rule.name; anchor = the message with whitespace collapsed, then "#", then a hash of the source text
// that range covers, read from range.filename. Some messages do not name their subject
// (aws_resource_missing_tags, terraform_deprecated_interpolation), and the source text does.
// A range that covers no text anchors on the message alone, so the identity is the rule, the message and
// range.filename: an empty range (start equals end, as hcl.InitialPos to hcl.InitialPos) or a zero end
// (0:0, the rule set none). tflint-ruleset-terraform (rules/, at b84ce9f2 on 2026-12-02) emits these for a
// file the module lacks: terraform_required_version.go:121-124 (0:0 to 0:0, on a terraform.tf that does not
// exist) and terraform_standard_module_structure.go:124-158 (1:1 to 0:0). Two such findings with one message
// in one file are counted, not told apart (check.mjs prints LIMITS.tflint).
// Any other range must be 1-based and inside a file that can be read, or it is thrown.
// Lines and columns locate the text and are not part of the anchor; callers are ignored. An `errors` entry
// that is not a warning means tflint did not finish: it is thrown, never baselined.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expectArray, hash, need, nonEmpty, normPath, parseJson, squash } from './shared.mjs';

const isPos = (pos) => Number.isInteger(pos?.line) && Number.isInteger(pos?.column);
const isZero = (pos) => isPos(pos) && pos.line === 0 && pos.column === 0;
/** An empty range or a zero end: there is no text to read, and the file may not exist. */
const coversNothing = ({ start, end } = {}) =>
  isZero(end) || (isPos(start) && isPos(end) && start.line === end.line && start.column === end.column);

const position = (pos, what) => {
  if (!isPos(pos) || pos.line < 1 || pos.column < 1) {
    throw new Error(`${what} is not a 1-based { line, column } (got ${JSON.stringify(pos)})`);
  }
  return pos;
};

/** The text a range covers: start inclusive, end exclusive, columns counted in characters. */
function rangeText(root, range) {
  const filename = need(range?.filename, 'tflint .range.filename');
  const start = position(range.start, `tflint ${filename} .range.start`);
  const end = position(range.end, `tflint ${filename} .range.end`);
  let source;
  try {
    source = readFileSync(resolve(root, filename), 'utf8');
  } catch (error) {
    throw new Error(`tflint ${filename}: cannot read the source the range points at (${error.message}); pass --root`, { cause: error });
  }
  const lines = source.split('\n').map((line) => line.replace(/\r$/, ''));
  if (end.line > lines.length || end.line < start.line) {
    throw new Error(`tflint ${filename}: range ${start.line}-${end.line} is outside the file's ${lines.length} line(s)`);
  }
  if (start.line === end.line) return lines[start.line - 1].slice(start.column - 1, end.column - 1);
  return [
    lines[start.line - 1].slice(start.column - 1),
    ...lines.slice(start.line, end.line - 1),
    lines[end.line - 1].slice(0, end.column - 1),
  ].join('\n');
}

export default function tflint(raw, { root = process.cwd() } = {}) {
  const output = parseJson(nonEmpty(raw, 'tflint'), 'tflint');
  const fatal = (output?.errors ?? []).filter((e) => e?.severity !== 'warning');
  if (fatal.length) {
    throw new Error(`tflint reported ${fatal.length} error(s), so its findings are incomplete: ${fatal
      .map((e) => squash(`${e.summary ?? ''} ${e.message ?? ''}`))
      .join(' | ')}`);
  }
  return expectArray(output?.issues, 'tflint .issues').map((issue) => {
    const message = squash(need(issue.message, 'tflint .message'));
    return {
      rule: need(issue.rule?.name, 'tflint .rule.name'),
      file: normPath(need(issue.range?.filename, 'tflint .range.filename')),
      anchor: coversNothing(issue.range) ? message : `${message}#${hash(rangeText(root, issue.range))}`,
    };
  });
}
