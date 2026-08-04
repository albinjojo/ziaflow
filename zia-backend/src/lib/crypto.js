const encoder = new TextEncoder()
const decoder = new TextDecoder()

const toBase64Url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')

const fromBase64Url = (value) => {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

const importHmacKey = (secret) =>
  crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )

export const createOAuthState = async (secret, now = Date.now()) => {
  const payload = toBase64Url(
    encoder.encode(
      JSON.stringify({
        expiresAt: now + 10 * 60 * 1000,
        nonce: crypto.randomUUID(),
      }),
    ),
  )
  const signature = await crypto.subtle.sign(
    'HMAC',
    await importHmacKey(secret),
    encoder.encode(payload),
  )
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`
}

export const verifyOAuthState = async (state, secret, now = Date.now()) => {
  try {
    const [payload, signature, extra] = state.split('.')
    if (!payload || !signature || extra) return false

    const validSignature = await crypto.subtle.verify(
      'HMAC',
      await importHmacKey(secret),
      fromBase64Url(signature),
      encoder.encode(payload),
    )
    if (!validSignature) return false

    const parsed = JSON.parse(decoder.decode(fromBase64Url(payload)))
    return (
      typeof parsed.expiresAt === 'number' &&
      typeof parsed.nonce === 'string' &&
      parsed.expiresAt >= now
    )
  } catch {
    return false
  }
}

const hexToBytes = (value) => {
  if (!/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be a 64-character hex value.')
  }

  return Uint8Array.from(value.match(/.{2}/g), (byte) => Number.parseInt(byte, 16))
}

export const encryptSecret = async (plaintext, encryptionKey) => {
  const key = await crypto.subtle.importKey(
    'raw',
    hexToBytes(encryptionKey),
    'AES-GCM',
    false,
    ['encrypt'],
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(plaintext),
  )

  return {
    ciphertext: toBase64Url(new Uint8Array(ciphertext)),
    iv: toBase64Url(iv),
  }
}

export const decryptSecret = async (ciphertext, iv, encryptionKey) => {
  const key = await crypto.subtle.importKey(
    'raw',
    hexToBytes(encryptionKey),
    'AES-GCM',
    false,
    ['decrypt'],
  )
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64Url(iv) },
    key,
    fromBase64Url(ciphertext),
  )
  return decoder.decode(plaintext)
}
