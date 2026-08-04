import assert from 'node:assert/strict'
import test from 'node:test'

import { createApp } from '../src/app.js'

class FakeStatement {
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
    if (this.sql.includes('INSERT INTO expenses')) {
      const [id, amountMinor, currency, category, note, spentAt, createdAt] =
        this.values
      this.database.expenses.push({
        id,
        amount_minor: amountMinor,
        currency,
        category,
        note,
        spent_at: spentAt,
        created_at: createdAt,
      })
    }

    return { success: true }
  }

  matchingExpenses() {
    const [start, end] = this.values
    const category = this.sql.includes('AND category = ?') ? this.values[2] : null
    return this.database.expenses.filter(
      (expense) =>
        expense.spent_at >= start &&
        expense.spent_at < end &&
        (!category || expense.category === category),
    )
  }

  async all() {
    if (this.sql.includes('GROUP BY category')) {
      const grouped = new Map()
      for (const expense of this.matchingExpenses()) {
        const current = grouped.get(expense.category) ?? {
          category: expense.category,
          count: 0,
          total_minor: 0,
        }
        current.count += 1
        current.total_minor += expense.amount_minor
        grouped.set(expense.category, current)
      }

      return {
        results: [...grouped.values()].sort(
          (a, b) => b.total_minor - a.total_minor,
        ),
      }
    }

    const hasCategory = this.sql.includes('AND category = ?')
    const category = hasCategory ? this.values[2] : undefined
    const limit = hasCategory ? this.values[3] : this.values[2]
    const results = this.matchingExpenses()
      .filter((expense) => !category || expense.category === category)
      .sort((a, b) => b.spent_at.localeCompare(a.spent_at))
      .slice(0, limit)

    return { results }
  }

  async first() {
    const matching = this.matchingExpenses()
    return {
      count: matching.length,
      total_minor: matching.reduce(
        (total, expense) => total + expense.amount_minor,
        0,
      ),
    }
  }
}

class FakeD1 {
  expenses = []

  prepare(sql) {
    return new FakeStatement(this, sql)
  }
}

const createEnv = () => ({
  ENVIRONMENT: 'test',
  FRONTEND_ORIGIN: 'http://localhost:5173',
  API_ACCESS_TOKEN: 'test-access-token',
  ziaflow_db: new FakeD1(),
})

const authorizedRequest = (path, init = {}, env = createEnv()) =>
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

test('expense routes reject requests without the private token', async () => {
  const response = await createApp().request('/api/expenses', {}, createEnv())
  const body = await response.json()

  assert.equal(response.status, 401)
  assert.equal(body.error.code, 'UNAUTHORIZED')
})

test('POST /api/expenses stores normalized expense data', async () => {
  const env = createEnv()
  const response = await authorizedRequest(
    '/api/expenses',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        amount: 20,
        category: ' Food ',
        note: 'Lunch',
        spentAt: '2026-08-05T08:00:00+05:30',
      }),
    },
    env,
  )
  const body = await response.json()

  assert.equal(response.status, 201)
  assert.equal(body.data.amount, 20)
  assert.equal(body.data.amountMinor, 2000)
  assert.equal(body.data.currency, 'INR')
  assert.equal(body.data.category, 'food')
  assert.equal(env.ziaflow_db.expenses.length, 1)
})

test('POST /api/expenses rejects invalid amounts', async () => {
  const response = await authorizedRequest('/api/expenses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ amount: -20, category: 'food' }),
  })
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.equal(body.error.code, 'VALIDATION_ERROR')
})

test('GET expense list and summary use the requested Indian month', async () => {
  const env = createEnv()
  env.ziaflow_db.expenses.push(
    {
      id: 'one',
      amount_minor: 2000,
      currency: 'INR',
      category: 'food',
      note: null,
      spent_at: '2026-08-05T02:30:00.000Z',
      created_at: '2026-08-05T02:30:00.000Z',
    },
    {
      id: 'two',
      amount_minor: 5000,
      currency: 'INR',
      category: 'travel',
      note: 'Bus',
      spent_at: '2026-08-06T02:30:00.000Z',
      created_at: '2026-08-06T02:30:00.000Z',
    },
  )

  const listResponse = await authorizedRequest(
    '/api/expenses?month=2026-08',
    {},
    env,
  )
  const list = await listResponse.json()
  const summaryResponse = await authorizedRequest(
    '/api/expenses/summary?month=2026-08',
    {},
    env,
  )
  const summary = await summaryResponse.json()

  assert.equal(listResponse.status, 200)
  assert.equal(list.data.length, 2)
  assert.equal(summaryResponse.status, 200)
  assert.equal(summary.data.total, 70)
  assert.equal(summary.data.count, 2)
  assert.equal(summary.data.categories.length, 2)
})

test('daily summary totals one Indian calendar day and filters category', async () => {
  const env = createEnv()
  env.ziaflow_db.expenses.push(
    {
      id: 'food-morning',
      amount_minor: 2000,
      currency: 'INR',
      category: 'food',
      note: 'Breakfast',
      spent_at: '2026-08-05T02:30:00.000Z',
      created_at: '2026-08-05T02:30:00.000Z',
    },
    {
      id: 'travel-evening',
      amount_minor: 5000,
      currency: 'INR',
      category: 'travel',
      note: 'Bus',
      spent_at: '2026-08-05T15:30:00.000Z',
      created_at: '2026-08-05T15:30:00.000Z',
    },
    {
      id: 'next-day',
      amount_minor: 9000,
      currency: 'INR',
      category: 'food',
      note: 'Not today',
      spent_at: '2026-08-05T18:30:00.000Z',
      created_at: '2026-08-05T18:30:00.000Z',
    },
  )

  const response = await authorizedRequest(
    '/api/expenses/summary?date=2026-08-05&category=food',
    {},
    env,
  )
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.data.period, 'day')
  assert.equal(body.data.date, '2026-08-05')
  assert.equal(body.data.category, 'food')
  assert.equal(body.data.total, 20)
  assert.equal(body.data.count, 1)
})

test('summary rejects requests containing both date and month', async () => {
  const response = await authorizedRequest(
    '/api/expenses/summary?date=2026-08-05&month=2026-08',
  )
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.equal(body.error.code, 'AMBIGUOUS_PERIOD')
})
