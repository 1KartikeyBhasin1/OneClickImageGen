import { planStatus } from "@/plans/feedback.ts";
import { listClients, listPlans, loadPlan, readClientInfo, readHolds } from "@/plans/store.ts";
import { monthsAround, tasksFor } from "@/plans/tasks.ts";
import PlansTop from "../PlansTop.tsx";
import AuthBoot from "../AuthBoot.tsx";
import { admitPage } from "@/auth/guard.ts";
import TasksBoard, { type BoardClient, type BoardTask } from "./TasksBoard.tsx";

/**
 * The to-do list: every task from every client's monthly plans, in one
 * place for the whole team. The tasks are worked out from the plans
 * (src/plans/tasks.ts), so there is nothing to type in; what is ticked off
 * or moved is saved in plan_tasks.
 */
export const dynamic = "force-dynamic";

/** A client's name and line as their latest plan gives them, else as they were added. */
async function whoIs(client: string): Promise<{ name: string; descriptor: string }> {
  const keys = await listPlans(client);
  const last = keys[keys.length - 1];
  const plan = last ? await loadPlan(client, last).catch(() => null) : null;
  const info = await readClientInfo(client);
  return {
    name: plan?.client.name ?? info?.name ?? client,
    descriptor: plan?.client.descriptor ?? info?.descriptor ?? "",
  };
}

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ client?: string | string[] }> }) {
  // Before any data is read: the plans are client material.
  if (!(await admitPage())) return <AuthBoot />;

  // The local day, not UTC: before 05:30 in India the UTC date is still yesterday.
  const today = new Date().toLocaleDateString("en-CA");
  const months = monthsAround(today);
  const tasks: BoardTask[] = [];
  const clients: BoardClient[] = [];
  const unapproved = new Set<string>();
  const holds = await readHolds();

  for (const client of await listClients()) {
    const who = await whoIs(client);
    clients.push({ key: client, ...who, hold: holds[client] ?? null });
    // A client on hold (not paid) has no work going on: their tasks leave the list until resumed.
    if (holds[client]) continue;
    const list = await tasksFor(client, months);
    for (const m of new Set(list.map((t) => t.month))) {
      if ((await planStatus(client, m))?.verdict !== "approved") unapproved.add(`${client}/${m}`);
    }
    for (const t of list) {
      tasks.push({ ...t, clientName: who.name, planApproved: !unapproved.has(`${client}/${t.month}`) });
    }
  }

  const asked = (await searchParams).client;
  const open = typeof asked === "string" && clients.some((c) => c.key === asked) ? asked : "";

  return (
    <div className="pl">
      <PlansTop active="tasks" />
      <main className="pl-main">
        <TasksBoard
          tasks={tasks}
          clients={clients}
          today={today}
          unapprovedPlans={unapproved.size}
          initialClient={open}
        />
      </main>
    </div>
  );
}
