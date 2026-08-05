import { Hono } from 'hono'
import { z } from 'zod'

import { getGoogleAccessToken } from '../lib/google.js'
import { calendarPeriod } from './calendar.js'

const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1/chat/completions'
const DEFAULT_MODEL = 'nvidia/llama-3.3-nemotron-super-49b-v1.5'
const INDIA_TIME_ZONE = 'Asia/Kolkata'
const commandInput = z.object({ message: z.string().trim().min(1).max(2000) })

const toolSchemas = {
  get_schedule: z.object({
    period: z.enum(['today', 'tomorrow', 'tomorrow-afternoon']).default('today'),
  }),
  list_tasks: z.object({
    due: z.enum(['today', 'tomorrow', 'overdue', 'all']).default('all'),
    status: z.enum(['open', 'completed', 'all']).default('open'),
  }),
  create_task: z.object({
    title: z.string().trim().min(1).max(300),
    dueDate: z.iso.date().optional(),
    notes: z.string().trim().max(2000).optional(),
    priority: z.enum(['low', 'normal', 'high']).default('normal'),
    category: z.string().trim().min(1).max(50).optional(),
  }),
  create_calendar_event: z
    .object({
      title: z.string().trim().min(1).max(200),
      start: z.iso.datetime({ offset: true }),
      end: z.iso.datetime({ offset: true }),
      description: z.string().trim().max(2000).optional(),
      location: z.string().trim().max(500).optional(),
      createMeet: z.boolean().default(false),
    })
    .refine((value) => new Date(value.end) > new Date(value.start), {
      path: ['end'],
      message: 'Event end must be after its start.',
    }),
  delete_calendar_event: z
    .object({
      date: z.iso.date(),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
      titleQuery: z.string().trim().min(1).max(200).optional(),
    })
    .refine((value) => value.time || value.titleQuery, {
      message: 'A time or title is required to identify the event.',
    }),
  reschedule_calendar_event: z
    .object({
      date: z.iso.date(),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
      titleQuery: z.string().trim().min(1).max(200).optional(),
      newStart: z.iso.datetime({ offset: true }),
      newEnd: z.iso.datetime({ offset: true }).optional(),
    })
    .refine((value) => value.time || value.titleQuery, {
      message: 'A time or title is required to identify the event.',
    })
    .refine(
      (value) => !value.newEnd || new Date(value.newEnd) > new Date(value.newStart),
      { path: ['newEnd'], message: 'The new end must be after the new start.' },
    ),
  get_expense_summary: z.object({
    period: z.enum(['today', 'current-month']).default('today'),
    category: z.string().trim().min(1).max(50).optional(),
  }),
  record_expense: z.object({
    amount: z.number().positive().max(10_000_000),
    currency: z.string().trim().length(3).default('INR'),
    category: z.string().trim().min(1).max(50),
    note: z.string().trim().max(500).optional(),
    spentAt: z.iso.datetime({ offset: true }).optional(),
  }),
}

