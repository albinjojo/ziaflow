import { bearerAuth } from 'hono/bearer-auth'

export const apiAuth = async (context, next) => {
  if (!context.env?.API_ACCESS_TOKEN) {
    return context.json(
      {
        error: {
          code: 'SERVER_NOT_CONFIGURED',
          message: 'API authentication is not configured.',
        },
      },
      503,
    )
  }

  return bearerAuth({
    token: context.env.API_ACCESS_TOKEN,
    noAuthenticationHeaderMessage: {
      error: {
        code: 'UNAUTHORIZED',
        message: 'A Bearer token is required.',
      },
    },
    invalidTokenMessage: {
      error: {
        code: 'UNAUTHORIZED',
        message: 'The Bearer token is invalid.',
      },
    },
  })(context, next)
}
