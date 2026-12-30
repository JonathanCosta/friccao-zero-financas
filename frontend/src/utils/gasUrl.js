export const GAS_URL_STORAGE_KEY = 'gas_url'
export const GAS_APP_ID = 'Financeiro PWA'
export const DEV_MOCK_GAS_URL = '/gas-api'

export function normalizeGasUrl(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function isDevMockUrl(url) {
  if (url === DEV_MOCK_GAS_URL) return true
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    const localHost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && localHost
  } catch {
    return false
  }
}

export function validateGasUrl(raw, options = {}) {
  const url = normalizeGasUrl(raw)
  if (!url) {
    return { valid: false, url: '', error: 'Informe a URL do Web App.' }
  }

  if (options.dev === true && isDevMockUrl(url)) {
    return { valid: true, url }
  }

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return {
      valid: false,
      url,
      error: 'URL inválida. Use o endereço https://script.google.com/... publicado como Web App.',
    }
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname.toLowerCase() !== 'script.google.com' ||
    parsed.username ||
    parsed.password
  ) {
    return {
      valid: false,
      url,
      error: 'URL inválida. Use um endereço https://script.google.com/... do seu Web App.',
    }
  }

  return { valid: true, url }
}

export function resolveGasUrl({ savedUrl = '', buildUrl = '', dev = false } = {}) {
  const saved = validateGasUrl(savedUrl, { dev })
  if (saved.valid) return saved.url

  const build = validateGasUrl(buildUrl, { dev })
  if (build.valid) return build.url

  if (dev) return DEV_MOCK_GAS_URL
  return ''
}