const tools = [
  ['get_schedule', 'Get Google Calendar events and tasks for today, tomorrow, or tomorrow afternoon.', {
    period: { type: 'string', enum: ['today', 'tomorrow', 'tomorrow-afternoon'] },
  }, ['period']],
  ['list_tasks', 'List saved tasks, optionally filtered by due period and status.', {
    due: { type: 'string', enum: ['today', 'tomorrow', 'overdue', 'all'] },
    status: { type: 'string', enum: ['open', 'completed', 'all'] },
  }, []],
  ['create_task', 'Prepare a flexible task for confirmation. Use Calendar instead when an exact time is requested.', {
    title: { type: 'string' }, dueDate: { type: 'string', format: 'date' }, notes: { type: 'string' },
    priority: { type: 'string', enum: ['low', 'normal', 'high'] }, category: { type: 'string' },
  }, ['title']],
  ['create_calendar_event', 'Prepare a calendar event, exact-time reminder, or Google Meet for confirmation. Set createMeet true only when the user asks for Google Meet or a video meeting.', {
    title: { type: 'string' }, start: { type: 'string', description: 'ISO 8601 datetime with offset' },
    end: { type: 'string', description: 'ISO 8601 datetime with offset; default to one hour after start' },
    description: { type: 'string' }, location: { type: 'string' }, createMeet: { type: 'boolean' },
  }, ['title', 'start', 'end']],
  ['delete_calendar_event', 'Find a Calendar event by local date plus time or title, then prepare its deletion for confirmation. Never delete every event on a day.', {
    date: { type: 'string', format: 'date' },
    time: { type: 'string', description: 'Local 24-hour time in HH:mm format' },
    titleQuery: { type: 'string', description: 'Distinctive words from the event title when provided by the user' },
  }, ['date']],
  ['reschedule_calendar_event', 'Find an existing Calendar event, then prepare a time change for confirmation. Preserve the original duration when newEnd is omitted.', {
    date: { type: 'string', format: 'date', description: 'Current local date of the event' },
    time: { type: 'string', description: 'Current local 24-hour time in HH:mm format' },
    titleQuery: { type: 'string', description: 'Distinctive words from the existing event title' },
    newStart: { type: 'string', description: 'New ISO 8601 datetime with offset' },
    newEnd: { type: 'string', description: 'Optional new ISO 8601 end datetime with offset' },
  }, ['date', 'newStart']],
  ['get_expense_summary', 'Get the expense total and category breakdown for today or the current month.', {
    period: { type: 'string', enum: ['today', 'current-month'] }, category: { type: 'string' },
  }, ['period']],
  ['record_expense', 'Prepare an expense entry for confirmation.', {
    amount: { type: 'number' }, currency: { type: 'string' }, category: { type: 'string' },
    note: { type: 'string' }, spentAt: { type: 'string', description: 'ISO 8601 datetime with offset' },
  }, ['amount', 'category']],
].map(([name, description, properties, required]) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
}))

const indiaDate = (offset = 0, now = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: INDIA_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  const year = Number(parts.find((part) => part.type === 'year').value)
  const month = Number(parts.find((part) => part.type === 'month').value)
  const day = Number(parts.find((part) => part.type === 'day').value)
  const date = new Date(Date.UTC(year, month - 1, day + offset))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

const monthRange = (month) => {
  const [year, number] = month.split('-').map(Number)
  const offset = 5.5 * 60 * 60 * 1000
  return {
    start: new Date(Date.UTC(year, number - 1, 1) - offset).toISOString(),
    end: new Date(Date.UTC(year, number, 1) - offset).toISOString(),
  }
}

const dateRange = (date) => {
  const start = new Date(`${date}T00:00:00+05:30`)
  return { start: start.toISOString(), end: new Date(start.getTime() + 86_400_000).toISOString() }
}

const callNvidia = async (env, message, now) => {
  const localNow = new Intl.DateTimeFormat('en-IN', {
    timeZone: INDIA_TIME_ZONE, dateStyle: 'full', timeStyle: 'long',
  }).format(now)
  const response = await fetch(NVIDIA_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.NVIDIA_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.NVIDIA_MODEL ?? DEFAULT_MODEL,
      messages: [
        {
          role: 'system',
          content: `/no_think\nYou are Ziaflow's intent router. Current local time is ${localNow}; timezone is ${INDIA_TIME_ZONE}. Select exactly one tool. Never claim an action happened: write tools only prepare an action requiring user confirmation. Use an exact-time calendar event for reminders; use tasks for flexible to-dos.`,
        },
        { role: 'user', content: message },
      ],
      tools,
      tool_choice: 'required',
      temperature: 0,
      max_tokens: 512,
      stream: false,
    }),
    signal: AbortSignal.timeout(20_000),
  })

  if (!response.ok) {
    console.error(JSON.stringify({ level: 'error', message: 'NVIDIA request failed.', status: response.status }))
    throw new Error('NVIDIA_REQUEST_FAILED')
  }
  const result = await response.json()
  const call = result.choices?.[0]?.message?.tool_calls?.[0]
  if (!call?.function?.name || call.function.arguments == null) throw new Error('NVIDIA_TOOL_CALL_MISSING')
  let args = call.function.arguments
  if (typeof args === 'string') args = JSON.parse(args)
  return { name: call.function.name, args, model: result.model ?? env.NVIDIA_MODEL ?? DEFAULT_MODEL }
}

