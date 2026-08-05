import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'
import { encryptSecret } from '../src/lib/crypto.js'

const ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

class ActionStatement {
  constructor(database, sql) {
    this.database = database
    this.sql = sql
    this.values = []
  }

  bind(...values) {
    this.values = values
    return this
  }

  async first() {
    if (this.sql.includes('FROM google_connections')) {
      return this.database.googleConnection
    }
    if (this.sql.includes('FROM pending_actions')) {
      return this.database.actions.get(this.values[0]) ?? null
    }
    return null
  }

  async run() {
    if (this.sql.includes('INSERT INTO pending_actions')) {
      const [id, payloadJson, expiresAt, createdAt] = this.values
      this.database.actions.set(id, {
        id,
        payload_json: payloadJson,
        status: 'pending',
        expires_at: expiresAt,
        created_at: createdAt,
      })
    }

    if (this.sql.includes('UPDATE pending_actions')) {
      const [resolvedAt, id] = this.values
      const action = this.database.actions.get(id)
      if (action?.status === 'pending') {
        action.resolved_at = resolvedAt
        if (this.sql.includes("status = 'approved'")) action.status = 'approved'
        if (this.sql.includes("status = 'rejected'")) action.status = 'rejected'
        if (this.sql.includes("status = 'expired'")) action.status = 'expired'
      }
    }

    return { success: true, meta: { changes: 1 } }
  }
}

class ActionD1 {
  actions = new Map()

  constructor(googleConnection) {
    this.googleConnection = googleConnection
  }

  prepare(sql) {
    return new ActionStatement(this, sql)
  }

  async batch(statements) {
    return Promise.all(statements.map((statement) => statement.run()))
  }
}

const createEnv = async () => {
  const token = await encryptSecret('google-refresh-token', ENCRYPTION_KEY)
  return {
    API_ACCESS_TOKEN: 'test-access-token',
    GOOGLE_CLIENT_ID: 'google-client-id',
    GOOGLE_CLIENT_SECRET: 'google-client-secret',
    TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
    ziaflow_db: new ActionD1({
      refresh_token_ciphertext: token.ciphertext,
      refresh_token_iv: token.iv,
    }),
  }
}

const request = (path, env, init = {}) =>
  createApp().request(
    path,
    {
      ...init,
      headers: {
        authorization: `Bearer ${env.API_ACCESS_TOKEN}`,
        ...init.headers,
      },
    },
    env,
  )

const prepareEvent = async (env, overrides = {}) => {
  const response = await request('/api/calendar/events/prepare', env, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Project meeting',
      start: '2026-08-06T15:00:00+05:30',
      end: '2026-08-06T16:00:00+05:30',
      location: 'Online',
      ...overrides,
    }),
  })
  return { response, body: await response.json() }
}

test('preparing a calendar event only creates an expiring pending action', async () => {
  const env = await createEnv()
  const { response, body } = await prepareEvent(env)

  assert.equal(response.status, 201)
  assert.equal(body.data.status, 'pending')
  assert.equal(body.data.event.title, 'Project meeting')
  assert.match(body.data.confirmation, /Create “Project meeting”/)
  assert.equal(env.ziaflow_db.actions.size, 1)
})

test('confirming a pending action creates the Google event once', async (testing) => {
  const env = await createEnv()
  const prepared = await prepareEvent(env, { createMeet: true })
  const actionId = prepared.body.data.actionId

  const originalFetch = globalThis.fetch
  testing.after(() => {
    globalThis.fetch = originalFetch
  })
  let calls = 0
  globalThis.fetch = async (input, init) => {
    calls += 1
    if (calls === 1) {
      assert.equal(input, 'https://oauth2.googleapis.com/token')
      return Response.json({ access_token: 'fresh-access-token' })
    }

    const url = new URL(input)
    assert.equal(
      url.origin + url.pathname,
      'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    )
    assert.equal(url.searchParams.get('conferenceDataVersion'), '1')
    const event = JSON.parse(init.body)
    assert.match(event.id, /^[a-v0-9]{32}$/)
    assert.equal(event.summary, 'Project meeting')
    assert.equal(event.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet')
    assert.ok(event.conferenceData.createRequest.requestId)
    return Response.json({
      ...event,
      status: 'confirmed',
      htmlLink: 'https://calendar.google.com/event?eid=created',
      hangoutLink: 'https://meet.google.com/abc-defg-hij',
    })
  }

  const response = await request(
    `/api/calendar/events/confirm/${actionId}`,
    env,
    { method: 'POST' },
  )
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.data.status, 'approved')
  assert.equal(body.data.event.title, 'Project meeting')
  assert.equal(body.data.event.meetLink, 'https://meet.google.com/abc-defg-hij')
  assert.equal(env.ziaflow_db.actions.get(actionId).status, 'approved')

  const repeated = await request(
    `/api/calendar/events/confirm/${actionId}`,
    env,
    { method: 'POST' },
  )
  const repeatedBody = await repeated.json()
  assert.equal(repeated.status, 200)
  assert.equal(repeatedBody.data.alreadyConfirmed, true)
  assert.equal(calls, 2)
})

test('rejecting a pending action never contacts Google', async () => {
  const env = await createEnv()
  const prepared = await prepareEvent(env)
  const actionId = prepared.body.data.actionId

  const response = await request(
    `/api/calendar/events/reject/${actionId}`,
    env,
    { method: 'POST' },
  )
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.data.status, 'rejected')
  assert.equal(env.ziaflow_db.actions.get(actionId).status, 'rejected')
})

test('prepare rejects an event whose end is before its start', async () => {
  const env = await createEnv()
  const response = await request('/api/calendar/events/prepare', env, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Invalid meeting',
      start: '2026-08-06T16:00:00+05:30',
      end: '2026-08-06T15:00:00+05:30',
    }),
  })
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.equal(body.error.code, 'VALIDATION_ERROR')
})
