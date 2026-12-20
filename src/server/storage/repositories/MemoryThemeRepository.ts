import type { DatabaseSync } from "node:sqlite";
import {
  InvalidMemorySchemaError,
  ValidationError,
} from "../../../shared/errors.js";
import {
  isGovernedThemeId,
  MemoryApprovalPolicySchema,
  type MemoryApprovalPolicy,
  type MemoryThemeSchemaRecord,
} from "../../../shared/schemas/index.js";
import {
  asRow,
  parseJsonColumn,
  requireNumber,
  requireString,
} from "./rowHelpers.js";
import { z } from "zod";

const StringArraySchema = z.array(z.string());

function mapThemeRow(raw: unknown): MemoryThemeSchemaRecord {
  const row = asRow(raw, "memory_theme_schemas");
  return {
    projectId: requireString(row, "project_id", "memory_theme_schemas"),
    themeId: requireString(row, "theme_id", "memory_theme_schemas"),
    schemaVersion: requireNumber(row, "schema_version", "memory_theme_schemas"),
    displayName: requireString(row, "display_name", "memory_theme_schemas"),
    description: requireString(row, "description", "memory_theme_schemas"),
    jsonSchema: requireString(row, "json_schema", "memory_theme_schemas"),
    canonicalKeyFields: parseJsonColumn(
      requireString(row, "canonical_key_fields_json", "memory_theme_schemas"),
      StringArraySchema,
      "memory_theme_schemas.canonical_key_fields_json",
    ),
    contradictionCheckFields: parseJsonColumn(
      requireString(
        row,
        "contradiction_check_fields_json",
        "memory_theme_schemas",
      ),
      StringArraySchema,
      "memory_theme_schemas.contradiction_check_fields_json",
    ),
    approvalPolicy: MemoryApprovalPolicySchema.parse(
      requireString(row, "approval_policy", "memory_theme_schemas"),
    ),
    isActive: requireNumber(row, "is_active", "memory_theme_schemas") === 1,
    createdAt: requireString(row, "created_at", "memory_theme_schemas"),
  };
}

export class MemoryThemeRepository {
  public listThemes(
    db: DatabaseSync,
    projectId: string,
    options?: { readonly includeInactive?: boolean },
  ): ReadonlyArray<MemoryThemeSchemaRecord> {
    const includeInactive = options?.includeInactive === true;
    const rows = db
      .prepare(
        includeInactive
          ? `
            SELECT *
            FROM memory_theme_schemas
            WHERE project_id IN (?, '*')
            ORDER BY theme_id ASC, CASE WHEN project_id = ? THEN 0 ELSE 1 END ASC, schema_version DESC;
            `
          : `
            SELECT *
            FROM memory_theme_schemas
            WHERE project_id IN (?, '*') AND is_active = 1
            ORDER BY theme_id ASC, CASE WHEN project_id = ? THEN 0 ELSE 1 END ASC, schema_version DESC;
            `,
      )
      .all(projectId, projectId);

    const byKey = new Map<string, MemoryThemeSchemaRecord>();
    for (const raw of rows) {
      const mapped = mapThemeRow(raw);
      const dedupKey = includeInactive
        ? `${mapped.themeId}:${mapped.schemaVersion}`
        : mapped.themeId;
      if (!byKey.has(dedupKey)) {
        byKey.set(dedupKey, mapped);
      }
    }
    return [...byKey.values()];
  }

