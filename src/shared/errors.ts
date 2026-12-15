export type KanbanErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVARIANT_VIOLATION"
  | "ARCHIVED_PROJECT"
  | "COLUMN_NOT_EMPTY"
  | "ROLE_CHANGE_CONFIRMATION_REQUIRED"
  | "DONE_GATE_VIOLATION"
  | "CYCLE_DETECTED"
  | "ORPHAN_ENTITY_LINK"
  | "UNSUPPORTED_ENTITY_TYPE"
  | "SQLITE_CONTENTION_EXHAUSTED"
  | "SQLITE_LOCKED"
  | "AMBIGUOUS_COMMIT"
  | "MIGRATION_CHECKSUM_MISMATCH"
  | "MIGRATION_FAILED"
  | "INVALID_MEMORY_SCHEMA"
  | "DUPLICATE_OR_CONFLICT_DETECTED"
  | "APPROVAL_REQUIRED"
  | "FORBIDDEN_APPROVAL_REQUIRED"
  | "VERSION_CONFLICT"
  | "REVISION_NOT_FOUND"
  | "CONFLICT_NOT_FOUND"
  | "INVALID_STATE";

export type ErrorDetails = Record<
  string,
  string | number | boolean | null | ReadonlyArray<string>
>;

export class KanbanError extends Error {
  public readonly code: KanbanErrorCode;
  public readonly details: ErrorDetails | undefined;

  public constructor(
    code: KanbanErrorCode,
    message: string,
    details?: ErrorDetails,
    cause?: Error,
  ) {
    super(message, cause ? { cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails, cause?: Error) {
    super("VALIDATION_ERROR", message, details, cause);
  }
}

export class NotFoundError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("NOT_FOUND", message, details);
  }
}

export class ConflictError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("CONFLICT", message, details);
  }
}

export class InvariantViolationError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("INVARIANT_VIOLATION", message, details);
  }
}

export class ArchivedProjectError extends KanbanError {
  public constructor(projectId: string) {
    super(
      "ARCHIVED_PROJECT",
      `Project "${projectId}" is archived and read-only.`,
      { projectId },
    );
  }
}

export class ColumnNotEmptyError extends KanbanError {
  public constructor(columnId: string, activeTaskCount: number) {
    super(
      "COLUMN_NOT_EMPTY",
      `Workflow column "${columnId}" still contains ${activeTaskCount} active task(s). Provide reassignToColumnId to delete it.`,
      { columnId, activeTaskCount },
    );
  }
}

export class RoleChangeConfirmationRequiredError extends KanbanError {
  public constructor(columnId: string, fromRole: string, toRole: string) {
    super(
      "ROLE_CHANGE_CONFIRMATION_REQUIRED",
      `Changing column "${columnId}" role from "${fromRole}" to "${toRole}" changes the business stage of all tasks in this column and requires explicit confirmation (confirmRoleChange: true).`,
      { columnId, fromRole, toRole },
    );
  }
}

export class DoneGateViolationError extends KanbanError {
  public constructor(taskId: string, targetColumnId: string) {
    super(
      "DONE_GATE_VIOLATION",
      `Task "${taskId}" cannot be moved into terminal "done" column "${targetColumnId}" without explicit human action or confirmation.`,
      { taskId, targetColumnId },
    );
  }
}

export class CycleDetectedError extends KanbanError {
  public constructor(sourceKey: string, targetKey: string, relation: string) {
    super(
      "CYCLE_DETECTED",
      `Adding "${relation}" link from "${sourceKey}" to "${targetKey}" would introduce a cycle.`,
      { sourceKey, targetKey, relation },
    );
  }
}

export class OrphanEntityLinkError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("ORPHAN_ENTITY_LINK", message, details);
  }
}

export class UnsupportedEntityTypeError extends KanbanError {
  public constructor(entityType: string, details?: ErrorDetails) {
    super(
      "UNSUPPORTED_ENTITY_TYPE",
      `Entity type "${entityType}" is not supported in Milestone 1 (requires Milestone 2 memory schema).`,
      { entityType, ...details },
    );
  }
}

export class SqliteContentionError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails, cause?: Error) {
    super("SQLITE_CONTENTION_EXHAUSTED", message, details, cause);
  }
}

export class SqliteLockedError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails, cause?: Error) {
    super("SQLITE_LOCKED", message, details, cause);
  }
}

export class AmbiguousCommitError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails, cause?: Error) {
    super("AMBIGUOUS_COMMIT", message, details, cause);
  }
}

export class MigrationChecksumError extends KanbanError {
  public constructor(
    version: number,
    name: string,
    expected: string,
    actual: string,
  ) {
    super(
      "MIGRATION_CHECKSUM_MISMATCH",
      `Applied migration ${version} (${name}) checksum mismatch: expected ${expected}, got ${actual}.`,
      { version, name, expected, actual },
    );
  }
}

export class InvalidMemorySchemaError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails, cause?: Error) {
    super("INVALID_MEMORY_SCHEMA", message, details, cause);
  }
}

export class DuplicateOrConflictError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("DUPLICATE_OR_CONFLICT_DETECTED", message, details);
  }
}

export class ApprovalRequiredError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("APPROVAL_REQUIRED", message, details);
  }
}

export class ForbiddenApprovalError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("FORBIDDEN_APPROVAL_REQUIRED", message, details);
  }
}

export class VersionConflictError extends KanbanError {
  public constructor(
    entryId: string,
    expectedRevision: number,
    actualRevision: number,
  ) {
    super(
      "VERSION_CONFLICT",
      `Memory entry "${entryId}" is at revision ${actualRevision}, expected ${expectedRevision}.`,
      { entryId, expectedRevision, actualRevision },
    );
  }
}

export class RevisionNotFoundError extends KanbanError {
  public constructor(entryId: string, revisionNumber: number) {
    super(
      "REVISION_NOT_FOUND",
      `Revision ${revisionNumber} not found for memory entry "${entryId}".`,
      { entryId, revisionNumber },
    );
  }
}

export class ConflictNotFoundError extends KanbanError {
  public constructor(conflictId: string) {
    super(
      "CONFLICT_NOT_FOUND",
      `Memory conflict "${conflictId}" was not found.`,
      { conflictId },
    );
  }
}

export class InvalidMemoryStateError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("INVALID_STATE", message, details);
  }
}

export class InvalidStateError extends KanbanError {
  public constructor(message: string, details?: ErrorDetails) {
    super("INVALID_STATE", message, details);
  }
}
