import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { ErrorCodes, RpcError } from "../../src/protocol/rpc.ts";
import { createTask, deleteTask, listTasks, MAX_WORKSTREAM_TASKS, readTask, tasksRoot, updateTask } from "../../src/workstreams/tasks.ts";
import { setup } from "./helpers.ts";

describe("workstream structured tasks", () => {
  test("full CRUD, status_history, null removal, link dedupe, unreadable reporting, and concurrency", async () => {
    const env = await setup();
    try {
      const { store } = env;
      const created = createTask(
        store,
        {
          title: "Implement WebSearch",
          notes: "Support Tavily, Brave, Serper, DDG",
          stage: "design",
          fields: { priority: "p1", owner: "alice" },
          links: [
            { pr_url: "https://github.com/org/repo/pull/1" },
            { pr_url: "https://github.com/org/repo/pull/1" },
            { document: { path: "docs/plan.md", label: "Plan v1" } },
          ],
        },
        "lead",
      );

      expect(created.status).toBe("todo");
      expect(created.links).toEqual([
        { pr_url: "https://github.com/org/repo/pull/1" },
        { document: { path: "docs/plan.md", label: "Plan v1" } },
      ]);
      expect(created.status_history.length).toBe(1);
      expect(created.status_history[0]!.status).toBe("todo");
      expect(fs.existsSync(path.join(tasksRoot(store), created.id, "task.json"))).toBe(true);

      const loaded = readTask(store, created.id);
      expect(loaded).toEqual(created);

      // Update: status transition, stage removal via null, field removal via null, link dedupe/update
      const updated = await updateTask(
        store,
        created.id,
        {
          status: "in_progress",
          stage: null,
          fields: { owner: null, estimate: "2d" },
          links: [
            { document: { path: "docs/plan.md", label: "Plan v2" } },
            { session_id: "sess-42" },
            { url: { url: "https://example.com", label: "Ref" } },
            { experiment: { path: "exp/run-1.json" } },
          ],
        },
        "First",
      );
      expect(updated.status).toBe("in_progress");
      expect(updated.stage).toBeUndefined();
      expect(updated.fields).toEqual({ priority: "p1", estimate: "2d" });
      expect(updated.status_history.map((h) => h.status)).toEqual(["todo", "in_progress"]);
      expect(updated.links).toEqual([
        { pr_url: "https://github.com/org/repo/pull/1" },
        { document: { path: "docs/plan.md", label: "Plan v2" } },
        { session_id: "sess-42" },
        { url: { url: "https://example.com", label: "Ref" } },
        { experiment: { path: "exp/run-1.json" } },
      ]);

      // Concurrent updates should serialize cleanly without losing either patch
      await Promise.all([
        updateTask(store, created.id, { fields: { a: 1 }, links: [{ pr_url: "https://github.com/org/repo/pull/2" }] }),
        updateTask(store, created.id, { fields: { b: 2 }, links: [{ session_id: "sess-99" }] }),
      ]);
      const afterConcurrent = readTask(store, created.id);
      expect(afterConcurrent.fields).toEqual({ priority: "p1", estimate: "2d", a: 1, b: 2 });
      expect(afterConcurrent.links.some((l) => "pr_url" in l && l.pr_url === "https://github.com/org/repo/pull/2")).toBe(true);
      expect(afterConcurrent.links.some((l) => "session_id" in l && l.session_id === "sess-99")).toBe(true);

      // Second task + corrupt directory for ListTasks
      await Bun.sleep(5);
      const second = createTask(store, { title: "Ship release", status: "done" });
      const corruptDir = path.join(tasksRoot(store), "corrupt-task");
      fs.mkdirSync(corruptDir, { recursive: true });
      fs.writeFileSync(path.join(corruptDir, "task.json"), "{broken json");

      const all = listTasks(store);
      expect(all.tasks.map((t) => t.id)).toEqual([created.id, second.id]);
      expect(all.unreadable).toEqual(["corrupt-task"]);

      const filtered = listTasks(store, { statuses: ["done"] });
      expect(filtered.tasks.map((t) => t.id)).toEqual([second.id]);
      expect(filtered.unreadable).toEqual(["corrupt-task"]);

      // Delete removes task directory
      const del = deleteTask(store, created.id);
      expect(del).toEqual({ deleted: true, id: created.id });
      expect(fs.existsSync(path.join(tasksRoot(store), created.id))).toBe(false);
      expect(() => readTask(store, created.id)).toThrow("Task not found");
    } finally {
      await env.close();
    }
  });

  test("enforces max-100 task cap", async () => {
    const env = await setup();
    try {
      const { store } = env;
      for (let i = 0; i < MAX_WORKSTREAM_TASKS; i++) {
        createTask(store, { id: `t-${i}`, title: `Task ${i}` });
      }
      expect(() => createTask(store, { id: "t-overflow", title: "Too many" })).toThrow("max 100");
    } finally {
      await env.close();
    }
  });

  test("SpawnAgent with taskId injects task details into opening prompt", async () => {
    const env = await setup();
    try {
      const { store, service, lead } = env;
      const task = createTask(store, {
        title: "Build task CRUD",
        notes: "Store under shared/tasks/<id>/task.json",
        status: "in_progress",
        stage: "implementation",
        fields: { component: "workstreams" },
        links: [{ document: { path: "shared/spec.md", label: "Spec" } }],
      });

      const spawned = await service.spawn(lead.connection.session!, {
        name: "TaskWorker",
        role: "implementer",
        prompt: "Complete the assigned task.",
        taskId: task.id,
        worktree: false,
      });
      const member = service.members.get(spawned.agentId)!;
      await member.connection.session!.idle();

      const row = store.agent(spawned.agentId)!;
      expect(row.initialPrompt).toContain(`Assigned Workstream Task (${task.id}):`);
      expect(row.initialPrompt).toContain("- Title: Build task CRUD");
      expect(row.initialPrompt).toContain("- Status: in_progress");
      expect(row.initialPrompt).toContain("- Stage: implementation");
      expect(row.initialPrompt).toContain("- Notes: Store under shared/tasks/<id>/task.json");
      expect(row.initialPrompt).toContain("shared/spec.md");
    } finally {
      await env.close();
    }
  });

  test("exposes task tools and daemon RPC methods", async () => {
    const env = await setup();
    try {
      const { store, attached, lead } = env;

      // Verify RPC methods
      const createdRpc = attached.methods.create_workstream_task({
        id: store.id,
        title: "RPC Task",
        notes: "Created via RPC",
        fields: { env: "test" },
      });
      expect(createdRpc.task.title).toBe("RPC Task");
      expect(createdRpc.task.id).not.toBe(store.id);

      const readRpc = attached.methods.read_workstream_task({ id: store.id, taskId: createdRpc.task.id });
      expect(readRpc.task.id).toBe(createdRpc.task.id);

      const updatedRpc = await attached.methods.update_workstream_task({
        id: store.id,
        taskId: createdRpc.task.id,
        status: "in_review",
        fields: { env: null, reviewer: "bob" },
      });
      expect(updatedRpc.task.status).toBe("in_review");
      expect(updatedRpc.task.fields).toEqual({ reviewer: "bob" });

      const listedRpc = attached.methods.list_workstream_tasks({ id: store.id, statuses: ["in_review"] });
      expect(listedRpc.tasks.map((t: any) => t.id)).toEqual([createdRpc.task.id]);

      const deletedRpc = attached.methods.delete_workstream_task({ id: store.id, taskId: createdRpc.task.id });
      expect(deletedRpc).toEqual({ deleted: true, id: createdRpc.task.id });

      try {
        attached.methods.read_workstream_task({ id: store.id, taskId: createdRpc.task.id });
        expect.unreachable("expected ENTITY_NOT_FOUND");
      } catch (e) {
        expect(e).toBeInstanceOf(RpcError);
        expect((e as RpcError).code).toBe(ErrorCodes.ENTITY_NOT_FOUND);
      }

      // Verify all 5 tools are exposed via wrapTools on lead
      const tools = attached.wrapTools([]);
      const toolNames = tools.map((t) => t.name);
      for (const name of ["CreateTask", "ReadTask", "UpdateTask", "DeleteTask", "ListTasks"]) {
        expect(toolNames).toContain(name);
      }

      const ctx = { cwd: env.cwd, sessionId: lead.connection.session!.id, readFiles: new Map(), signal: new AbortController().signal };
      const createTool = tools.find((t) => t.name === "CreateTask")!;
      const listTool = tools.find((t) => t.name === "ListTasks")!;
      const cOut = await createTool.run({ title: "Tool Task" }, ctx);
      expect(cOut.isError).toBeFalsy();
      const lOut = await listTool.run({}, ctx);
      expect(lOut.isError).toBeFalsy();
      expect((lOut.data as any).tasks.some((t: any) => t.title === "Tool Task")).toBe(true);
    } finally {
      await env.close();
    }
  });
});