const prepareAction = async (env, actionType, payload, confirmation) => {
  const actionId = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
  await env.ziaflow_db.prepare(
    `INSERT INTO pending_actions (id, action_type, payload_json, status, expires_at, created_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`,
  ).bind(actionId, actionType, JSON.stringify(payload), expiresAt, createdAt).run()
  return { actionId, status: 'pending', confirmation, payload, expiresAt }
}

const getSchedule = async (env, period) => {
  const token = await getGoogleAccessToken(env)
  if (token.error) throw new Error(token.error.code)
  const range = calendarPeriod(period)
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events')
  url.search = new URLSearchParams({
    timeMin: range.timeMin, timeMax: range.timeMax, timeZone: INDIA_TIME_ZONE,
    singleEvents: 'true', orderBy: 'startTime', showDeleted: 'false', maxResults: '50',
  }).toString()
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token.accessToken}` }, signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error('GOOGLE_CALENDAR_REQUEST_FAILED')
  const result = await response.json()
  const events = (result.items ?? []).map((event) => ({
    id: event.id, title: event.summary ?? '(Untitled event)',
    start: event.start?.dateTime ?? event.start?.date ?? null,
    end: event.end?.dateTime ?? event.end?.date ?? null,
    location: event.location ?? null, allDay: Boolean(event.start?.date),
  }))
  const due = period === 'today' ? indiaDate() : indiaDate(1)
  const tasks = period === 'tomorrow-afternoon' ? [] : (await env.ziaflow_db.prepare(
    `SELECT id, title, notes, status, due_date, priority, category
     FROM tasks WHERE status = 'open' AND due_date = ?
     ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, created_at DESC`,
  ).bind(due).all()).results.map((task) => ({
    id: task.id, title: task.title, notes: task.notes, status: task.status,
    dueDate: task.due_date, priority: task.priority, category: task.category,
  }))
  return { period, date: range.date, timeZone: INDIA_TIME_ZONE, events, tasks }
}

const calendarEventsForDate = async (env, date) => {
  const token = await getGoogleAccessToken(env)
  if (token.error) throw new Error(token.error.code)
  const range = dateRange(date)
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events')
  url.search = new URLSearchParams({
    timeMin: range.start,
    timeMax: range.end,
    timeZone: INDIA_TIME_ZONE,
    singleEvents: 'true',
    orderBy: 'startTime',
    showDeleted: 'false',
    maxResults: '50',
  }).toString()
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token.accessToken}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error('GOOGLE_CALENDAR_REQUEST_FAILED')
  const result = await response.json()
  return result.items ?? []
}

const localTime = (value) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: INDIA_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value))

export const matchEventsForDeletion = (events, args) => {
  const titleQuery = args.titleQuery?.toLocaleLowerCase('en')
  return events
    .filter((event) => {
      const startsAt = event.start?.dateTime
      if (args.time && (!startsAt || localTime(startsAt) !== args.time)) return false
      if (titleQuery && !(event.summary ?? '').toLocaleLowerCase('en').includes(titleQuery)) return false
      return true
    })
    .map((event) => ({
      googleEventId: event.id,
      title: event.summary ?? '(Untitled event)',
      start: event.start?.dateTime ?? event.start?.date ?? null,
      end: event.end?.dateTime ?? event.end?.date ?? null,
      location: event.location ?? null,
    }))
}

export const buildReschedulePreview = (event, args) => {
  const oldStart = new Date(event.start).getTime()
  const oldEnd = new Date(event.end).getTime()
  const newStart = new Date(args.newStart)
  const newEnd = args.newEnd
    ? new Date(args.newEnd)
    : new Date(newStart.getTime() + (oldEnd - oldStart))
  if (!Number.isFinite(oldStart) || !Number.isFinite(oldEnd) || oldEnd <= oldStart) {
    throw new Error('CALENDAR_EVENT_TIME_INVALID')
  }
  if (newEnd <= newStart) throw new Error('INVALID_AI_TOOL_ARGUMENTS')
  return {
    googleEventId: event.googleEventId,
    title: event.title,
    oldStart: event.start,
    oldEnd: event.end,
    newStart: newStart.toISOString(),
    newEnd: newEnd.toISOString(),
    timeZone: INDIA_TIME_ZONE,
  }
}

const listTasks = async (env, args) => {
  const clauses = []
  const values = []
  if (args.status !== 'all') { clauses.push('status = ?'); values.push(args.status) }
  if (args.due !== 'all') {
    const due = args.due === 'tomorrow' ? indiaDate(1) : indiaDate()
    clauses.push(args.due === 'overdue' ? 'due_date < ?' : 'due_date = ?')
    values.push(due)
  }
  const result = await env.ziaflow_db.prepare(
    `SELECT id, title, notes, status, due_date, priority, category
     FROM tasks ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
     ORDER BY due_date IS NULL, due_date, created_at DESC LIMIT 50`,
  ).bind(...values).all()
  return result.results.map((task) => ({ ...task, dueDate: task.due_date, due_date: undefined }))
}

const expenseSummary = async (env, args) => {
  const date = indiaDate()
  const range = args.period === 'today' ? dateRange(date) : monthRange(date.slice(0, 7))
  const category = args.category?.toLowerCase()
  const filter = category ? ' AND category = ?' : ''
  const bind = (statement) => category ? statement.bind(range.start, range.end, category) : statement.bind(range.start, range.end)
  const [total, categories] = await Promise.all([
    bind(env.ziaflow_db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(amount_minor), 0) AS total_minor FROM expenses WHERE spent_at >= ? AND spent_at < ?${filter}`)).first(),
    bind(env.ziaflow_db.prepare(`SELECT category, COUNT(*) AS count, SUM(amount_minor) AS total_minor FROM expenses WHERE spent_at >= ? AND spent_at < ?${filter} GROUP BY category ORDER BY total_minor DESC`)).all(),
  ])
  return {
    period: args.period, date: args.period === 'today' ? date : undefined,
    month: args.period === 'current-month' ? date.slice(0, 7) : undefined,
    currency: 'INR', count: total.count, total: total.total_minor / 100,
    categories: categories.results.map((row) => ({ category: row.category, count: row.count, total: row.total_minor / 100 })),
  }
}