  /**
   * Resolves a theme schema. By default only active rows are returned, which is
   * correct for creating new entries. Operations on saved entries (and the
   * read-back after an upsert) pass `includeInactive` so retired schema
   * versions remain resolvable.
   */
  public requireTheme(
    db: DatabaseSync,
    projectId: string,
    themeId: string,
    schemaVersion?: number,
    options?: { readonly includeInactive?: boolean },
  ): MemoryThemeSchemaRecord {
    const activeClause = options?.includeInactive ? "" : "AND is_active = 1";
    const row =
      schemaVersion !== undefined
        ? db
            .prepare(
              `
              SELECT *
              FROM memory_theme_schemas
              WHERE project_id IN (?, '*')
                AND theme_id = ?
                AND schema_version = ?
                ${activeClause}
              ORDER BY CASE WHEN project_id = ? THEN 0 ELSE 1 END ASC
              LIMIT 1;
              `,
            )
            .get(projectId, themeId, schemaVersion, projectId)
        : db
            .prepare(
              `
              SELECT *
              FROM memory_theme_schemas
              WHERE project_id IN (?, '*')
                AND theme_id = ?
                ${activeClause}
              ORDER BY CASE WHEN project_id = ? THEN 0 ELSE 1 END ASC, schema_version DESC
              LIMIT 1;
              `,
            )
            .get(projectId, themeId, projectId);

    if (row === undefined) {
      throw new InvalidMemorySchemaError(
        `Unknown or inactive memory theme "${themeId}"${schemaVersion !== undefined ? ` v${schemaVersion}` : ""}.`,
        { projectId, themeId, schemaVersion: schemaVersion ?? null },
      );
    }

    return mapThemeRow(row);
  }

  /**
   * Stores or updates a project-scoped theme schema extension (POD-07 Option B).
   * Governed built-in themes cannot be downgraded from 'approval_required'.
   */
  public upsertProjectTheme(
    db: DatabaseSync,
    input: {
      readonly projectId: string;
      readonly themeId: string;
      readonly schemaVersion: number;
      readonly displayName: string;
      readonly description: string;
      readonly jsonSchema: string;
      readonly canonicalKeyFields: ReadonlyArray<string>;
      readonly contradictionCheckFields: ReadonlyArray<string>;
      readonly approvalPolicy: MemoryApprovalPolicy;
      readonly isActive?: boolean;
    },
  ): MemoryThemeSchemaRecord {
    if (input.projectId === "*") {
      throw new ValidationError(
        'Cannot mutate global built-in "*" theme schemas at runtime.',
        { themeId: input.themeId },
      );
    }
    if (
      isGovernedThemeId(input.themeId) &&
      input.approvalPolicy !== "approval_required"
    ) {
      throw new ValidationError(
        `Built-in governed theme "${input.themeId}" must keep approval_policy = "approval_required".`,
        { themeId: input.themeId, approvalPolicy: input.approvalPolicy },
      );
    }

    let parsedSchema: unknown;
    try {
      parsedSchema = JSON.parse(input.jsonSchema);
    } catch {
      throw new ValidationError(
        `jsonSchema for theme "${input.themeId}" is not valid JSON.`,
        { themeId: input.themeId },
      );
    }
    if (
      parsedSchema === null ||
      typeof parsedSchema !== "object" ||
      Array.isArray(parsedSchema)
    ) {
      throw new ValidationError(
        `jsonSchema for theme "${input.themeId}" must be a JSON object.`,
        { themeId: input.themeId },
      );
    }

    const createdAt = new Date().toISOString();
    const isActiveInt = input.isActive === false ? 0 : 1;

    db.prepare(
      `
      INSERT INTO memory_theme_schemas (
        project_id, theme_id, schema_version, display_name, description,
        json_schema, canonical_key_fields_json, contradiction_check_fields_json,
        approval_policy, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, theme_id, schema_version) DO UPDATE SET
        display_name = excluded.display_name,
        description = excluded.description,
        json_schema = excluded.json_schema,
        canonical_key_fields_json = excluded.canonical_key_fields_json,
        contradiction_check_fields_json = excluded.contradiction_check_fields_json,
        approval_policy = excluded.approval_policy,
        is_active = excluded.is_active;
      `,
    ).run(
      input.projectId,
      input.themeId,
      input.schemaVersion,
      input.displayName,
      input.description,
      input.jsonSchema,
      JSON.stringify(input.canonicalKeyFields),
      JSON.stringify(input.contradictionCheckFields),
      input.approvalPolicy,
      isActiveInt,
      createdAt,
    );

    // Read back the exact row just written, including inactive ones, so a
    // deactivation does not fail or fall back to the global seed row.
    return this.requireTheme(
      db,
      input.projectId,
      input.themeId,
      input.schemaVersion,
      { includeInactive: true },
    );
  }
}
