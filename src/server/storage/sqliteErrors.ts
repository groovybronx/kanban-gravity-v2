export type ContentionErrorKind =
  | "SQLITE_BUSY"
  | "SQLITE_LOCKED"
  | "NON_BUSY_SQLITE_ERROR"
  | "NON_SQLITE_ERROR";

export interface ClassifiedContentionError {
  readonly kind: ContentionErrorKind;
  readonly retryable: boolean;
  readonly errcode: number | null;
  readonly primaryCode: number | null;
  readonly code: string | null;
  readonly message: string;
}

interface SqliteErrorShape {
  readonly errcode?: number;
  readonly code?: string;
  readonly errstr?: string;
  readonly message?: string;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readSqliteErrorShape(err: unknown): SqliteErrorShape {
  if (!isObjectRecord(err)) {
    return { message: String(err) };
  }
  return {
    errcode: typeof err["errcode"] === "number" ? err["errcode"] : undefined,
    code: typeof err["code"] === "string" ? err["code"] : undefined,
    errstr: typeof err["errstr"] === "string" ? err["errstr"] : undefined,
    message:
      typeof err["message"] === "string"
        ? err["message"]
        : err instanceof Error
          ? err.message
          : (JSON.stringify(err) ?? "Unknown SQLite error"),
  };
}

/**
 * Classifies SQLite contention errors according to the TU-2 verified contract:
 * - Primary SQLite code 5 (SQLITE_BUSY) is retryable.
 * - Primary SQLite code 6 (SQLITE_LOCKED) is distinct and non-retryable.
 * - Any other SQLite or non-SQLite error is non-retryable and propagates immediately.
 */
export function classifyContentionError(
  err: unknown,
): ClassifiedContentionError {
  const shape = readSqliteErrorShape(err);
  const message = shape.message ?? "Unknown error";

  if (typeof shape.errcode === "number") {
    const primaryCode = shape.errcode & 0xff;
    if (primaryCode === 5) {
      return {
        kind: "SQLITE_BUSY",
        retryable: true,
        errcode: shape.errcode,
        primaryCode,
        code: shape.code ?? null,
        message,
      };
    }
    if (primaryCode === 6) {
      return {
        kind: "SQLITE_LOCKED",
        retryable: false,
        errcode: shape.errcode,
        primaryCode,
        code: shape.code ?? null,
        message,
      };
    }
    return {
      kind: "NON_BUSY_SQLITE_ERROR",
      retryable: false,
      errcode: shape.errcode,
      primaryCode,
      code: shape.code ?? null,
      message,
    };
  }

  if (shape.code === "SQLITE_BUSY") {
    return {
      kind: "SQLITE_BUSY",
      retryable: true,
      errcode: null,
      primaryCode: 5,
      code: shape.code,
      message,
    };
  }

  if (shape.code === "SQLITE_LOCKED") {
    return {
      kind: "SQLITE_LOCKED",
      retryable: false,
      errcode: null,
      primaryCode: 6,
      code: shape.code,
      message,
    };
  }

  const combined = `${shape.errstr ?? ""} ${message}`;
  // Check LOCKED strictly before BUSY to avoid misclassifying table locks as retryable.
  if (/SQLITE_LOCKED|database table is locked/i.test(combined)) {
    return {
      kind: "SQLITE_LOCKED",
      retryable: false,
      errcode: null,
      primaryCode: 6,
      code: shape.code ?? null,
      message,
    };
  }
  if (/SQLITE_BUSY|database is busy/i.test(combined)) {
    return {
      kind: "SQLITE_BUSY",
      retryable: true,
      errcode: null,
      primaryCode: 5,
      code: shape.code ?? null,
      message,
    };
  }

  return {
    kind: "NON_SQLITE_ERROR",
    retryable: false,
    errcode: null,
    primaryCode: null,
    code: shape.code ?? null,
    message,
  };
}

export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}
