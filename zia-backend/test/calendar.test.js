import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'
import { encryptSecret } from '../src/lib/crypto.js'
import { calendarPeriod } from '../src/routes/calendar.js'

const ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

class CalendarStatement {
  constructor(database) {
    this.database = database
  }

  bind() {
    return this
  }

  async first() {
    return this.database.connection
  }
}

class CalendarD1 {
  constructor(connection) {
    this.connection = connection
  }

  prepare() {
    return new CalendarStatement(this)
  }
}

const createEnv = (connection = null) => ({
  API_ACCESS_TOKEN: 'test-access-token',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-client-secret',
  TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
  ziaflow_db: new CalendarD1(connection),
})

const authorizedRequest = (path, env) =>
  createApp().request(
    path,
    { headers: { authorization: `Bearer ${env.API_ACCESS_TOKEN}` } },
    env,
  )

test('tomorrow afternoon uses 12:00 through 18:00 India time', () => {
  const range = calendarPeriod(
    'tomorrow-afternoon',
    new Date('2026-08-04T20:00:00.000Z'),
  )

  assert.equal(range.date, '2026-08-06')
  assert.equal(range.timeMin, '2026-08-06T06:30:00.000Z')
  assert.equal(range.timeMax, '2026-08-06T12:30:00.000Z')
})

test('calendar events require a connected Google account', async () => {
  const env = createEnv()
  const response = await authorizedRequest(
    '/api/calendar/events?period=tomorrow',
    env,
  )
  const body = await response.json()

  assert.equal(response.status, 409)
  assert.equal(body.error.code, 'GOOGLE_CALENDAR_NOT_CONNECTED')
})

test('calendar events refresh access and return normalized Google events', async (testing) => {
  const encrypted = await encryptSecret('google-refresh-token', ENCRYPTION_KEY)
  const env = createEnv({
    refresh_token_ciphertext: encrypted.ciphertext,
    refresh_token_iv: encrypted.iv,
  })

  const originalFetch = globalThis.fetch
  testing.after(() => {
    globalThis.fetch = originalFetch
  })

  let requestNumber = 0
  globalThis.fetch = async (input, init) => {
    requestNumber += 1
    if (requestNumber === 1) {
      assert.equal(input, 'https://oauth2.googleapis.com/token')
      assert.equal(init.body.get('refresh_token'), 'google-refresh-token')
      return Response.json({ access_token: 'fresh-access-token' })
    }

    const url = new URL(input)
    assert.equal(
      url.origin + url.pathname,
      'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    )
    assert.equal(url.searchParams.get('singleEvents'), 'true')
    assert.equal(url.searchParams.get('orderBy'), 'startTime')
    assert.equal(init.headers.authorization, 'Bearer fresh-access-token')

    return Response.json({
      items: [
        {
          id: 'event-1',
          summary: 'Project meeting',
          status: 'confirmed',
          location: 'Online',
          start: { dateTime: '2026-08-06T15:00:00+05:30' },
          end: { dateTime: '2026-08-06T16:00:00+05:30' },
          htmlLink: 'https://calendar.google.com/event?eid=event-1',
        },
      ],
    })
  }

  const response = await authorizedRequest(
    '/api/calendar/events?period=tomorrow-afternoon',
    env,
  )
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.data.length, 1)
  assert.equal(body.data[0].title, 'Project meeting')
  assert.equal(body.data[0].allDay, false)
  assert.equal(body.meta.period, 'tomorrow-afternoon')
  assert.equal(body.meta.count, 1)
})

test('calendar events reject unknown periods before calling Google', async () => {
  const response = await authorizedRequest(
    '/api/calendar/events?period=next-year',
    createEnv(),
  )
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.equal(body.error.code, 'VALIDATION_ERROR')
})
