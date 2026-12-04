// Source: ast-grep crates/cli/src/print/json_print.rs (RuleMatchJSON, which flattens MatchJSON; serde
// camelCase: text, range, file, lines, charCount, language, metaVariables?, ruleId, severity, note,
// message, labels?, metadata?), read at ast-grep 0.51.3 on 2026-12-02. `ast-grep scan --json` prints one
// array (`pretty` and `compact` styles); `--json=stream` prints one object per line. Both are accepted.
// The one adapter that reads an empty file as zero findings: `--json=stream` prints nothing when clean.
//
// rule = ruleId; anchor = a hash of the matched `text` with whitespace collapsed, so moving or re-indenting
// the code keeps the anchor. range and lines are ignored. `ast-grep run --json` (a pattern, no rule) has no
// ruleId, and is refused rather than baselined.
import { hash, need, normPath, parseArrayOrLines } from './shared.mjs';

export default function astGrep(raw) {
  return parseArrayOrLines(raw, 'ast-grep').map((match) => ({
    rule: need(match.ruleId, 'ast-grep .ruleId'),
    file: normPath(need(match.file, 'ast-grep .file')),
    anchor: hash(need(match.text, 'ast-grep .text')),
  }));
}
