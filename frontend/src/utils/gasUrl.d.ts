export const GAS_URL_STORAGE_KEY: string
export const GAS_APP_ID: string
export const DEV_MOCK_GAS_URL: string

export interface GasUrlValidation {
  valid: boolean
  url: string
  error?: string
}

export function normalizeGasUrl(value: unknown): string
export function validateGasUrl(raw: unknown, options?: { dev?: boolean }): GasUrlValidation
export function resolveGasUrl(options?: {
  savedUrl?: string
  buildUrl?: string
  dev?: boolean
}): string