const executeTool = async (env, call) => {
  const schema = toolSchemas[call.name]
  if (!schema) throw new Error('UNSUPPORTED_AI_TOOL')
  const parsed = schema.safeParse(call.args)
  if (!parsed.success) throw new Error('INVALID_AI_TOOL_ARGUMENTS')
  const args = parsed.data

  if (call.name === 'get_schedule') return { action: call.name, requiresConfirmation: false, result: await getSchedule(env, args.period) }
  if (call.name === 'list_tasks') return { action: call.name, requiresConfirmation: false, result: await listTasks(env, args) }
  if (call.name === 'get_expense_summary') return { action: call.name, requiresConfirmation: false, result: await expenseSummary(env, args) }
  if (call.name === 'delete_calendar_event') {
    const candidates = matchEventsForDeletion(await calendarEventsForDate(env, args.date), args)
    if (candidates.length === 0) {
      return { action: call.name, requiresConfirmation: false, result: { found: false, message: 'No matching Calendar event was found.' } }
    }
    if (candidates.length > 1) {
      return { action: call.name, requiresConfirmation: false, needsClarification: true, result: { found: true, candidates } }
    }
    const event = candidates[0]
    const pending = await prepareAction(env, 'calendar.delete_event', event, `Delete "${event.title}" from your Google Calendar?`)
    return {
      action: call.name,
      requiresConfirmation: true,
      pending,
      confirmEndpoint: `/api/assistant/actions/${pending.actionId}/confirm`,
      rejectEndpoint: `/api/assistant/actions/${pending.actionId}/reject`,
    }
  }
  if (call.name === 'reschedule_calendar_event') {
    const candidates = matchEventsForDeletion(await calendarEventsForDate(env, args.date), args)
    if (candidates.length === 0) {
      return { action: call.name, requiresConfirmation: false, result: { found: false, message: 'No matching Calendar event was found.' } }
    }
    if (candidates.length > 1) {
      return { action: call.name, requiresConfirmation: false, needsClarification: true, result: { found: true, candidates } }
    }
    const change = buildReschedulePreview(candidates[0], args)
    const pending = await prepareAction(
      env,
      'calendar.reschedule_event',
      change,
      `Move "${change.title}" from ${change.oldStart} to ${change.newStart}?`,
    )
    return {
      action: call.name,
      requiresConfirmation: true,
      pending,
      confirmEndpoint: `/api/assistant/actions/${pending.actionId}/confirm`,
      rejectEndpoint: `/api/assistant/actions/${pending.actionId}/reject`,
    }
  }
  if (call.name === 'create_task') {
    const task = { id: crypto.randomUUID(), ...args, notes: args.notes ?? null, dueDate: args.dueDate ?? null, category: args.category?.toLowerCase() ?? null }
    const pending = await prepareAction(env, 'task.create', task, `Create task “${task.title}”${task.dueDate ? ` due ${task.dueDate}` : ''}?`)
    return { action: call.name, requiresConfirmation: true, pending, confirmEndpoint: `/api/tasks/confirm/${pending.actionId}`, rejectEndpoint: `/api/tasks/reject/${pending.actionId}` }
  }
  if (call.name === 'create_calendar_event') {
    const event = { googleEventId: crypto.randomUUID().replaceAll('-', ''), ...args, timeZone: INDIA_TIME_ZONE, description: args.description ?? null, location: args.location ?? null, start: new Date(args.start).toISOString(), end: new Date(args.end).toISOString(), conferenceRequestId: args.createMeet ? crypto.randomUUID() : null }
    const pending = await prepareAction(env, 'calendar.create_event', event, `Create “${event.title}” on your Google Calendar?`)
    return { action: call.name, requiresConfirmation: true, pending, confirmEndpoint: `/api/calendar/events/confirm/${pending.actionId}`, rejectEndpoint: `/api/calendar/events/reject/${pending.actionId}` }
  }
  const expense = {
    id: crypto.randomUUID(), amountMinor: Math.round(args.amount * 100),
    currency: args.currency.toUpperCase(), category: args.category.toLowerCase(),
    note: args.note ?? null, spentAt: args.spentAt ? new Date(args.spentAt).toISOString() : new Date().toISOString(),
  }
  const pending = await prepareAction(env, 'expense.create', expense, `Record ${expense.currency} ${(expense.amountMinor / 100).toFixed(2)} for ${expense.category}?`)
  return { action: call.name, requiresConfirmation: true, pending, confirmEndpoint: `/api/assistant/actions/${pending.actionId}/confirm`, rejectEndpoint: `/api/assistant/actions/${pending.actionId}/reject` }
}

