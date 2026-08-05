import { Hono } from 'hono'
import { z } from 'zod'

const taskInput = z.object({
  title: z.string().trim().min(1).max(300),
  notes: z.string().trim().max(2000).optional(),
  dueDate: z.iso.date().optional(),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  category: z
    .string()
    .trim()
    .min(1)
    .max(50)
    .transform((value) => value.toLowerCase())
    .optional(),
})
const statusQuery = z.enum(['open', 'completed', 'all']).default('open')
const limitQuery = z.coerce.number().int().min(1).max(100).default(50)

const indiaDate = (offsetDays = 0, now = new Date()) => {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const year = Number(parts.find((part) => part.type === 'year').value)
  const month = Number(parts.find((part) => part.type === 'month').value)
  const day = Number(parts.find((part) => part.type === 'day').value)
  const date = new Date(Date.UTC(year, month - 1, day + offsetDays))

  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-')
}

const toTask = (row) => ({
  id: row.id,
  title: row.title,
  notes: row.notes,
  status: row.status,
  dueDate: row.due_date,
  priority: row.priority,
  category: row.category,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at,
})

const getAction = (database, actionId) =>
  database
    .prepare(
      `SELECT id, payload_json, status, expires_at, created_at
       FROM pending_actions
       WHERE id = ? AND action_type = 'task.create'`,
    )
    .bind(actionId)
    .first()

const actionError = async (context, action) => {
  if (!action) {
    return context.json(
      { error: { code: 'ACTION_NOT_FOUND', message: 'The task action does not exist.' } },
      404,
    )
  }
  if (action.status === 'approved') return null
  if (action.status === 'rejected') {
    return context.json(
      { error: { code: 'ACTION_REJECTED', message: 'This task action was rejected.' } },
      409,
    )
  }
  if (action.status === 'expired' || action.expires_at <= new Date().toISOString()) {
    if (action.status === 'pending') {
      await context.env.ziaflow_db
        .prepare(
          `UPDATE pending_actions
           SET status = 'expired', resolved_at = ?
           WHERE id = ? AND status = 'pending'`,
        )
        .bind(new Date().toISOString(), action.id)
        .run()
    }
    return context.json(
      {
        error: {
          code: 'ACTION_EXPIRED',
          message: 'This confirmation expired. Prepare the task again.',
        },
      },
      410,
    )
  }
  return null
}

export const tasks = new Hono()

tasks.post('/prepare', async (context) => {
  let body
  try {
    body = await context.req.json()
  } catch {
    return context.json(
      { error: { code: 'INVALID_JSON', message: 'Send a valid JSON request body.' } },
      400,
    )
  }

  const parsed = taskInput.safeParse(body)
  if (!parsed.success) {
    return context.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'The task data is invalid.',
          issues: parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        },
      },
      400,
    )
  }

  const actionId = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
  const task = {
    id: crypto.randomUUID(),
    title: parsed.data.title,
    notes: parsed.data.notes || null,
    dueDate: parsed.data.dueDate ?? null,
    priority: parsed.data.priority,
    category: parsed.data.category ?? null,
  }

  await context.env.ziaflow_db
    .prepare(
      `INSERT INTO pending_actions
        (id, action_type, payload_json, status, expires_at, created_at)
       VALUES (?, 'task.create', ?, 'pending', ?, ?)`,
    )
    .bind(actionId, JSON.stringify(task), expiresAt, createdAt)
    .run()

  const dueText = task.dueDate ? ` due ${task.dueDate}` : ' with no due date'
  return context.json(
    {
      data: {
        actionId,
        status: 'pending',
        confirmation: `Create task “${task.title}”${dueText}?`,
        task,
        expiresAt,
      },
    },
    201,
  )
})

