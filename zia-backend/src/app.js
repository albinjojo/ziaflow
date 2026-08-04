import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'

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
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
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