export const assistant = new Hono()

assistant.post('/command', async (context) => {
  if (!context.env.NVIDIA_API_KEY) return context.json({ error: { code: 'AI_NOT_CONFIGURED', message: 'The AI provider is not configured.' } }, 503)
  let body
  try { body = await context.req.json() } catch { return context.json({ error: { code: 'INVALID_JSON', message: 'Send a valid JSON request body.' } }, 400) }
  const parsed = commandInput.safeParse(body)
  if (!parsed.success) return context.json({ error: { code: 'VALIDATION_ERROR', message: 'Message must contain between 1 and 2000 characters.' } }, 400)
  try {
    const call = await callNvidia(context.env, parsed.data.message, new Date())
    const execution = await executeTool(context.env, call)
    return context.json({ data: { message: parsed.data.message, model: call.model, ...execution } })
  } catch (error) {
    const provider =
      error.message.startsWith('NVIDIA_') ||
      error.message.startsWith('INVALID_AI_') ||
      error.message.startsWith('UNSUPPORTED_AI_')
    console.error(JSON.stringify({ level: 'error', message: error.message, requestId: context.res.headers.get('x-request-id') }))
    return context.json({ error: { code: provider ? 'AI_PROVIDER_ERROR' : 'AI_COMMAND_FAILED', message: provider ? 'The AI model could not interpret the command.' : 'The command could not be completed.' } }, provider ? 502 : 500)
  }
})

