import { Hono } from 'hono'
import { z } from 'zod'

import { getGoogleAccessToken } from '../lib/google.js'

const GOOGLE_CALENDAR_EVENTS_URL =
  'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const INDIA_TIME_ZONE = 'Asia/Kolkata'
const periodQuery = z.enum(['today', 'tomorrow', 'tomorrow-afternoon'])
const timeZone = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value }).format()
      return true
    } catch {
      return false
    }
  }, 'Use a valid IANA time zone such as Asia/Kolkata.')
const eventInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    start: z.iso.datetime({ offset: true }),
    end: z.iso.datetime({ offset: true }),
    timeZone: timeZone.default(INDIA_TIME_ZONE),
    description: z.string().trim().max(2000).optional(),
    location: z.string().trim().max(500).optional(),
    createMeet: z.boolean().default(false),
  })
  .superRefine((event, context) => {
    const start = new Date(event.start).getTime()
    const end = new Date(event.end).getTime()
    if (end <= start) {
      context.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'Event end must be after its start.',
      })
    }
    if (end - start > 24 * 60 * 60 * 1000) {
      context.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'A timed event cannot be longer than 24 hours.',
      })
    }
  })

const localDateParts = (now) => {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: INDIA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)

  return {
    year: Number(parts.find((part) => part.type === 'year').value),
    month: Number(parts.find((part) => part.type === 'month').value),
    day: Number(parts.find((part) => part.type === 'day').value),
  }
}

const localDateAtOffset = (now, days) => {
  const { year, month, day } = localDateParts(now)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-')
}

export const calendarPeriod = (period, now = new Date()) => {
  const tomorrow = period.startsWith('tomorrow')
  const date = localDateAtOffset(now, tomorrow ? 1 : 0)
  const startTime = period === 'tomorrow-afternoon' ? '12:00:00' : '00:00:00'
  const endTime = period === 'tomorrow-afternoon' ? '18:00:00' : '00:00:00'
  const endDate =
    period === 'tomorrow-afternoon' ? date : localDateAtOffset(now, tomorrow ? 2 : 1)

  return {
    period,
    date,
    timeZone: INDIA_TIME_ZONE,
    timeMin: new Date(`${date}T${startTime}+05:30`).toISOString(),
    timeMax: new Date(`${endDate}T${endTime}+05:30`).toISOString(),
  }
}

const toCalendarEvent = (event) => ({
  id: event.id,
  title: event.summary ?? '(Untitled event)',
  description: event.description ?? null,
  location: event.location ?? null,
  status: event.status,
  start: event.start?.dateTime ?? event.start?.date ?? null,
  end: event.end?.dateTime ?? event.end?.date ?? null,
  allDay: Boolean(event.start?.date),
  link: event.htmlLink ?? null,
  meetLink:
    event.hangoutLink ??
    event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === 'video')
      ?.uri ??
    null,
})

const eventPreview = (event) => ({
  title: event.title,
  start: event.start,
  end: event.end,
  timeZone: event.timeZone,
  description: event.description,
  location: event.location,
  createMeet: event.createMeet,
})

const confirmationMessage = (event) => {
  const format = (value) =>
    new Intl.DateTimeFormat('en-IN', {
      timeZone: event.timeZone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value))

  return `Create “${event.title}” from ${format(event.start)} to ${format(event.end)}?`
}

const getPendingCalendarAction = (database, actionId) =>
  database
    .prepare(
      `SELECT id, payload_json, status, expires_at, created_at
       FROM pending_actions
       WHERE id = ? AND action_type = 'calendar.create_event'`,
    )
    .bind(actionId)
    .first()

