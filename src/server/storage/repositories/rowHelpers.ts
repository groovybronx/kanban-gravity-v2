import type { ZodType } from "zod";
import { InvariantViolationError } from "../../../shared/errors.js";

export type SqlRow = Record<string, unknown>;

export function asRow(value: unknown, context: string): SqlRow {
  if (typeof value !== "object" || value === null) {
    throw new InvariantViolationError(
      `Expected SQLite row object in ${context}.`,
    );
  }
  return value as SqlRow;
}

export function requireString(
  row: SqlRow,
  column: string,
  context: string,
): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new InvariantViolationError(
      `Expected string in column "${column}" (${context}), got ${typeof value}.`,
    );
  }
  return value;
}

export function optionalString(
  row: SqlRow,
  column: string,
  context: string,
): string | null {
  const value = row[column];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new InvariantViolationError(
      `Expected string | null in column "${column}" (${context}), got ${typeof value}.`,
    );
  }
  return value;
}

export function requireNumber(
  row: SqlRow,
  column: string,
  context: string,
): number {
  const value = row[column];
  if (typeof value !== "number") {
    throw new InvariantViolationError(
      `Expected number in column "${column}" (${context}), got ${typeof value}.`,
    );
  }
  return value;
}

export function optionalNumber(
  row: SqlRow,
  column: string,
  context: string,
): number | null {
  const value = row[column];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number") {
    throw new InvariantViolationError(
      `Expected number | null in column "${column}" (${context}), got ${typeof value}.`,
    );
  }
  return value;
}

export function requireBooleanInt(
  row: SqlRow,
  column: string,
  context: string,
): boolean {
  const value = requireNumber(row, column, context);
  if (value !== 0 && value !== 1) {
    throw new InvariantViolationError(
      `Expected 0 or 1 in boolean column "${column}" (${context}), got ${value}.`,
    );
  }
  return value === 1;
}

export function parseJsonColumn<T>(
  raw: string,
  schema: ZodType<T>,
  context: string,
): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new InvariantViolationError(`Invalid JSON in ${context}: ${message}`);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new InvariantViolationError(
      `Schema mismatch in ${context}: ${result.error.message}`,
    );
  }
  return result.data;
}
