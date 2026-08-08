import { Hono } from 'hono'
import { z } from 'zod'

import {
  GoogleDriveError,
  createDriveFolder,
  downloadMarkdownFile,
  findVaultFile,
  listVaultMarkdownFiles,
  normalizeVaultPath,
  sha256Hex,
  trashVaultFile,
  upsertVaultFile,
} from '../lib/google-drive.js'
import { getGoogleAccessToken } from '../lib/google.js'

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
const ROOT_FOLDER_NAME = 'Zia Vault'
const fileInput = z.object({
  path: z.string().trim().min(1).max(1000),
  content: z.string().max(1_000_000),
  expectedModifiedTime: z.iso.datetime({ offset: true }).optional(),
})

const templates = [
  ['00 Inbox/Inbox.md', '# Inbox\n\n'],
  ['01 Daily/Daily.md', '# Daily notes\n\n'],
  ['02 People/People.md', '# People\n\n'],
  ['03 Places/Places.md', '# Places\n\n'],
  ['04 Knowledge/Knowledge.md', '# Knowledge\n\n'],
  ['05 Projects/Projects.md', '# Projects\n\n'],
  ['06 Ideas/Ideas.md', '# Ideas\n\n'],
  ['90 Archive/Archive.md', '# Archive\n\n'],
]

const toVaultFile = (row) => ({
  path: row.path,
  name: row.name,
  driveFileId: row.drive_file_id,
  content: row.content,
  checksum: row.checksum,
  driveModifiedTime: row.drive_modified_time,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const getVaultConfig = (env) =>
  env.ziaflow_db
    .prepare(
      `SELECT root_folder_id, root_folder_name, last_synced_at, created_at, updated_at
       FROM google_drive_vault WHERE id = 'primary'`,
    )
    .first()

const requireDriveToken = async (env) => {
  const connection = await env.ziaflow_db
    .prepare(`SELECT scope FROM google_connections WHERE id = 'primary'`)
    .first()
  if (!connection?.scope?.split(' ').includes(DRIVE_SCOPE)) {
    throw new GoogleDriveError(
      'GOOGLE_DRIVE_NOT_CONNECTED',
      'Reconnect Google and grant Ziaflow access to its Drive files.',
      409,
    )
  }
  const token = await getGoogleAccessToken(env)
  if (token.error) {
    throw new GoogleDriveError(token.error.code, token.error.message, token.error.status)
  }
  return token.accessToken
}

const requireVault = async (env) => {
  const config = await getVaultConfig(env)
  if (!config) {
    throw new GoogleDriveError(
      'VAULT_NOT_SETUP',
      'Create the Ziaflow Drive vault before using notes.',
      409,
    )
  }
  return config
}

const cacheVaultFile = async (database, file, content, now = new Date().toISOString()) => {
  const checksum = await sha256Hex(content)
  await database
    .prepare(
      `INSERT INTO vault_files
        (path, name, drive_file_id, content, checksum, drive_modified_time, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         name = excluded.name,
         drive_file_id = excluded.drive_file_id,
         content = excluded.content,
         checksum = excluded.checksum,
         drive_modified_time = excluded.drive_modified_time,
         updated_at = excluded.updated_at`,
    )
    .bind(
      file.path,
      file.path.split('/').at(-1),
      file.id,
      content,
      checksum,
      file.modifiedTime ?? null,
      now,
      now,
    )
    .run()
  return { checksum, updatedAt: now }
}

const parseJson = async (context) => {
  try {
    return { body: await context.req.json() }
  } catch {
    return {
      response: context.json(
        { error: { code: 'INVALID_JSON', message: 'Send a valid JSON request body.' } },
        400,
      ),
    }
  }
}

export const vault = new Hono()

vault.onError((error, context) => {
  if (error instanceof GoogleDriveError) {
    return context.json(
      { error: { code: error.code, message: error.message } },
      error.status,
    )
  }
  throw error
})

vault.get('/status', async (context) => {
  const [connection, config] = await Promise.all([
    context.env.ziaflow_db
      .prepare(`SELECT scope FROM google_connections WHERE id = 'primary'`)
      .first(),
    getVaultConfig(context.env),
  ])
  const driveConnected = Boolean(connection?.scope?.split(' ').includes(DRIVE_SCOPE))

  return context.json({
    data: {
      driveConnected,
      configured: Boolean(config),
      rootFolderName: config?.root_folder_name ?? ROOT_FOLDER_NAME,
      rootFolderId: config?.root_folder_id ?? null,
      lastSyncedAt: config?.last_synced_at ?? null,
    },
  })
})

vault.post('/setup', async (context) => {
  const accessToken = await requireDriveToken(context.env)
  const existingConfig = await getVaultConfig(context.env)
  const root = existingConfig
    ? { id: existingConfig.root_folder_id, name: existingConfig.root_folder_name }
    : await createDriveFolder(accessToken, ROOT_FOLDER_NAME)
  const now = new Date().toISOString()

  await context.env.ziaflow_db
    .prepare(
      `INSERT INTO google_drive_vault
        (id, root_folder_id, root_folder_name, created_at, updated_at)
       VALUES ('primary', ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         root_folder_id = excluded.root_folder_id,
         root_folder_name = excluded.root_folder_name,
         updated_at = excluded.updated_at`,
    )
    .bind(root.id, root.name ?? ROOT_FOLDER_NAME, now, now)
    .run()

  const files = []
  for (const [path, defaultContent] of templates) {
    const existing = await findVaultFile(accessToken, root.id, path)
    const result = existing
      ? { ...existing, path, created: false }
      : await upsertVaultFile(accessToken, root.id, path, defaultContent)
    const content = existing
      ? await downloadMarkdownFile(accessToken, existing.id)
      : defaultContent
    await cacheVaultFile(context.env.ziaflow_db, result, content, now)
    files.push({ path, driveFileId: result.id, created: result.created })
  }

  await context.env.ziaflow_db
    .prepare(
      `UPDATE google_drive_vault SET last_synced_at = ?, updated_at = ?
       WHERE id = 'primary'`,
    )
    .bind(now, now)
    .run()

  return context.json(
    {
      data: {
        rootFolderId: root.id,
        rootFolderName: root.name ?? ROOT_FOLDER_NAME,
        files,
      },
    },
    existingConfig ? 200 : 201,
  )
})

vault.get('/files', async (context) => {
  const result = await context.env.ziaflow_db
    .prepare(
      `SELECT path, name, drive_file_id, content, checksum, drive_modified_time,
              created_at, updated_at
       FROM vault_files ORDER BY path`,
    )
    .all()
  return context.json({
    data: result.results.map(toVaultFile),
    meta: { count: result.results.length, source: 'index' },
  })
})

vault.get('/file', async (context) => {
  const path = normalizeVaultPath(context.req.query('path'))
  const config = await requireVault(context.env)
  const accessToken = await requireDriveToken(context.env)
  const file = await findVaultFile(accessToken, config.root_folder_id, path)
  if (!file) {
    throw new GoogleDriveError('VAULT_FILE_NOT_FOUND', 'The requested vault file was not found.', 404)
  }
  const content = await downloadMarkdownFile(accessToken, file.id)
  const cached = await cacheVaultFile(
    context.env.ziaflow_db,
    { ...file, path },
    content,
  )

  return context.json({
    data: {
      path,
      name: file.name,
      driveFileId: file.id,
      content,
      checksum: cached.checksum,
      driveModifiedTime: file.modifiedTime ?? null,
      updatedAt: cached.updatedAt,
    },
  })
})

vault.put('/file', async (context) => {
  const parsedBody = await parseJson(context)
  if (parsedBody.response) return parsedBody.response
  const parsed = fileInput.safeParse(parsedBody.body)
  if (!parsed.success) {
    return context.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'The Markdown file data is invalid.',
          issues: parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        },
      },
      400,
    )
  }

  const path = normalizeVaultPath(parsed.data.path)
  const config = await requireVault(context.env)
  const accessToken = await requireDriveToken(context.env)
  const file = await upsertVaultFile(
    accessToken,
    config.root_folder_id,
    path,
    parsed.data.content,
    parsed.data.expectedModifiedTime,
  )
  const cached = await cacheVaultFile(
    context.env.ziaflow_db,
    file,
    parsed.data.content,
  )

  return context.json(
    {
      data: {
        path,
        driveFileId: file.id,
        created: file.created,
        content: parsed.data.content,
        checksum: cached.checksum,
        driveModifiedTime: file.modifiedTime ?? null,
        updatedAt: cached.updatedAt,
      },
    },
    file.created ? 201 : 200,
  )
})

