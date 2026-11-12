import { z } from "zod";
import { authorizeAdminApi } from "@/lib/admin-api-auth";

export const runtime = "nodejs";

const taskInputSchema = z.object({
  task_date: z.iso.date(),
  title: z.string().trim().min(1).max(500),
  department: z.string().trim().min(1).max(120),
  floor: z.string().trim().min(1).max(80),
  assigned_to: z.string().trim().min(1).max(160),
  repeat_frequency: z.enum(["once", "daily", "weekly", "monthly"]),
});

const taskEditSchema = taskInputSchema.extend({
  kind: z.literal("task"),
  task_id: z.string().uuid(),
});

const occurrenceUpdateSchema = z.object({
  kind: z.literal("occurrence"),
  task_id: z.string().uuid(),
  occurrence_date: z.iso.date(),
  status: z.enum(["pending", "done"]),
});

const patchSchema = z.discriminatedUnion("kind", [occurrenceUpdateSchema, taskEditSchema]);
const optionSchema = z.object({
  kind: z.literal("option"),
  category: z.enum(["department", "floor", "assignee"]),
  value: z.string().trim().min(1).max(160),
});

const jsonError = (message: string, status = 500) =>
  Response.json({ error: message }, { status });

async function readJson(request: Request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const auth = await authorizeAdminApi();
  if ("error" in auth) return auth.error;

  const date = new URL(request.url).searchParams.get("date");
  const parsedDate = z.iso.date().safeParse(date);
  if (!parsedDate.success) return jsonError("A valid date parameter is required.", 400);

  const { error: syncError } = await auth.supabase.rpc("sync_admin_daily_task_occurrences", {
    p_today: parsedDate.data,
  });
  if (syncError) return jsonError(`Could not prepare today's task list: ${syncError.message}`);

  const [taskResult, occurrenceResult, historyResult, optionsResult] = await Promise.all([
    auth.supabase
      .from("admin_daily_tasks")
      .select("*")
      .is("archived_at", null)
      .order("task_date", { ascending: false })
      .order("created_at", { ascending: false }),
    auth.supabase
      .from("admin_daily_task_occurrences")
      .select("*")
      .eq("occurrence_date", parsedDate.data),
    auth.supabase
      .from("admin_daily_task_history")
      .select("*")
      .order("created_at", { ascending: false }),
    auth.supabase.from("admin_daily_task_options").select("category, value").order("value"),
  ]);

  const requiredError = taskResult.error ?? occurrenceResult.error;
  if (requiredError) return jsonError(`Could not load today's tasks: ${requiredError.message}`);

  const tasksById = new Map((taskResult.data ?? []).map((task) => [task.id, task]));
  const tasks = (occurrenceResult.data ?? []).flatMap((occurrence) => {
    const task = tasksById.get(occurrence.task_id);
    return task
      ? [{
          ...task,
          task_date: occurrence.occurrence_date,
          status: occurrence.status,
          completed_at: occurrence.completed_at,
          completed_by_email: occurrence.completed_by_email,
        }]
      : [];
  });

  return Response.json({
    tasks,
    history: historyResult.data ?? [],
    options: (optionsResult.data ?? []).filter(
      (option): option is { category: "department" | "floor" | "assignee"; value: string } =>
        typeof option.value === "string" && option.value.trim().length > 0
    ),
    errors: [
      historyResult.error && `Could not load task history: ${historyResult.error.message}`,
      optionsResult.error && `Could not load task options: ${optionsResult.error.message}`,
    ].filter(Boolean),
  });
}

export async function POST(request: Request) {
  const auth = await authorizeAdminApi();
  if ("error" in auth) return auth.error;

  const body: unknown = await readJson(request);
  if (typeof body === "object" && body !== null && "kind" in body && body.kind === "option") {
    const parsedOption = optionSchema.safeParse(body);
    if (!parsedOption.success) {
      return jsonError(`Invalid task option: ${parsedOption.error.issues.map((issue) => issue.message).join(" ")}`, 400);
    }

    const { error } = await auth.supabase
      .from("admin_daily_task_options")
      .insert({ category: parsedOption.data.category, value: parsedOption.data.value });
    if (error) return jsonError(`Could not save task option: ${error.message}`, 400);
    return Response.json({ success: true }, { status: 201 });
  }

  const parsedTask = taskInputSchema.safeParse(body);
  if (!parsedTask.success) {
    return jsonError(`Invalid task: ${parsedTask.error.issues.map((issue) => issue.message).join(" ")}`, 400);
  }

  const { data, error } = await auth.supabase
    .from("admin_daily_tasks")
    .insert({ ...parsedTask.data, status: "pending" })
    .select("*")
    .single();
  if (error) return jsonError(`Could not create task: ${error.message}`, 400);
  return Response.json({ task: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = await authorizeAdminApi();
  if ("error" in auth) return auth.error;

  const parsed = patchSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return jsonError(`Invalid task update: ${parsed.error.issues.map((issue) => issue.message).join(" ")}`, 400);
  }

  if (parsed.data.kind === "occurrence") {
    const now = new Date().toISOString();
    const { data, error } = await auth.supabase
      .from("admin_daily_task_occurrences")
      .update({
        status: parsed.data.status,
        completed_at: parsed.data.status === "done" ? now : null,
        completed_by_email: parsed.data.status === "done" ? auth.user.email ?? "Admin" : null,
      })
      .eq("task_id", parsed.data.task_id)
      .eq("occurrence_date", parsed.data.occurrence_date)
      .select("task_id")
      .single();
    if (error) return jsonError(`Could not update task status: ${error.message}`, 400);
    return Response.json({ success: true, task_id: data.task_id });
  }

  const taskValues = {
    task_date: parsed.data.task_date,
    title: parsed.data.title,
    department: parsed.data.department,
    floor: parsed.data.floor,
    assigned_to: parsed.data.assigned_to,
    repeat_frequency: parsed.data.repeat_frequency,
  };
  const { data, error } = await auth.supabase
    .from("admin_daily_tasks")
    .update({ ...taskValues, updated_at: new Date().toISOString() })
    .eq("id", parsed.data.task_id)
    .is("archived_at", null)
    .select("id")
    .single();
  if (error) return jsonError(`Could not edit task: ${error.message}`, 400);
  return Response.json({ success: true, task_id: data.id });
}

export async function DELETE(request: Request) {
  const auth = await authorizeAdminApi();
  if ("error" in auth) return auth.error;

  const parsed = z.object({ task_id: z.string().uuid() }).safeParse(await readJson(request));
  if (!parsed.success) return jsonError("A valid task ID is required.", 400);

  const now = new Date().toISOString();
  const { data, error } = await auth.supabase
    .from("admin_daily_tasks")
    .update({ archived_at: now, updated_at: now })
    .eq("id", parsed.data.task_id)
    .is("archived_at", null)
    .select("id")
    .single();
  if (error) return jsonError(`Could not remove task: ${error.message}`, 400);
  return Response.json({ success: true, task_id: data.id });
}