const expireAction = (database, actionId, now) =>
  database
    .prepare(
      `UPDATE pending_actions
       SET status = 'expired', resolved_at = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(now, actionId)
    .run()

const actionNotReady = async (context, action) => {
  if (!action) {
    return context.json(
      {
        error: {
          code: 'ACTION_NOT_FOUND',
          message: 'The calendar action does not exist.',
        },
      },
      404,
    )
  }

  if (action.status === 'rejected') {
    return context.json(
      {
        error: {
          code: 'ACTION_REJECTED',
          message: 'This calendar action was already rejected.',
        },
      },
      409,
    )
  }

  if (action.status === 'approved') return null

  if (action.status === 'expired' || action.expires_at <= new Date().toISOString()) {
    if (action.status === 'pending') {
      await expireAction(context.env.ziaflow_db, action.id, new Date().toISOString())
    }
    return context.json(
      {
        error: {
          code: 'ACTION_EXPIRED',
          message: 'This confirmation expired. Prepare the event again.',
        },
      },
      410,
    )
  }

  return null
}

export const calendar = new Hono()

calendar.get('/events', async (context) => {
  const parsedPeriod = periodQuery.safeParse(
    context.req.query('period') ?? 'tomorrow-afternoon',
  )
  if (!parsedPeriod.success) {
    return context.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Period must be today, tomorrow, or tomorrow-afternoon.',
        },
      },
      400,
    )
  }

  const token = await getGoogleAccessToken(context.env)
  if (token.error) {
    return context.json(
      {
        error: {
          code: token.error.code,
          message: token.error.message,
        },
      },
      token.error.status,
    )
  }

  const range = calendarPeriod(parsedPeriod.data)
  const requestUrl = new URL(GOOGLE_CALENDAR_EVENTS_URL)
  requestUrl.search = new URLSearchParams({
    timeMin: range.timeMin,
    timeMax: range.timeMax,
    timeZone: INDIA_TIME_ZONE,
    singleEvents: 'true',
    orderBy: 'startTime',
    showDeleted: 'false',
    maxResults: '50',
  }).toString()

  const response = await fetch(requestUrl, {
    headers: { authorization: `Bearer ${token.accessToken}` },
    signal: AbortSignal.timeout(10_000),
  })

  if (!response.ok) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Google Calendar events request failed.',
        status: response.status,
      }),
    )
    return context.json(
      {
        error: {
          code: 'GOOGLE_CALENDAR_REQUEST_FAILED',
          message: 'Google Calendar events could not be retrieved.',
        },
      },
      502,
    )
  }

  const result = await response.json()
  const events = (result.items ?? []).map(toCalendarEvent)

  return context.json({
    data: events,
    meta: {
      ...range,
      count: events.length,
    },
  })
})

calendar.post('/events/prepare', async (context) => {
  let body
  try {
    body = await context.req.json()
  } catch {
    return context.json(
      {
        error: {
          code: 'INVALID_JSON',
          message: 'Send a valid JSON request body.',
        },
      },
      400,
    )
  }

  const parsed = eventInput.safeParse(body)
  if (!parsed.success) {
    return context.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'The calendar event data is invalid.',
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
  const event = {
    googleEventId: crypto.randomUUID().replaceAll('-', ''),
    title: parsed.data.title,
    start: new Date(parsed.data.start).toISOString(),
    end: new Date(parsed.data.end).toISOString(),
    timeZone: parsed.data.timeZone,
    description: parsed.data.description || null,
    location: parsed.data.location || null,
    createMeet: parsed.data.createMeet,
    conferenceRequestId: parsed.data.createMeet ? crypto.randomUUID() : null,
  }

  await context.env.ziaflow_db
    .prepare(
      `INSERT INTO pending_actions
        (id, action_type, payload_json, status, expires_at, created_at)
       VALUES (?, 'calendar.create_event', ?, 'pending', ?, ?)`,
    )
    .bind(actionId, JSON.stringify(event), expiresAt, createdAt)
    .run()

  return context.json(
    {
      data: {
        actionId,
        status: 'pending',
        confirmation: confirmationMessage(event),
        event: eventPreview(event),
        expiresAt,
      },
    },
    201,
  )
})

calendar.post('/events/confirm/:actionId', async (context) => {
  const action = await getPendingCalendarAction(
    context.env.ziaflow_db,
    context.req.param('actionId'),
  )
  const unavailable = await actionNotReady(context, action)
  if (unavailable) return unavailable

  const event = JSON.parse(action.payload_json)
  if (action.status === 'approved') {
    return context.json({
      data: {
        actionId: action.id,
        status: 'approved',
        alreadyConfirmed: true,
        event: eventPreview(event),
      },
    })
  }

  const token = await getGoogleAccessToken(context.env)
  if (token.error) {
    return context.json(
      { error: { code: token.error.code, message: token.error.message } },
      token.error.status,
    )
  }

  const eventUrl = event.createMeet
    ? `${GOOGLE_CALENDAR_EVENTS_URL}?conferenceDataVersion=1`
    : GOOGLE_CALENDAR_EVENTS_URL
  const response = await fetch(eventUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token.accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      id: event.googleEventId,
      summary: event.title,
      description: event.description || undefined,
      location: event.location || undefined,
      start: { dateTime: event.start, timeZone: event.timeZone },
      end: { dateTime: event.end, timeZone: event.timeZone },
      conferenceData: event.createMeet
        ? {
            createRequest: {
              requestId: event.conferenceRequestId,
              conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
          }
        : undefined,
    }),
    signal: AbortSignal.timeout(10_000),
  })

  if (!response.ok && response.status !== 409) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Google Calendar event creation failed.',
        status: response.status,
        actionId: action.id,
      }),
    )
    return context.json(
      {
        error: {
          code: 'GOOGLE_EVENT_CREATION_FAILED',
          message: 'Google Calendar could not create the event.',
        },
      },
      502,
    )
  }

  const createdEvent = response.ok ? await response.json() : null
  const resolvedAt = new Date().toISOString()
  await context.env.ziaflow_db.batch([
    context.env.ziaflow_db
      .prepare(
        `UPDATE pending_actions
         SET status = 'approved', resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(resolvedAt, action.id),
    context.env.ziaflow_db
      .prepare(
        `INSERT INTO activity_log
          (id, action_type, status, metadata_json, created_at)
         VALUES (?, 'calendar.create_event', 'approved', ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        JSON.stringify({ actionId: action.id, googleEventId: event.googleEventId }),
        resolvedAt,
      ),
  ])

  return context.json({
    data: {
      actionId: action.id,
      status: 'approved',
      alreadyConfirmed: response.status === 409,
      event: createdEvent ? toCalendarEvent(createdEvent) : eventPreview(event),
    },
  })
})

calendar.post('/events/reject/:actionId', async (context) => {
  const action = await getPendingCalendarAction(
    context.env.ziaflow_db,
    context.req.param('actionId'),
  )

  if (!action) {
    return context.json(
      { error: { code: 'ACTION_NOT_FOUND', message: 'The calendar action does not exist.' } },
      404,
    )
  }
  if (action.status === 'approved') {
    return context.json(
      { error: { code: 'ACTION_ALREADY_APPROVED', message: 'The event was already created.' } },
      409,
    )
  }
  if (action.status === 'rejected') {
    return context.json({
      data: { actionId: action.id, status: 'rejected', alreadyRejected: true },
    })
  }

  const expired = await actionNotReady(context, action)
  if (expired) return expired

  const resolvedAt = new Date().toISOString()
  await context.env.ziaflow_db.batch([
    context.env.ziaflow_db
      .prepare(
        `UPDATE pending_actions
         SET status = 'rejected', resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(resolvedAt, action.id),
    context.env.ziaflow_db
      .prepare(
        `INSERT INTO activity_log
          (id, action_type, status, metadata_json, created_at)
         VALUES (?, 'calendar.create_event', 'rejected', ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        JSON.stringify({ actionId: action.id }),
        resolvedAt,
      ),
  ])

  return context.json({ data: { actionId: action.id, status: 'rejected' } })
})
