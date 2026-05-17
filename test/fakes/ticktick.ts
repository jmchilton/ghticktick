import type { TickTickClient, TickTickProject, TickTickTask } from '../../src/ticktick/types.js';

export class FakeTickTick implements TickTickClient {
  projects: TickTickProject[];
  tasks: TickTickTask[];
  readonly calls: string[] = [];
  /** Last body written per task id — lets tests assert relink content. */
  readonly bodies = new Map<string, string>();
  private seq = 0;

  constructor(init?: { projects?: TickTickProject[]; tasks?: TickTickTask[] }) {
    this.projects = init?.projects ?? [];
    this.tasks = init?.tasks ?? [];
  }

  async listProjects(): Promise<TickTickProject[]> {
    this.calls.push('listProjects');
    return [...this.projects];
  }

  async createProject(name: string): Promise<TickTickProject> {
    this.calls.push(`createProject:${name}`);
    const p = { id: `proj-${++this.seq}`, name };
    this.projects.push(p);
    return p;
  }

  async getProjectTasks(projectId: string): Promise<TickTickTask[]> {
    this.calls.push(`getProjectTasks:${projectId}`);
    return this.tasks.filter((t) => t.projectId === projectId);
  }

  async createTask(input: {
    projectId: string;
    title: string;
    content: string;
  }): Promise<TickTickTask> {
    this.calls.push(`createTask:${input.title}`);
    const t: TickTickTask = {
      id: `task-${++this.seq}`,
      projectId: input.projectId,
      title: input.title,
      status: 0,
      completedTime: null,
    };
    this.tasks.push(t);
    this.bodies.set(t.id, input.content);
    return t;
  }

  async updateTask(input: {
    taskId: string;
    projectId: string;
    title: string;
    content: string;
    status: number;
  }): Promise<TickTickTask> {
    this.calls.push(`updateTask:${input.taskId}:status=${input.status}`);
    const t = this.tasks.find((x) => x.id === input.taskId);
    if (!t) throw new Error(`FakeTickTick: no task ${input.taskId}`);
    t.title = input.title;
    t.status = input.status;
    if (input.status !== 2) t.completedTime = null;
    this.bodies.set(t.id, input.content);
    return t;
  }

  /** Test helper: simulate the user completing a task in TickTick. */
  complete(taskId: string, at: string): void {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) throw new Error(`FakeTickTick: no task ${taskId}`);
    t.status = 2;
    t.completedTime = at;
  }
}
