import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'

const env = {
  ENVIRONMENT: 'test',
  FRONTEND_ORIGIN: 'http://localhost:5173',
}

test('GET /api/health reports a healthy service', async () => {
  const response = await createApp().request('/api/health', {}, env)
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.service, 'ziaflow-api')
  assert.equal(body.environment, 'test')
  assert.match(body.timestamp, /^\d{4}-\d{2}-\d{2}T/)
})

test('unknown routes return a structured 404', async () => {
  const response = await createApp().request('/missing', {}, env)
  const body = await response.json()

  assert.equal(response.status, 404)
  assert.equal(body.error.code, 'NOT_FOUND')
})
