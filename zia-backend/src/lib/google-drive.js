const DRIVE_API_URL = 'https://www.googleapis.com/drive/v3'
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3'
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder'
const MARKDOWN_MIME_TYPE = 'text/markdown'
const MAX_MARKDOWN_BYTES = 1_000_000

export class GoogleDriveError extends Error {
  constructor(code, message, status = 502) {
    super(message)
    this.name = 'GoogleDriveError'
    this.code = code
    this.status = status
  }
}

const requestDrive = async (url, init = {}) => {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  })

  if (!response.ok) {
    let googleError
    try {
      googleError = await response.json()
    } catch {
      googleError = null
    }
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Google Drive request failed.',
        status: response.status,
        googleReason: googleError?.error?.errors?.[0]?.reason,
      }),
    )
    throw new GoogleDriveError(
      response.status === 404 ? 'VAULT_FILE_NOT_FOUND' : 'GOOGLE_DRIVE_REQUEST_FAILED',
      response.status === 404
        ? 'The requested vault file was not found.'
        : 'Google Drive could not complete the vault request.',
      response.status === 404 ? 404 : response.status === 401 ? 401 : 502,
    )
  }

  return response
}

const driveHeaders = (accessToken, headers = {}) => ({
  authorization: `Bearer ${accessToken}`,
  ...headers,
})

const escapeDriveQueryValue = (value) =>
  value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")