tasks.post('/confirm/:actionId', async (context) => {
  const action = await getAction(context.env.ziaflow_db, context.req.param('actionId'))
  const unavailable = await actionError(context, action)
  if (unavailable) return unavailable

  const task = JSON.parse(action.payload_json)
  if (action.status === 'approved') {
    return context.json({
      data: { status: 'approved', alreadyConfirmed: true, task },
    })
  }

  const now = new Date().toISOString()
  await context.env.ziaflow_db.batch([
    context.env.ziaflow_db
      .prepare(
        `INSERT OR IGNORE INTO tasks
          (id, title, notes, status, due_date, priority, category, created_at, updated_at)
         VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
      )
      .bind(
        task.id,
        task.title,
        task.notes,
        task.dueDate,
        task.priority,
        task.category,
        now,
        now,
      ),
    context.env.ziaflow_db
      .prepare(
        `UPDATE pending_actions
         SET status = 'approved', resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(now, action.id),
    context.env.ziaflow_db
      .prepare(
        `INSERT INTO activity_log
          (id, action_type, status, metadata_json, created_at)
         VALUES (?, 'task.create', 'approved', ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        JSON.stringify({ actionId: action.id, taskId: task.id }),
        now,
      ),
  ])

  return context.json({
    data: {
      status: 'approved',
      alreadyConfirmed: false,
      task: {
        ...task,
        status: 'open',
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      },
    },
  })
})

tasks.post('/reject/:actionId', async (context) => {
  const action = await getAction(context.env.ziaflow_db, context.req.param('actionId'))
  if (!action) {
    return context.json(
      { error: { code: 'ACTION_NOT_FOUND', message: 'The task action does not exist.' } },
      404,
    )
  }
  if (action.status === 'approved') {
    return context.json(
      { error: { code: 'ACTION_ALREADY_APPROVED', message: 'The task was already created.' } },
      409,
    )
  }
  if (action.status === 'rejected') {
    return context.json({
      data: { actionId: action.id, status: 'rejected', alreadyRejected: true },
    })
  }

  const unavailable = await actionError(context, action)
  if (unavailable) return unavailable

  const now = new Date().toISOString()
  await context.env.ziaflow_db.batch([
    context.env.ziaflow_db
      .prepare(
        `UPDATE pending_actions
         SET status = 'rejected', resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(now, action.id),
    context.env.ziaflow_db
      .prepare(
        `INSERT INTO activity_log
          (id, action_type, status, metadata_json, created_at)
         VALUES (?, 'task.create', 'rejected', ?, ?)`,
      )
      .bind(crypto.randomUUID(), JSON.stringify({ actionId: action.id }), now),
  ])

  return context.json({ data: { actionId: action.id, status: 'rejected' } })
})

tasks.get('/', async (context) => {
  const status = statusQuery.safeParse(context.req.query('status') ?? 'open')
  const limit = limitQuery.safeParse(context.req.query('limit') ?? 50)
  const due = context.req.query('due')
  const category = context.req.query('category')?.trim().toLowerCase()

  let dueDate = due
  let overdue = false
  if (due === 'today') dueDate = indiaDate()
  if (due === 'tomorrow') dueDate = indiaDate(1)
  if (due === 'overdue') {
    dueDate = indiaDate()
    overdue = true
  }
  if (dueDate && !overdue && !z.iso.date().safeParse(dueDate).success) {
    return context.json(
      { error: { code: 'VALIDATION_ERROR', message: 'Due must be today, tomorrow, overdue, or YYYY-MM-DD.' } },
      400,
    )
  }
  if (!status.success || !limit.success) {
    return context.json(
      { error: { code: 'VALIDATION_ERROR', message: 'Task filters are invalid.' } },
      400,
    )
  }

  const clauses = []
  const values = []
  if (status.data !== 'all') {
    clauses.push('status = ?')
    values.push(status.data)
  }
  if (dueDate) {
    clauses.push(overdue ? 'due_date < ?' : 'due_date = ?')
    values.push(dueDate)
  }
  if (category) {
    clauses.push('category = ?')
    values.push(category)
  }
  values.push(limit.data)

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const result = await context.env.ziaflow_db
    .prepare(
      `SELECT id, title, notes, status, due_date, priority, category,
              created_at, updated_at, completed_at
       FROM tasks
       ${where}
       ORDER BY
         CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
         due_date IS NULL,
         due_date,
         created_at DESC
       LIMIT ?`,
    )
    .bind(...values)
    .all()

  return context.json({
    data: result.results.map(toTask),
    meta: { count: result.results.length, status: status.data, due: due ?? null },
  })
})

tasks.post('/:taskId/complete', async (context) => {
  const task = await context.env.ziaflow_db
    .prepare(
      `SELECT id, title, notes, status, due_date, priority, category,
              created_at, updated_at, completed_at
       FROM tasks WHERE id = ? LIMIT 1`,
    )
    .bind(context.req.param('taskId'))
    .first()

  if (!task) {
    return context.json(
      { error: { code: 'TASK_NOT_FOUND', message: 'The task does not exist.' } },
      404,
    )
  }
  if (task.status === 'completed') {
    return context.json({ data: { ...toTask(task), alreadyCompleted: true } })
  }

  const now = new Date().toISOString()
  await context.env.ziaflow_db
    .prepare(
      `UPDATE tasks
       SET status = 'completed', completed_at = ?, updated_at = ?
       WHERE id = ? AND status = 'open'`,
    )
    .bind(now, now, task.id)
    .run()

  return context.json({
    data: {
      ...toTask(task),
      status: 'completed',
      completedAt: now,
      updatedAt: now,
      alreadyCompleted: false,
    },
  })
})
