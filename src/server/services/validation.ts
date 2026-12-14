import type { DatabaseSync } from "node:sqlite";
import type { ZodType, ZodTypeDef } from "zod";
import { ArchivedProjectError, ValidationError } from "../../shared/errors.js";
import type { Project } from "../../shared/schemas/index.js";
import type { ProjectRepository } from "../storage/repositories/ProjectRepository.js";

export function parseInput<Output, Input>(
  schema: ZodType<Output, ZodTypeDef, Input>,
  input: Input,
  context: string,
): Output {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "input"}: ${issue.message}`,
    );
    throw new ValidationError(`Invalid ${context}: ${issues.join("; ")}`, {
      context,
      issues,
    });
  }
  return result.data;
}

export function assertProjectWritable(
  db: DatabaseSync,
  projectRepo: ProjectRepository,
  projectId: string,
): Project {
  const project = projectRepo.requireById(db, projectId);
  if (project.status === "archived") {
    throw new ArchivedProjectError(projectId);
  }
  return project;
}

export function truncateSummary(text: string, maxLength = 1000): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 3)}...`;
}
