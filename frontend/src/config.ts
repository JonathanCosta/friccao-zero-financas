import {
  GAS_URL_STORAGE_KEY,
  resolveGasUrl,
  validateGasUrl,
  type GasUrlValidation,
} from './utils/gasUrl'

const DEV_MODE = import.meta.env.DEV === true
const BUILD_GAS_URL = import.meta.env.VITE_GAS_URL || ''

function readSavedGasUrl(): string {
  try {
    return localStorage.getItem(GAS_URL_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

export function validateGasUrlInput(url: string): GasUrlValidation {
  return validateGasUrl(url, { dev: DEV_MODE })
}

/** URL efetiva: salva no aparelho > VITE_GAS_URL do build > mock local em DEV. */
export function getEffectiveGasUrl(): string {
  return resolveGasUrl({
    savedUrl: readSavedGasUrl(),
    buildUrl: BUILD_GAS_URL,
    dev: DEV_MODE,
  })
}

export function hasGasUrlConfigured(): boolean {
  return getEffectiveGasUrl() !== ''
}

export function saveGasUrl(url: string): boolean {
  const result = validateGasUrlInput(url)
  if (!result.valid) return false
  try {
    localStorage.setItem(GAS_URL_STORAGE_KEY, result.url)
    return true
  } catch {
    return false
  }
}

export function clearSavedGasUrl(): void {
  try {
    localStorage.removeItem(GAS_URL_STORAGE_KEY)
  } catch {
    // Sem storage disponível.
  }
}

export const CONFIG = {
  DEV_MODE,
  APP_NAME: 'dimdim',
  APP_VERSION: '1.0.0',
}