const getAssistantAction = (env, id) => env.ziaflow_db.prepare(
  `SELECT id, action_type, payload_json, status, expires_at FROM pending_actions
   WHERE id = ? AND action_type IN ('expense.create', 'calendar.delete_event', 'calendar.reschedule_event')`,
).bind(id).first()

assistant.post('/actions/:actionId/confirm', async (context) => {
  const action = await getAssistantAction(context.env, context.req.param('actionId'))
  if (!action) return context.json({ error: { code: 'ACTION_NOT_FOUND', message: 'The action does not exist.' } }, 404)
  if (action.status === 'approved') return context.json({ data: { status: 'approved', alreadyConfirmed: true } })
  if (action.status !== 'pending' || action.expires_at <= new Date().toISOString()) return context.json({ error: { code: 'ACTION_NOT_AVAILABLE', message: 'This action is no longer available.' } }, 409)
  if (action.action_type === 'calendar.reschedule_event') {
    const change = JSON.parse(action.payload_json)
    const token = await getGoogleAccessToken(context.env)
    if (token.error) return context.json({ error: token.error }, token.error.status)
    const eventUrl = `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(change.googleEventId)}`
    const currentResponse = await fetch(eventUrl, {
      headers: { authorization: `Bearer ${token.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!currentResponse.ok) {
      return context.json({ error: { code: 'GOOGLE_EVENT_NOT_FOUND', message: 'The Calendar event could not be retrieved.' } }, currentResponse.status === 404 ? 404 : 502)
    }
    const currentEvent = await currentResponse.json()
    const updateUrl = `${eventUrl}?conferenceDataVersion=1&sendUpdates=all`
    const updateResponse = await fetch(updateUrl, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token.accessToken}`,
        'content-type': 'application/json',
        ...(currentEvent.etag ? { 'if-match': currentEvent.etag } : {}),
      },
      body: JSON.stringify({
        start: { dateTime: change.newStart, timeZone: change.timeZone },
        end: { dateTime: change.newEnd, timeZone: change.timeZone },
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (updateResponse.status === 412) {
      return context.json({ error: { code: 'EVENT_CHANGED', message: 'The event changed after confirmation was prepared. Please try again.' } }, 409)
    }
    if (!updateResponse.ok) {
      return context.json({ error: { code: 'GOOGLE_EVENT_UPDATE_FAILED', message: 'Google Calendar could not reschedule the event.' } }, 502)
    }
    const updated = await updateResponse.json()
    const now = new Date().toISOString()
    await context.env.ziaflow_db.batch([
      context.env.ziaflow_db.prepare(`UPDATE pending_actions SET status = 'approved', resolved_at = ? WHERE id = ? AND status = 'pending'`).bind(now, action.id),
      context.env.ziaflow_db.prepare(`INSERT INTO activity_log (id, action_type, status, metadata_json, created_at) VALUES (?, 'calendar.reschedule_event', 'approved', ?, ?)`).bind(crypto.randomUUID(), JSON.stringify({ actionId: action.id, googleEventId: change.googleEventId, oldStart: change.oldStart, newStart: change.newStart }), now),
    ])
    return context.json({
      data: {
        status: 'approved',
        alreadyConfirmed: false,
        event: {
          id: updated.id,
          title: updated.summary ?? change.title,
          start: updated.start?.dateTime ?? updated.start?.date ?? change.newStart,
          end: updated.end?.dateTime ?? updated.end?.date ?? change.newEnd,
          link: updated.htmlLink ?? null,
          meetLink: updated.hangoutLink ?? updated.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === 'video')?.uri ?? null,
        },
      },
    })
  }
  if (action.action_type === 'calendar.delete_event') {
    const event = JSON.parse(action.payload_json)
    const token = await getGoogleAccessToken(context.env)
    if (token.error) return context.json({ error: token.error }, token.error.status)
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(event.googleEventId)}`,
      {
        method: 'DELETE',
        headers: { authorization: `Bearer ${token.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      },
    )
    if (!response.ok && response.status !== 404) {
      return context.json({ error: { code: 'GOOGLE_EVENT_DELETION_FAILED', message: 'Google Calendar could not delete the event.' } }, 502)
    }
    const now = new Date().toISOString()
    await context.env.ziaflow_db.batch([
      context.env.ziaflow_db.prepare(`UPDATE pending_actions SET status = 'approved', resolved_at = ? WHERE id = ? AND status = 'pending'`).bind(now, action.id),
      context.env.ziaflow_db.prepare(`INSERT INTO activity_log (id, action_type, status, metadata_json, created_at) VALUES (?, 'calendar.delete_event', 'approved', ?, ?)`).bind(crypto.randomUUID(), JSON.stringify({ actionId: action.id, googleEventId: event.googleEventId }), now),
    ])
    return context.json({ data: { status: 'approved', alreadyConfirmed: response.status === 404, deletedEvent: event } })
  }
  const expense = JSON.parse(action.payload_json)
  const now = new Date().toISOString()
  await context.env.ziaflow_db.batch([
    context.env.ziaflow_db.prepare(`INSERT OR IGNORE INTO expenses (id, amount_minor, currency, category, note, spent_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(expense.id, expense.amountMinor, expense.currency, expense.category, expense.note, expense.spentAt, now),
    context.env.ziaflow_db.prepare(`UPDATE pending_actions SET status = 'approved', resolved_at = ? WHERE id = ? AND status = 'pending'`).bind(now, action.id),
    context.env.ziaflow_db.prepare(`INSERT INTO activity_log (id, action_type, status, metadata_json, created_at) VALUES (?, 'expense.create', 'approved', ?, ?)`).bind(crypto.randomUUID(), JSON.stringify({ actionId: action.id, expenseId: expense.id }), now),
  ])
  return context.json({ data: { status: 'approved', alreadyConfirmed: false, expense: { ...expense, amount: expense.amountMinor / 100 } } })
})

assistant.post('/actions/:actionId/reject', async (context) => {
  const action = await getAssistantAction(context.env, context.req.param('actionId'))
  if (!action) return context.json({ error: { code: 'ACTION_NOT_FOUND', message: 'The action does not exist.' } }, 404)
  if (action.status === 'approved') return context.json({ error: { code: 'ACTION_ALREADY_APPROVED', message: 'The action was already approved.' } }, 409)
  if (action.status === 'rejected') return context.json({ data: { status: 'rejected', alreadyRejected: true } })
  const now = new Date().toISOString()
  await context.env.ziaflow_db.prepare(`UPDATE pending_actions SET status = 'rejected', resolved_at = ? WHERE id = ? AND status = 'pending'`).bind(now, action.id).run()
  return context.json({ data: { status: 'rejected', alreadyRejected: false } })
})
