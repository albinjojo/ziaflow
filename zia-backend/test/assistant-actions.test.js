import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'
import { encryptSecret } from '../src/lib/crypto.js'

const ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

class Statement {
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
    if (this.sql.includes('FROM google_connections')) return this.database.connection
    if (this.sql.includes('FROM pending_actions')) return this.database.action
    return null
  }

  async run() {
    if (this.sql.includes('UPDATE pending_actions')) this.database.action.status = 'approved'
    return { success: true }
  }
}

class Database {
  constructor(connection, action) {
    this.connection = connection
    this.action = action
  }

  prepare(sql) {
    return new Statement(this, sql)
  }

  async batch(statements) {
    return Promise.all(statements.map((statement) => statement.run()))
  }
}

test('confirmed rescheduling patches only event times and preserves the Meet link', async (testing) => {
  const encrypted = await encryptSecret('refresh-token', ENCRYPTION_KEY)
  const action = {
    id: 'reschedule-action',
    action_type: 'calendar.reschedule_event',
    status: 'pending',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    payload_json: JSON.stringify({
      googleEventId: 'event-1',
      title: 'Project Meet',
      oldStart: '2026-08-06T17:00:00+05:30',
      oldEnd: '2026-08-06T18:00:00+05:30',
      newStart: '2026-08-06T13:30:00.000Z',
      newEnd: '2026-08-06T14:30:00.000Z',
      timeZone: 'Asia/Kolkata',
    }),
  }
  const database = new Database(
    { refresh_token_ciphertext: encrypted.ciphertext, refresh_token_iv: encrypted.iv },
    action,
  )

  const originalFetch = globalThis.fetch
  testing.after(() => { globalThis.fetch = originalFetch })
  let call = 0
  globalThis.fetch = async (input, init) => {
    call += 1
    if (call === 1) return Response.json({ access_token: 'google-access-token' })
    if (call === 2) {
      assert.equal(init.method, undefined)
      return Response.json({ id: 'event-1', etag: 'etag-1' })
    }
    const url = new URL(input)
    assert.equal(init.method, 'PATCH')
    assert.equal(init.headers['if-match'], 'etag-1')
    assert.equal(url.searchParams.get('conferenceDataVersion'), '1')
    assert.equal(url.searchParams.get('sendUpdates'), 'all')
    const update = JSON.parse(init.body)
    assert.deepEqual(Object.keys(update).sort(), ['end', 'start'])
    return Response.json({
      id: 'event-1',
      summary: 'Project Meet',
      start: update.start,
      end: update.end,
      hangoutLink: 'https://meet.google.com/abc-defg-hij',
    })
  }

  const response = await createApp().request(
    '/api/assistant/actions/reschedule-action/confirm',
    { method: 'POST', headers: { authorization: 'Bearer api-token' } },
    {
      API_ACCESS_TOKEN: 'api-token',
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
      ziaflow_db: database,
    },
  )
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.data.status, 'approved')
  assert.equal(body.data.event.meetLink, 'https://meet.google.com/abc-defg-hij')
  assert.equal(action.status, 'approved')
  assert.equal(call, 3)
})
