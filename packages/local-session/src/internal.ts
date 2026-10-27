// Shared internal helpers for @course-analyzer/local-session.
// Not re-exported from index.ts; used across the package's modules only.
import { statSync } from 'node:fs';

/** Coerce an unknown JSON value to a plain object record, or null when it is not one. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/** Return a string field of a record, or undefined when absent / not a string. */
export function stringField(record: Record<string, unknown> | null, key: string): string | undefined {
  if (record === null) return undefined;
  const v = record[key];
  return typeof v === 'string' ? v : undefined;
}

/** Extract a human-readable message from an unknown thrown value. */
export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Truncate a string so it is safe to put in short diagnostic details. */
export function truncate(value: string, max = 140): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** True when the path exists and is a directory. */
export function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** True when the path exists and is a regular file. */
export function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}
