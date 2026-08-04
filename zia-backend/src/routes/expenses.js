import { Hono } from 'hono'
import { z } from 'zod'

const expenseInput = z.object({
  amount: z.number().positive().max(10_000_000),
  currency: z.string().trim().length(3).toUpperCase().default('INR'),
  category: z.string().trim().min(1).max(50).transform((value) => value.toLowerCase()),
  note: z.string().trim().max(500).optional(),
  spentAt: z.iso.datetime({ offset: true }).optional(),
})

const monthQuery = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)
const dateQuery = z.iso.date()
const limitQuery = z.coerce.number().int().min(1).max(100).default(50)

const currentMonthInKolkata = () => {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts()

  const year = parts.find((part) => part.type === 'year').value
  const month = parts.find((part) => part.type === 'month').value
  return `${year}-${month}`
}

const monthRange = (month) => {
  const [year, monthNumber] = month.split('-').map(Number)
  const indiaOffsetMilliseconds = 5.5 * 60 * 60 * 1000

  return {
    start: new Date(
      Date.UTC(year, monthNumber - 1, 1) - indiaOffsetMilliseconds,
    ).toISOString(),
    end: new Date(
      Date.UTC(year, monthNumber, 1) - indiaOffsetMilliseconds,
    ).toISOString(),
  }
}

const dateRange = (date) => {
  const start = new Date(`${date}T00:00:00+05:30`)
  return {
    start: start.toISOString(),
    end: new Date(start.getTime() + 24 * 60 * 60 * 1000).toISOString(),
  }
}

const resolvePeriod = (context) => {
  const date = context.req.query('date')
  const month = context.req.query('month')

  if (date && month) {
    return {
      error: {
        code: 'AMBIGUOUS_PERIOD',
        message: 'Use either date or month, not both.',
      },
    }
  }

  if (date) {
    const parsed = dateQuery.safeParse(date)
    if (!parsed.success) return { issues: parsed.error.issues }
    return {
      type: 'day',
      value: parsed.data,
      range: dateRange(parsed.data),
    }
  }

  const parsed = monthQuery.safeParse(month ?? currentMonthInKolkata())
  if (!parsed.success) return { issues: parsed.error.issues }
  return {
    type: 'month',
    value: parsed.data,
    range: monthRange(parsed.data),
  }
}

const toExpense = (row) => ({
  id: row.id,
  amount: row.amount_minor / 100,
  amountMinor: row.amount_minor,
  currency: row.currency,
  category: row.category,
  note: row.note,
  spentAt: row.spent_at,
  createdAt: row.created_at,
})

const validationError = (context, issues) =>
  context.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'The expense data is invalid.',
        issues: issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      },
    },
    400,
  )

export const expenses = new Hono()

expenses.post('/', async (context) => {
  let body
  try {
    body = await context.req.json()
  } catch {
    return context.json(
      {
        error: {
          code: 'INVALID_JSON',
          message: 'Send a valid JSON request body.',
        },
      },
      400,
    )
  }

  const parsed = expenseInput.safeParse(body)
  if (!parsed.success) return validationError(context, parsed.error.issues)

  const expense = {
    id: crypto.randomUUID(),
    amountMinor: Math.round(parsed.data.amount * 100),
    currency: parsed.data.currency,
    category: parsed.data.category,
    note: parsed.data.note || null,
    spentAt: parsed.data.spentAt
      ? new Date(parsed.data.spentAt).toISOString()
      : new Date().toISOString(),
    createdAt: new Date().toISOString(),
  }

  await context.env.ziaflow_db
    .prepare(
      `INSERT INTO expenses
        (id, amount_minor, currency, category, note, spent_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      expense.id,
      expense.amountMinor,
      expense.currency,
      expense.category,
      expense.note,
      expense.spentAt,
      expense.createdAt,
    )
    .run()

  return context.json(
    {
      data: {
        ...expense,
        amount: expense.amountMinor / 100,
      },
    },
    201,
  )
})

expenses.get('/', async (context) => {
  const period = resolvePeriod(context)
  const limitResult = limitQuery.safeParse(context.req.query('limit') ?? 50)
  const category = context.req.query('category')?.trim().toLowerCase()

  if (period.error) {
    return context.json({ error: period.error }, 400)
  }

  if (period.issues || !limitResult.success) {
    return validationError(context, [
      ...(period.issues ?? []),
      ...(limitResult.success ? [] : limitResult.error.issues),
    ])
  }

  const { start, end } = period.range
  const query = category
    ? `SELECT id, amount_minor, currency, category, note, spent_at, created_at
       FROM expenses
       WHERE spent_at >= ? AND spent_at < ? AND category = ?
       ORDER BY spent_at DESC
       LIMIT ?`
    : `SELECT id, amount_minor, currency, category, note, spent_at, created_at
       FROM expenses
       WHERE spent_at >= ? AND spent_at < ?
       ORDER BY spent_at DESC
       LIMIT ?`

  const statement = context.env.ziaflow_db.prepare(query)
  const result = category
    ? await statement.bind(start, end, category, limitResult.data).all()
    : await statement.bind(start, end, limitResult.data).all()

  return context.json({
    data: result.results.map(toExpense),
    meta: {
      period: period.type,
      [period.type === 'day' ? 'date' : 'month']: period.value,
      count: result.results.length,
      limit: limitResult.data,
    },
  })
})

expenses.get('/summary', async (context) => {
  const period = resolvePeriod(context)
  if (period.error) return context.json({ error: period.error }, 400)
  if (period.issues) return validationError(context, period.issues)

  const category = context.req.query('category')?.trim().toLowerCase()
  const { start, end } = period.range
  const categoryFilter = category ? ' AND category = ?' : ''
  const bindPeriod = (statement) =>
    category ? statement.bind(start, end, category) : statement.bind(start, end)

  const [total, categories] = await Promise.all([
    bindPeriod(
      context.env.ziaflow_db.prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(amount_minor), 0) AS total_minor
         FROM expenses
         WHERE spent_at >= ? AND spent_at < ?${categoryFilter}`,
      ),
    ).first(),
    bindPeriod(
      context.env.ziaflow_db.prepare(
        `SELECT category, COUNT(*) AS count, SUM(amount_minor) AS total_minor
         FROM expenses
         WHERE spent_at >= ? AND spent_at < ?${categoryFilter}
         GROUP BY category
         ORDER BY total_minor DESC`,
      ),
    ).all(),
  ])

  return context.json({
    data: {
      period: period.type,
      [period.type === 'day' ? 'date' : 'month']: period.value,
      category: category ?? null,
      currency: 'INR',
      count: total.count,
      total: total.total_minor / 100,
      totalMinor: total.total_minor,
      categories: categories.results.map((row) => ({
        category: row.category,
        count: row.count,
        total: row.total_minor / 100,
        totalMinor: row.total_minor,
      })),
    },
  })
})
