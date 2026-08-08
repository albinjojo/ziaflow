import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { secureHeaders } from 'hono/secure-headers'

import { apiAuth } from './middleware/api-auth.js'
import { calendar } from './routes/calendar.js'
import { expenses } from './routes/expenses.js'
import { googleAuth } from './routes/google-auth.js'
import { tasks } from './routes/tasks.js'
import { assistant } from './routes/assistant.js'
import { vault } from './routes/vault.js'

export const createApp = () => {
  const app = new Hono()

  app.use('*', secureHeaders())
  app.use('*', async (context, next) => {
    const requestId = context.req.header('x-request-id') ?? crypto.randomUUID()
    context.header('x-request-id', requestId)
    await next()
  })
  app.use(
    '/api/*',
    cors({
      origin: (_origin, context) =>
        context.env?.FRONTEND_ORIGIN ?? 'http://localhost:5173',
      allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      maxAge: 86400,
      credentials: true,
    }),
  )

  app.get('/', (context) =>
    context.json({
      name: 'Ziaflow API',
      version: '0.1.0',
      status: 'online',
    }),
  )

  app.get('/api/health', (context) =>
    context.json({
      ok: true,
      service: 'ziaflow-api',
      environment: context.env?.ENVIRONMENT ?? 'test',
      timestamp: new Date().toISOString(),
    }),
  )

  app.use('/api/expenses', apiAuth)
  app.use('/api/expenses/*', apiAuth)
  app.route('/api/expenses', expenses)

  app.use('/api/auth/google', apiAuth)
  app.use('/api/auth/google/status', apiAuth)
  app.route('/api/auth/google', googleAuth)

  app.use('/api/calendar', apiAuth)
  app.use('/api/calendar/*', apiAuth)
  app.route('/api/calendar', calendar)

  app.use('/api/tasks', apiAuth)
  app.use('/api/tasks/*', apiAuth)
  app.route('/api/tasks', tasks)

  app.use('/api/assistant', apiAuth)
  app.use('/api/assistant/*', apiAuth)
  app.route('/api/assistant', assistant)

  app.use('/api/vault', apiAuth)
  app.use('/api/vault/*', apiAuth)
  app.route('/api/vault', vault)

  app.notFound((context) =>
    context.json(
      {
        error: {
          code: 'NOT_FOUND',
          message: 'The requested endpoint does not exist.',
        },
      },
      404,
    ),
  )

  app.onError((error, context) => {
    if (error instanceof HTTPException) {
      return error.getResponse()
    }

    console.error(
      JSON.stringify({
        level: 'error',
        message: error.message,
        requestId: context.res.headers.get('x-request-id'),
      }),
    )

    return context.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Something went wrong.',
        },
      },
      500,
    )
  })

  return app
}
