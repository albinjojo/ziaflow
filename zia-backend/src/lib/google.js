import { decryptSecret } from './crypto.js'

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'

export const getGoogleAccessToken = async (env) => {
  const connection = await env.ziaflow_db
    .prepare(
      `SELECT refresh_token_ciphertext, refresh_token_iv
       FROM google_connections
       WHERE id = 'primary'`,
    )
    .first()

  if (!connection) {
    return {
      error: {
        status: 409,
        code: 'GOOGLE_CALENDAR_NOT_CONNECTED',
        message: 'Connect Google Calendar before requesting events.',
      },
    }
  }

  let refreshToken
  try {
    refreshToken = await decryptSecret(
      connection.refresh_token_ciphertext,
      connection.refresh_token_iv,
      env.TOKEN_ENCRYPTION_KEY,
    )
  } catch {
    return {
      error: {
        status: 500,
        code: 'GOOGLE_TOKEN_DECRYPTION_FAILED',
        message: 'The saved Google connection could not be decrypted.',
      },
    }
  }

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(10_000),
  })
  const body = await response.json()

  if (!response.ok || !body.access_token) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Google access token refresh failed.',
        status: response.status,
        googleError: body.error,
      }),
    )
    return {
      error: {
        status: response.status === 400 ? 401 : 502,
        code: 'GOOGLE_TOKEN_REFRESH_FAILED',
        message: 'Google Calendar authorization must be renewed.',
      },
    }
  }

  return { accessToken: body.access_token }
}
