import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'

class FakeGoogleStatement {
  constructor(database, sql) {
    this.database = database
    this.sql = sql
    this.values = []
  }

  bind(...values) {
    this.values = values
    return this
  }

  async run() {
    if (this.sql.includes('INSERT INTO google_connections')) {
      const [ciphertext, iv, scope, connectedAt, updatedAt] = this.values
      this.database.connection = {
        scope,
        connected_at: connectedAt,
        updated_at: updatedAt,
      }
      this.database.encryptedToken = { ciphertext, iv }
    }
    return { success: true }
  }

  async first() {
    return this.database.connection
  }
}

class FakeGoogleD1 {
  connection = null
  encryptedToken = null

  prepare(sql) {
    return new FakeGoogleStatement(this, sql)
  }
}

const createEnv = () => ({
  API_ACCESS_TOKEN: 'test-access-token',
  FRONTEND_ORIGIN: 'http://localhost:5173',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-client-secret',
  GOOGLE_REDIRECT_URI:
    'https://ziaflow-api.example/api/auth/google/callback',
  OAUTH_STATE_SECRET: 'oauth-state-secret-with-enough-entropy',
  TOKEN_ENCRYPTION_KEY:
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  ziaflow_db: new FakeGoogleD1(),
})

const authorizedRequest = (path, env, init = {}) =>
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

test('Google connection start requires API authentication', async () => {
  const response = await createApp().request('/api/auth/google', {}, createEnv())
  assert.equal(response.status, 401)
})

test('Google connection start returns a secure offline authorization URL', async () => {
  const env = createEnv()
  const response = await authorizedRequest('/api/auth/google', env)
  const body = await response.json()
  const authorizationUrl = new URL(body.data.authorizationUrl)

  assert.equal(response.status, 200)
  assert.equal(authorizationUrl.origin, 'https://accounts.google.com')
  assert.equal(authorizationUrl.searchParams.get('client_id'), env.GOOGLE_CLIENT_ID)
  assert.equal(
    authorizationUrl.searchParams.get('redirect_uri'),
    env.GOOGLE_REDIRECT_URI,
  )
  assert.equal(authorizationUrl.searchParams.get('access_type'), 'offline')
  assert.equal(authorizationUrl.searchParams.get('prompt'), 'consent')
  assert.deepEqual(
    new Set(authorizationUrl.searchParams.get('scope').split(' ')),
    new Set([
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/drive.file',
    ]),
  )
  assert.ok(authorizationUrl.searchParams.get('state'))
})

test('Google callback encrypts and stores the refresh token', async (testing) => {
  const env = createEnv()
  const startResponse = await authorizedRequest('/api/auth/google', env)
  const startBody = await startResponse.json()
  const state = new URL(startBody.data.authorizationUrl).searchParams.get('state')

  const originalFetch = globalThis.fetch
  testing.after(() => {
    globalThis.fetch = originalFetch
  })
  globalThis.fetch = async (_url, init) => {
    assert.equal(init.method, 'POST')
    assert.equal(init.body.get('code'), 'authorization-code')
    assert.equal(init.body.get('client_secret'), env.GOOGLE_CLIENT_SECRET)
    return Response.json({
      access_token: 'short-lived-access-token',
      refresh_token: 'private-google-refresh-token',
      scope:
        'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.file',
      token_type: 'Bearer',
      expires_in: 3600,
    })
  }

  const callbackResponse = await createApp().request(
    `/api/auth/google/callback?code=authorization-code&state=${encodeURIComponent(state)}`,
    {},
    env,
  )

  assert.equal(callbackResponse.status, 200)
  assert.ok(env.ziaflow_db.encryptedToken.ciphertext)
  assert.ok(env.ziaflow_db.encryptedToken.iv)
  assert.notEqual(
    env.ziaflow_db.encryptedToken.ciphertext,
    'private-google-refresh-token',
  )
})

test('Google callback rejects a forged OAuth state', async () => {
  const env = createEnv()
  const response = await createApp().request(
    '/api/auth/google/callback?code=authorization-code&state=forged',
    {},
    env,
  )
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.equal(body.error.code, 'INVALID_OAUTH_CALLBACK')
})

test('Google connection status never returns stored token material', async () => {
  const env = createEnv()
  env.ziaflow_db.connection = {
    scope:
      'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.file',
    connected_at: '2026-08-05T00:00:00.000Z',
    updated_at: '2026-08-05T00:00:00.000Z',
  }

  const response = await authorizedRequest('/api/auth/google/status', env)
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.data.connected, true)
  assert.equal(body.data.calendarConnected, true)
  assert.equal(body.data.driveConnected, true)
  assert.equal(JSON.stringify(body).includes('token'), false)
})
