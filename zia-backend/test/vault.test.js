import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'
import { GoogleDriveError, normalizeVaultPath, sha256Hex } from '../src/lib/google-drive.js'

test('vault paths normalize Windows separators without losing the Markdown path', () => {
  assert.equal(normalizeVaultPath('02 People\\People.md'), '02 People/People.md')
})

test('vault paths reject traversal and non-Markdown files', () => {
  assert.throws(
    () => normalizeVaultPath('../secret.md'),
    (error) =>
      error instanceof GoogleDriveError && error.code === 'INVALID_VAULT_PATH',
  )
  assert.throws(
    () => normalizeVaultPath('02 People/People.txt'),
    (error) =>
      error instanceof GoogleDriveError && error.code === 'INVALID_VAULT_PATH',
  )
})

test('vault checksums are deterministic', async () => {
  assert.equal(
    await sha256Hex('# People\n'),
    'a035fd09ae38176ece1048bc2fe0490cab5f80775d52d7ed9f6a35a8e84dc2d1',
  )
})

test('vault endpoints require API authentication', async () => {
  const response = await createApp().request(
    '/api/vault/status',
    {},
    { API_ACCESS_TOKEN: 'test-token' },
  )
  const body = await response.json()

  assert.equal(response.status, 401)
  assert.equal(body.error.code, 'UNAUTHORIZED')
})

test('vault files allow browser PUT requests through CORS', async () => {
  const response = await createApp().request(
    '/api/vault/file',
    {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'PUT',
      },
    },
    {
      API_ACCESS_TOKEN: 'test-token',
      FRONTEND_ORIGIN: 'http://localhost:5173',
    },
  )

  assert.equal(response.status, 204)
  assert.match(response.headers.get('access-control-allow-methods'), /PUT/)
})

test('vault write validates Markdown paths before accessing Drive', async () => {
  const env = { API_ACCESS_TOKEN: 'test-token' }
  const response = await createApp().request(
    '/api/vault/file',
    {
      method: 'PUT',
      headers: {
        authorization: 'Bearer test-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ path: '../escape.md', content: '# Unsafe' }),
    },
    env,
  )
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.equal(body.error.code, 'INVALID_VAULT_PATH')
})
