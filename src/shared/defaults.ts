import type { ProjectSettings } from "./schemas/project.js";
import type { WorkflowRole } from "./schemas/common.js";

export interface DefaultWorkflowColumnSeed {
  readonly id: string;
  readonly title: string;
  readonly role: WorkflowRole;
  readonly color: string;
  readonly sortOrder: number;
  readonly wipLimit: number | null;
}

/**
 * Default 4-column workflow specified by POD-03 Option A.
 */
export const DEFAULT_WORKFLOW_COLUMNS: ReadonlyArray<DefaultWorkflowColumnSeed> =
  [
    {
      id: "col_todo",
      title: "To Do",
      role: "backlog",
      color: "#64748b",
      sortOrder: 0,
      wipLimit: null,
    },
    {
      id: "col_in_progress",
      title: "In Progress",
      role: "active",
      color: "#3b82f6",
      sortOrder: 1,
      wipLimit: null,
    },
    {
      id: "col_review",
      title: "Review",
      role: "review",
      color: "#f59e0b",
      sortOrder: 2,
      wipLimit: null,
    },
    {
      id: "col_done",
      title: "Done",
      role: "done",
      color: "#10b981",
      sortOrder: 3,
      wipLimit: null,
    },
  ];

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  defaultTokenBudget: 6000,
  governedThemes: [
    "architecture",
    "domain_rule",
    "convention",
    "requirement",
    "constraint",
  ],
  autoVerifyOperationalThemes: true,
};
