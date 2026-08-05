import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'

class TaskStatement {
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
    if (this.sql.includes('FROM pending_actions')) {
      return this.database.actions.get(this.values[0]) ?? null
    }
    if (this.sql.includes('FROM tasks')) {
      return this.database.tasks.get(this.values[0]) ?? null
    }
    return null
  }

  async all() {
    let rows = [...this.database.tasks.values()]
    let valueIndex = 0
    if (this.sql.includes('status = ?')) {
      rows = rows.filter((task) => task.status === this.values[valueIndex++])
    }
    if (this.sql.includes('due_date = ?')) {
      rows = rows.filter((task) => task.due_date === this.values[valueIndex++])
    }
    if (this.sql.includes('due_date < ?')) {
      rows = rows.filter((task) => task.due_date < this.values[valueIndex++])
    }
    if (this.sql.includes('category = ?')) {
      rows = rows.filter((task) => task.category === this.values[valueIndex++])
    }
    const limit = this.values.at(-1)
    return { results: rows.slice(0, limit) }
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

    if (this.sql.includes('INSERT OR IGNORE INTO tasks')) {
      const [id, title, notes, dueDate, priority, category, createdAt, updatedAt] =
        this.values
      if (!this.database.tasks.has(id)) {
        this.database.tasks.set(id, {
          id,
          title,
          notes,
          status: 'open',
          due_date: dueDate,
          priority,
          category,
          created_at: createdAt,
          updated_at: updatedAt,
          completed_at: null,
        })
      }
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

    if (this.sql.includes('UPDATE tasks')) {
      const [completedAt, updatedAt, id] = this.values
      const task = this.database.tasks.get(id)
      if (task?.status === 'open') {
        task.status = 'completed'
        task.completed_at = completedAt
        task.updated_at = updatedAt
      }
    }

    return { success: true, meta: { changes: 1 } }
  }
}

class TaskD1 {
  actions = new Map()
  tasks = new Map()

  prepare(sql) {
    return new TaskStatement(this, sql)
  }

  async batch(statements) {
    return Promise.all(statements.map((statement) => statement.run()))
  }
}

const createEnv = () => ({
  API_ACCESS_TOKEN: 'test-access-token',
  ziaflow_db: new TaskD1(),
})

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

const prepareTask = async (env) => {
  const response = await request('/api/tasks/prepare', env, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Buy groceries',
      dueDate: '2026-08-06',
      priority: 'high',
      category: ' Personal ',
    }),
  })
  return { response, body: await response.json() }
}

test('task preparation creates only a pending action', async () => {
  const env = createEnv()
  const prepared = await prepareTask(env)

  assert.equal(prepared.response.status, 201)
  assert.equal(prepared.body.data.status, 'pending')
  assert.equal(prepared.body.data.task.category, 'personal')
  assert.equal(env.ziaflow_db.tasks.size, 0)
  assert.equal(env.ziaflow_db.actions.size, 1)
})

test('confirming a task creates one open D1 task idempotently', async () => {
  const env = createEnv()
  const prepared = await prepareTask(env)
  const actionId = prepared.body.data.actionId

  const response = await request(`/api/tasks/confirm/${actionId}`, env, {
    method: 'POST',
  })
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.data.status, 'approved')
  assert.equal(body.data.task.status, 'open')
  assert.equal(env.ziaflow_db.tasks.size, 1)

  const repeated = await request(`/api/tasks/confirm/${actionId}`, env, {
    method: 'POST',
  })
  const repeatedBody = await repeated.json()
  assert.equal(repeatedBody.data.alreadyConfirmed, true)
  assert.equal(env.ziaflow_db.tasks.size, 1)
})

test('open tasks can be listed and completed', async () => {
  const env = createEnv()
  const prepared = await prepareTask(env)
  await request(`/api/tasks/confirm/${prepared.body.data.actionId}`, env, {
    method: 'POST',
  })

  const listResponse = await request('/api/tasks?status=open', env)
  const list = await listResponse.json()
  assert.equal(listResponse.status, 200)
  assert.equal(list.data.length, 1)
  assert.equal(list.data[0].title, 'Buy groceries')

  const completeResponse = await request(
    `/api/tasks/${list.data[0].id}/complete`,
    env,
    { method: 'POST' },
  )
  const completed = await completeResponse.json()
  assert.equal(completeResponse.status, 200)
  assert.equal(completed.data.status, 'completed')

  const openResponse = await request('/api/tasks?status=open', env)
  const open = await openResponse.json()
  assert.equal(open.data.length, 0)
})

test('rejecting a task proposal does not create a task', async () => {
  const env = createEnv()
  const prepared = await prepareTask(env)
  const response = await request(
    `/api/tasks/reject/${prepared.body.data.actionId}`,
    env,
    { method: 'POST' },
  )
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.data.status, 'rejected')
  assert.equal(env.ziaflow_db.tasks.size, 0)
})
