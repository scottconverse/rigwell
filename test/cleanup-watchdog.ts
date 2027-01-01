// Started detached by test/cleanup.ts. Waits for the test process to disappear, then kills every process
// that still descends from it. This covers a force-killed run, which cannot execute its own exit handler.
import { killDescendantsOf } from "./cleanup.ts";

const parent = Number(process.argv[2]);
if (!Number.isInteger(parent) || parent <= 0) process.exit(2);
const cutoff = Number(process.argv[3]) || undefined;
const marker = process.argv[4] ?? "";

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

while (alive(parent)) await sleep(250);
killDescendantsOf(parent, process.pid, cutoff, marker);
