import { useCallback, useEffect, useRef, useState } from "react";
import type { McpToolCaller, ProjectSummary } from "../services/mcpClient";

export interface ProjectSyncState {
  readonly projects: ReadonlyArray<ProjectSummary>;
  readonly activeProject: ProjectSummary | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly syncError: string | null;
  readonly selectProject: (projectId: string) => Promise<void>;
  readonly refresh: () => Promise<void>;
}

interface ProjectListResponse {
  readonly activeProjectId?: string | null;
  readonly matchedProjectId?: string | null;
  readonly projects?: ReadonlyArray<ProjectSummary>;
}

interface ProjectOpenResponse {
  readonly project: ProjectSummary | null;
}

function isSameProjectSummary(
  a: ProjectSummary | null,
  b: ProjectSummary | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.id === b.id &&
    a.projectRevision === b.projectRevision &&
    a.name === b.name &&
    a.status === b.status &&
    a.keyPrefix === b.keyPrefix &&
    a.workspacePath === b.workspacePath &&
    a.archivedAt === b.archivedAt
  );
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
  const [syncError, setSyncError] = useState<string | null>(null);
  const activeIdRef = useRef<string | null>(
    client.getInitialProjectId?.() ?? null,
  );
  const activeProjectRef = useRef<ProjectSummary | null>(null);
  const userSelectedRef = useRef<boolean>(false);
  const requestSeqRef = useRef<number>(0);
  const selectionInFlightRef = useRef<boolean>(false);

  const loadProjects = useCallback(
    async (options?: { readonly background?: boolean }) => {
      const isBackground = options?.background === true;
      if (isBackground && selectionInFlightRef.current) {
        return;
      }

      const reqId = ++requestSeqRef.current;
      try {
        const res = await client.callTool<ProjectListResponse>("project_list", {
          includeArchived: false,
        });
        if (reqId !== requestSeqRef.current) {
          return;
        }

        const list = res.projects ?? [];
        setProjects(list);

        const launchProjectId = client.getInitialProjectId?.() ?? null;
        const desiredId = userSelectedRef.current
          ? activeIdRef.current
          : launchProjectId !== null
            ? (activeIdRef.current ?? launchProjectId)
            : (res.matchedProjectId ??
              activeIdRef.current ??
              res.activeProjectId ??
              null);
        const matched =
          desiredId !== null ? list.find((p) => p.id === desiredId) : undefined;
        const nextProject = matched ?? list[0] ?? null;

        activeIdRef.current = nextProject?.id ?? null;
        if (!isSameProjectSummary(activeProjectRef.current, nextProject)) {
          activeProjectRef.current = nextProject;
          setActiveProject(nextProject);
        }
        setError(null);
        setSyncError(null);
      } catch (err) {
        if (reqId !== requestSeqRef.current) {
          return;
        }
        const message =
          err instanceof Error ? err.message : "Failed to load projects";
        if (isBackground && activeProjectRef.current !== null) {
          setSyncError(message);
          return;
        }
        setError(message);
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [client],
  );

  const selectProject = useCallback(
    async (projectId: string) => {
      userSelectedRef.current = true;
      activeIdRef.current = projectId;
      const reqId = ++requestSeqRef.current;
      selectionInFlightRef.current = true;
      setLoading(true);
      try {
        const opened = await client.callTool<ProjectOpenResponse>(
          "project_open",
          {
            projectId,
          },
        );
        if (
          reqId !== requestSeqRef.current ||
          activeIdRef.current !== projectId
        ) {
          return;
        }
        const nextProject = opened.project ?? null;
        activeProjectRef.current = nextProject;
        activeIdRef.current = nextProject?.id ?? null;
        setActiveProject(nextProject);
        setError(null);
        setSyncError(null);
      } catch (err) {
        if (
          reqId !== requestSeqRef.current ||
          activeIdRef.current !== projectId
        ) {
          return;
        }
        const message =
          err instanceof Error ? err.message : "Failed to open project";
        setError(message);
      } finally {
        if (reqId === requestSeqRef.current) {
          selectionInFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [client],
  );

  const refresh = useCallback(async () => {
    await loadProjects({ background: false });
  }, [loadProjects]);

  useEffect(() => {
    void loadProjects({ background: false });
  }, [loadProjects]);

  useEffect(() => {
    if (!client.subscribeInitialProjectId) return;
    return client.subscribeInitialProjectId((projectId) => {
      if (userSelectedRef.current) return;
      if (activeIdRef.current === projectId) return;
      activeIdRef.current = projectId;
      void loadProjects({ background: false });
    });
  }, [client, loadProjects]);

  useEffect(() => {
    const onFocus = () => {
      void loadProjects({ background: true });
    };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => {
      void loadProjects({ background: true });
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
    syncError,
    selectProject,
    refresh,
  };
}
