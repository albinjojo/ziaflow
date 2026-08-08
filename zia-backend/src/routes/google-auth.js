import { Hono } from 'hono'

import {
  createOAuthState,
  encryptSecret,
  verifyOAuthState,
} from '../lib/crypto.js'

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/drive.file',
]

const missingConfiguration = (env) =>
  [
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GOOGLE_REDIRECT_URI',
    'OAUTH_STATE_SECRET',
    'TOKEN_ENCRYPTION_KEY',
  ].filter((name) => !env?.[name])

const configurationError = (context, missing) =>
  context.json(
    {
      error: {
        code: 'GOOGLE_AUTH_NOT_CONFIGURED',
        message: 'Google OAuth is not fully configured.',
        missing,
      },
    },
    503,
  )

export const googleAuth = new Hono()

googleAuth.get('/', async (context) => {
  const missing = missingConfiguration(context.env)
  if (missing.length) return configurationError(context, missing)

  const authorizationUrl = new URL(GOOGLE_AUTH_URL)
  authorizationUrl.search = new URLSearchParams({
    client_id: context.env.GOOGLE_CLIENT_ID,
    redirect_uri: context.env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: await createOAuthState(context.env.OAUTH_STATE_SECRET),
  }).toString()

  return context.json({ data: { authorizationUrl: authorizationUrl.toString() } })
})

googleAuth.get('/callback', async (context) => {
  const missing = missingConfiguration(context.env)
  if (missing.length) return configurationError(context, missing)

  const oauthError = context.req.query('error')
  if (oauthError) {
    return context.json(
      {
        error: {
          code: 'GOOGLE_AUTH_DENIED',
          message: 'Google access was not granted.',
        },
      },
      400,
    )
  }

  const code = context.req.query('code')
  const state = context.req.query('state')
  if (
    !code ||
    !state ||
    !(await verifyOAuthState(state, context.env.OAUTH_STATE_SECRET))
  ) {
    return context.json(
      {
        error: {
          code: 'INVALID_OAUTH_CALLBACK',
          message: 'The Google OAuth callback is missing or invalid.',
        },
      },
      400,
    )
  }

  const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: context.env.GOOGLE_CLIENT_ID,
      client_secret: context.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: context.env.GOOGLE_REDIRECT_URI,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(10_000),
  })

  if (!tokenResponse.ok) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Google token exchange failed.',
        status: tokenResponse.status,
      }),
    )
    return context.json(
      {
        error: {
          code: 'GOOGLE_TOKEN_EXCHANGE_FAILED',
          message: 'Google could not complete the connection.',
        },
      },
      502,
    )
  }

  const tokens = await tokenResponse.json()
  if (!tokens.refresh_token) {
    return context.json(
      {
        error: {
          code: 'GOOGLE_REFRESH_TOKEN_MISSING',
          message: 'Google did not provide offline access. Reconnect and grant access.',
        },
      },
      502,
    )
  }

  const encrypted = await encryptSecret(
    tokens.refresh_token,
    context.env.TOKEN_ENCRYPTION_KEY,
  )
  const now = new Date().toISOString()

  await context.env.ziaflow_db
    .prepare(
      `INSERT INTO google_connections
        (id, refresh_token_ciphertext, refresh_token_iv, scope, connected_at, updated_at)
       VALUES ('primary', ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         refresh_token_ciphertext = excluded.refresh_token_ciphertext,
         refresh_token_iv = excluded.refresh_token_iv,
         scope = excluded.scope,
         updated_at = excluded.updated_at`,
    )
    .bind(
      encrypted.ciphertext,
      encrypted.iv,
      tokens.scope ?? GOOGLE_SCOPES.join(' '),
      now,
      now,
    )
    .run()

  return context.html(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Ziaflow connected to Google</title></head>
  <body><h1>Google Calendar and Drive connected to Ziaflow.</h1><p>You can close this tab.</p></body>
</html>`)
})

googleAuth.get('/status', async (context) => {
  const connection = await context.env.ziaflow_db
    .prepare(
      `SELECT scope, connected_at, updated_at
       FROM google_connections
       WHERE id = 'primary'`,
    )
    .first()

  return context.json({
    data: connection
      ? {
          connected: true,
          scope: connection.scope,
          calendarConnected: connection.scope
            .split(' ')
            .includes('https://www.googleapis.com/auth/calendar.events'),
          driveConnected: connection.scope
            .split(' ')
            .includes('https://www.googleapis.com/auth/drive.file'),
          connectedAt: connection.connected_at,
          updatedAt: connection.updated_at,
        }
      : { connected: false },
  })
})
