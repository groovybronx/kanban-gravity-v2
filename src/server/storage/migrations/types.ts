export interface SqlMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export interface AppliedMigrationRecord {
  readonly version: number;
  readonly name: string;
  readonly appliedAt: string;
  readonly checksum: string;
}

export interface MigrationRunResult {
  readonly applied: ReadonlyArray<AppliedMigrationRecord>;
  readonly alreadyAppliedCount: number;
  readonly backupPath: string | null;
}
