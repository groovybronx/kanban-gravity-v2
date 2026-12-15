import { useCallback, useEffect, useRef, useState } from "react";
import type { McpToolCaller, ProjectSummary } from "../services/mcpClient";

export interface ProjectSyncState {
  readonly projects: ReadonlyArray<ProjectSummary>;
  readonly activeProject: ProjectSummary | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly selectProject: (projectId: string) => Promise<void>;
  readonly refresh: () => Promise<void>;
}

interface ProjectListResponse {
  readonly projects: ReadonlyArray<ProjectSummary>;
}

interface ProjectOpenResponse {
  readonly project: ProjectSummary;
}

export function useProjectSync(
  client: McpToolCaller,
  pollIntervalMs = 5000,
): ProjectSyncState {
  const [projects, setProjects] = useState<ReadonlyArray<ProjectSummary>>([]);
  const [activeProject, setActiveProject] = useState<ProjectSummary | null>(
    null,
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const activeIdRef = useRef<string | null>(null);

  const loadProjects = useCallback(async () => {
    try {
      const res = await client.callTool<ProjectListResponse>("project_list", {
        includeArchived: false,
      });
      const list = res.projects ?? [];
      setProjects(list);

      const targetId = activeIdRef.current ?? list[0]?.id ?? null;
      if (targetId) {
        activeIdRef.current = targetId;
        const opened = await client.callTool<ProjectOpenResponse>(
          "project_open",
          {
            projectId: targetId,
          },
        );
        setActiveProject(opened.project);
      } else {
        setActiveProject(null);
      }
      setError(null);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to load projects";
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [client]);

  const selectProject = useCallback(
    async (projectId: string) => {
      activeIdRef.current = projectId;
      setLoading(true);
      try {
        const opened = await client.callTool<ProjectOpenResponse>(
          "project_open",
          {
            projectId,
          },
        );
        setActiveProject(opened.project);
        setError(null);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to open project";
        setError(message);
      } finally {
        setLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    const onFocus = () => {
      void loadProjects();
    };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => {
      void loadProjects();
    }, pollIntervalMs);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [loadProjects, pollIntervalMs]);

  return {
    projects,
    activeProject,
    loading,
    error,
    selectProject,
    refresh: loadProjects,
  };
}