export const normalizeVaultPath = (input) => {
  if (typeof input !== 'string') {
    throw new GoogleDriveError('INVALID_VAULT_PATH', 'Provide a valid vault path.', 400)
  }

  const normalized = input.trim().replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
  const segments = normalized.split('/')
  const invalid =
    !normalized ||
    segments.length > 12 ||
    segments.some(
      (segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        segment.length > 120 ||
        /[\u0000-\u001f<>:"|?*]/.test(segment),
    )

  if (invalid || !segments.at(-1).toLowerCase().endsWith('.md')) {
    throw new GoogleDriveError(
      'INVALID_VAULT_PATH',
      'Vault paths must be safe relative paths ending in .md.',
      400,
    )
  }

  return normalized
}

export const sha256Hex = async (value) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

const listChildren = async (accessToken, parentId) => {
  const files = []
  let pageToken

  do {
    const url = new URL(`${DRIVE_API_URL}/files`)
    url.search = new URLSearchParams({
      q: `'${escapeDriveQueryValue(parentId)}' in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,size,md5Checksum)',
      pageSize: '1000',
      ...(pageToken ? { pageToken } : {}),
    }).toString()
    const response = await requestDrive(url, {
      headers: driveHeaders(accessToken),
    })
    const body = await response.json()
    files.push(...(body.files ?? []))
    pageToken = body.nextPageToken
  } while (pageToken)

  return files
}

const findChild = async (accessToken, parentId, name, mimeType) => {
  const url = new URL(`${DRIVE_API_URL}/files`)
  const clauses = [
    `'${escapeDriveQueryValue(parentId)}' in parents`,
    `name = '${escapeDriveQueryValue(name)}'`,
    'trashed = false',
  ]
  if (mimeType) clauses.push(`mimeType = '${escapeDriveQueryValue(mimeType)}'`)
  url.search = new URLSearchParams({
    q: clauses.join(' and '),
    fields: 'files(id,name,mimeType,modifiedTime,size,md5Checksum)',
    pageSize: '2',
  }).toString()

  const response = await requestDrive(url, {
    headers: driveHeaders(accessToken),
  })
  const body = await response.json()
  return body.files?.[0] ?? null
}

export const createDriveFolder = async (accessToken, name, parentId = 'root') => {
  const existing = await findChild(accessToken, parentId, name, FOLDER_MIME_TYPE)
  if (existing) return existing

  const url = new URL(`${DRIVE_API_URL}/files`)
  url.searchParams.set('fields', 'id,name,mimeType,modifiedTime')
  const response = await requestDrive(url, {
    method: 'POST',
    headers: driveHeaders(accessToken, { 'content-type': 'application/json' }),
    body: JSON.stringify({ name, mimeType: FOLDER_MIME_TYPE, parents: [parentId] }),
  })
  return response.json()
}

const createMarkdownFile = async (accessToken, parentId, name, content) => {
  const boundary = `ziaflow-${crypto.randomUUID()}`
  const metadata = JSON.stringify({ name, mimeType: MARKDOWN_MIME_TYPE, parents: [parentId] })
  const body = [
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}`,
    `--${boundary}\r\nContent-Type: ${MARKDOWN_MIME_TYPE}; charset=UTF-8\r\n\r\n${content}`,
    `--${boundary}--`,
  ].join('\r\n')
  const url = new URL(`${DRIVE_UPLOAD_URL}/files`)
  url.search = new URLSearchParams({
    uploadType: 'multipart',
    fields: 'id,name,mimeType,modifiedTime,size,md5Checksum',
  }).toString()
  const response = await requestDrive(url, {
    method: 'POST',
    headers: driveHeaders(accessToken, {
      'content-type': `multipart/related; boundary=${boundary}`,
    }),
    body,
  })
  return response.json()
}

const updateMarkdownFile = async (accessToken, fileId, content) => {
  const url = new URL(`${DRIVE_UPLOAD_URL}/files/${encodeURIComponent(fileId)}`)
  url.search = new URLSearchParams({
    uploadType: 'media',
    fields: 'id,name,mimeType,modifiedTime,size,md5Checksum',
  }).toString()
  const response = await requestDrive(url, {
    method: 'PATCH',
    headers: driveHeaders(accessToken, {
      'content-type': `${MARKDOWN_MIME_TYPE}; charset=UTF-8`,
    }),
    body: content,
  })
  return response.json()
}

export const downloadMarkdownFile = async (accessToken, fileId) => {
  const response = await requestDrive(
    `${DRIVE_API_URL}/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: driveHeaders(accessToken) },
  )
  const declaredLength = Number(response.headers.get('content-length') ?? 0)
  if (declaredLength > MAX_MARKDOWN_BYTES) {
    throw new GoogleDriveError('VAULT_FILE_TOO_LARGE', 'Markdown files must be 1 MB or smaller.', 413)
  }

  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_MARKDOWN_BYTES) {
      await reader.cancel()
      throw new GoogleDriveError('VAULT_FILE_TOO_LARGE', 'Markdown files must be 1 MB or smaller.', 413)
    }
    chunks.push(value)
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

const resolveParentFolder = async (accessToken, rootFolderId, segments, create) => {
  let parentId = rootFolderId
  for (const segment of segments) {
    const folder = create
      ? await createDriveFolder(accessToken, segment, parentId)
      : await findChild(accessToken, parentId, segment, FOLDER_MIME_TYPE)
    if (!folder) return null
    parentId = folder.id
  }
  return parentId
}

export const findVaultFile = async (accessToken, rootFolderId, path) => {
  const normalized = normalizeVaultPath(path)
  const segments = normalized.split('/')
  const name = segments.pop()
  const parentId = await resolveParentFolder(accessToken, rootFolderId, segments, false)
  if (!parentId) return null
  return findChild(accessToken, parentId, name)
}

export const upsertVaultFile = async (
  accessToken,
  rootFolderId,
  path,
  content,
  expectedModifiedTime,
) => {
  const normalized = normalizeVaultPath(path)
  if (new TextEncoder().encode(content).byteLength > MAX_MARKDOWN_BYTES) {
    throw new GoogleDriveError('VAULT_FILE_TOO_LARGE', 'Markdown files must be 1 MB or smaller.', 413)
  }
  const segments = normalized.split('/')
  const name = segments.pop()
  const parentId = await resolveParentFolder(accessToken, rootFolderId, segments, true)
  const existing = await findChild(accessToken, parentId, name)

  if (
    existing &&
    expectedModifiedTime &&
    existing.modifiedTime !== expectedModifiedTime
  ) {
    throw new GoogleDriveError(
      'VAULT_FILE_CHANGED',
      'This note changed in Google Drive. Refresh it before saving again.',
      409,
    )
  }

  const file = existing
    ? await updateMarkdownFile(accessToken, existing.id, content)
    : await createMarkdownFile(accessToken, parentId, name, content)
  return { ...file, path: normalized, created: !existing }
}

export const trashVaultFile = async (accessToken, fileId) => {
  const url = new URL(`${DRIVE_API_URL}/files/${encodeURIComponent(fileId)}`)
  url.searchParams.set('fields', 'id,trashed')
  const response = await requestDrive(url, {
    method: 'PATCH',
    headers: driveHeaders(accessToken, { 'content-type': 'application/json' }),
    body: JSON.stringify({ trashed: true }),
  })
  return response.json()
}

export const listVaultMarkdownFiles = async (accessToken, rootFolderId) => {
  const output = []
  const pending = [{ id: rootFolderId, path: '', depth: 0 }]

  while (pending.length) {
    const folder = pending.shift()
    if (folder.depth > 12) {
      throw new GoogleDriveError('VAULT_TOO_DEEP', 'The vault folder structure is too deep.', 422)
    }
    const children = await listChildren(accessToken, folder.id)
    for (const child of children) {
      const path = folder.path ? `${folder.path}/${child.name}` : child.name
      if (child.mimeType === FOLDER_MIME_TYPE) {
        pending.push({ id: child.id, path, depth: folder.depth + 1 })
      } else if (child.name.toLowerCase().endsWith('.md')) {
        output.push({
          ...child,
          path: normalizeVaultPath(path),
          content: await downloadMarkdownFile(accessToken, child.id),
        })
      }
      if (output.length > 2000) {
        throw new GoogleDriveError('VAULT_TOO_LARGE', 'The vault contains too many Markdown files.', 422)
      }
    }
  }

  return output
}
