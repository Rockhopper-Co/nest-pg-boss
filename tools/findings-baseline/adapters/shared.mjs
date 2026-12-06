// Helpers shared by the findings-baseline adapters. Versioned with check.mjs (VERSION there).
import { createHash } from 'node:crypto';
import { isAbsolute, relative } from 'node:path';

/** Collapses every whitespace run, so re-indenting a block does not change an anchor. */
export const squash = (text) => String(text).replace(/\s+/g, ' ').trim();

/** A short, stable hash of text, for anchors built from matched source rather than a name. */
export const hash = (text) =>
  createHash('sha256').update(squash(text)).digest('hex').slice(0, 12);

/** Repository-relative, forward slashes, no leading `./`. */
export function normPath(value) {
  let path = String(value).replace(/\\/g, '/');
  if (isAbsolute(path)) path = relative(process.cwd(), path).replace(/\\/g, '/');
  return path.replace(/^(\.\/)+/, '');
}

/** A required string field. Missing means the tool's output shape changed: fail, never guess. */
export function need(value, what) {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${what} is missing or not a string (got ${JSON.stringify(value)})`);
  }
  return value;
}

export function expectArray(value, what) {
  if (!Array.isArray(value)) {
    throw new Error(`${what} is not an array: the tool's output shape changed, or the wrong file was passed`);
  }
  return value;
}

/**
 * Every tool except ast-grep prints a JSON document even when it finds nothing, so an empty findings
 * file means the tool did not run. Refused here, never read as zero findings, and never seeded.
 */
export function nonEmpty(raw, tool) {
  if (String(raw).trim() === '') {
    throw new Error(`${tool}: findings file is empty; ${tool} prints a JSON document even when clean, so it did not run`);
  }
  return raw;
}

export function parseJson(text, tool) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${tool}: findings file is not JSON (${error.message})`, { cause: error });
  }
}

/** One JSON array, or JSON Lines (one object per line). */
export function parseArrayOrLines(raw, tool) {
  const text = raw.trim();
  if (text.startsWith('[')) return expectArray(parseJson(text, tool), `${tool} output`);
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => parseJson(line, tool));
}