vault.delete('/file', async (context) => {
  const path = normalizeVaultPath(context.req.query('path'))
  const config = await requireVault(context.env)
  const accessToken = await requireDriveToken(context.env)
  const file = await findVaultFile(accessToken, config.root_folder_id, path)
  if (!file) {
    throw new GoogleDriveError('VAULT_FILE_NOT_FOUND', 'The requested vault file was not found.', 404)
  }

  await trashVaultFile(accessToken, file.id)
  await context.env.ziaflow_db
    .prepare(`DELETE FROM vault_files WHERE path = ?`)
    .bind(path)
    .run()

  return context.json({
    data: { path, driveFileId: file.id, deleted: true, recoverableFromDriveTrash: true },
  })
})

vault.post('/sync', async (context) => {
  const config = await requireVault(context.env)
  const accessToken = await requireDriveToken(context.env)
  const driveFiles = await listVaultMarkdownFiles(accessToken, config.root_folder_id)
  const existing = await context.env.ziaflow_db
    .prepare(`SELECT path FROM vault_files`)
    .all()
  const drivePaths = new Set(driveFiles.map((file) => file.path))
  const now = new Date().toISOString()

  for (const file of driveFiles) {
    await cacheVaultFile(context.env.ziaflow_db, file, file.content, now)
  }
  for (const row of existing.results) {
    if (!drivePaths.has(row.path)) {
      await context.env.ziaflow_db
        .prepare(`DELETE FROM vault_files WHERE path = ?`)
        .bind(row.path)
        .run()
    }
  }
  await context.env.ziaflow_db
    .prepare(
      `UPDATE google_drive_vault SET last_synced_at = ?, updated_at = ?
       WHERE id = 'primary'`,
    )
    .bind(now, now)
    .run()

  return context.json({
    data: { synchronized: true, fileCount: driveFiles.length, synchronizedAt: now },
  })
})
