export type TickTickHostId = 'ticktick' | 'dida365';

export interface TickTickToken {
  accessToken: string;
  tokenType: string;
  expiresIn: number; // seconds
  obtainedAt: string; // ISO
  scope: string;
  host: TickTickHostId;
  refreshToken: string | undefined;
}

export interface TickTickProject {
  id: string;
  name: string;
}

export interface TickTickTask {
  id: string;
  projectId: string;
  title: string;
  status: number; // 0 normal, 2 completed
  completedTime: string | null; // ISO when status=2; disambiguates resolve vs reopen
}

export interface TickTickClient {
  listProjects(): Promise<TickTickProject[]>;
  createProject(name: string): Promise<TickTickProject>;
  /** Tasks in a project via GET /project/{id}/data (only readable surface). */
  getProjectTasks(projectId: string): Promise<TickTickTask[]>;
  createTask(input: { projectId: string; title: string; content: string }): Promise<TickTickTask>;
  updateTask(input: {
    taskId: string;
    projectId: string;
    title: string;
    content: string;
    status: number;
  }): Promise<TickTickTask>;
}
