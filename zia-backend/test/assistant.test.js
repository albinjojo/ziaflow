import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'
import {
  buildReschedulePreview,
  matchEventsForDeletion,
} from '../src/routes/assistant.js'

const auth = { authorization: 'Bearer test-token', 'content-type': 'application/json' }

class PendingActionDatabase {
  constructor() {
    this.actions = []
  }

  prepare(sql) {
    const database = this
    return {
      values: [],
      bind(...values) {
        this.values = values
        return this
      },
      async run() {
        if (sql.includes('INSERT INTO pending_actions')) {
          database.actions.push({ sql, values: this.values })
        }
        return { success: true }
      },
    }
  }
}

test('assistant requires an API access token', async () => {
  const response = await createApp().request('/api/assistant/command', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'What is on my schedule today?' }),
  }, { API_ACCESS_TOKEN: 'test-token' })

  assert.equal(response.status, 401)
})

test('assistant reports when the AI provider is not configured', async () => {
  const response = await createApp().request('/api/assistant/command', {
    method: 'POST', headers: auth, body: JSON.stringify({ message: 'List my tasks' }),
  }, { API_ACCESS_TOKEN: 'test-token' })

  assert.equal(response.status, 503)
  assert.equal((await response.json()).error.code, 'AI_NOT_CONFIGURED')
})

test('assistant uses NVIDIA tool calls and prepares writes without executing them', async () => {
  const originalFetch = globalThis.fetch
  const database = new PendingActionDatabase()
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://integrate.api.nvidia.com/v1/chat/completions')
    assert.equal(options.headers.authorization, 'Bearer nvidia-test-key')
    const request = JSON.parse(options.body)
    assert.equal(request.model, 'nvidia/llama-3.3-nemotron-super-49b-v1.5')
    assert.ok(
      request.tools.some((tool) => tool.function.name === 'delete_calendar_event'),
    )
    assert.ok(
      request.tools.some((tool) => tool.function.name === 'reschedule_calendar_event'),
    )
    return Response.json({
      model: request.model,
      choices: [{ message: { tool_calls: [{ function: {
        name: 'create_task',
        arguments: JSON.stringify({ title: 'Buy groceries', dueDate: '2026-08-06' }),
      } }] } }],
    })
  }

  try {
    const response = await createApp().request('/api/assistant/command', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ message: 'Buy groceries tomorrow' }),
    }, {
      API_ACCESS_TOKEN: 'test-token', NVIDIA_API_KEY: 'nvidia-test-key',
      NVIDIA_MODEL: 'nvidia/llama-3.3-nemotron-super-49b-v1.5', ziaflow_db: database,
    })
    const body = await response.json()

    assert.equal(response.status, 200)
    assert.equal(body.data.action, 'create_task')
    assert.equal(body.data.requiresConfirmation, true)
    assert.match(body.data.confirmEndpoint, /^\/api\/tasks\/confirm\//)
    assert.equal(database.actions.length, 1)
    assert.match(database.actions[0].sql, /pending_actions/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('calendar deletion matching uses India time and optional title words', () => {
  const events = [
    {
      id: 'meeting',
      summary: 'Attend college meeting',
      start: { dateTime: '2026-08-06T17:00:00+05:30' },
      end: { dateTime: '2026-08-06T18:00:00+05:30' },
    },
    {
      id: 'gym',
      summary: 'Gym',
      start: { dateTime: '2026-08-06T17:00:00+05:30' },
      end: { dateTime: '2026-08-06T18:00:00+05:30' },
    },
  ]

  assert.deepEqual(
    matchEventsForDeletion(events, { time: '17:00', titleQuery: 'college' }).map(
      (event) => event.googleEventId,
    ),
    ['meeting'],
  )
  assert.equal(matchEventsForDeletion(events, { time: '16:00' }).length, 0)
})

test('rescheduling preserves the original duration when no new end is supplied', () => {
  const preview = buildReschedulePreview(
    {
      googleEventId: 'meeting',
      title: 'College meeting',
      start: '2026-08-06T17:00:00+05:30',
      end: '2026-08-06T18:30:00+05:30',
    },
    { newStart: '2026-08-06T19:00:00+05:30' },
  )

  assert.equal(preview.newStart, '2026-08-06T13:30:00.000Z')
  assert.equal(preview.newEnd, '2026-08-06T15:00:00.000Z')
})
