const STORAGE_KEY = 'device_token'
const DEVICE_ID_KEY = 'dispositivo_id'
const REFUSED_KEY = 'token_recusado_em'

export function getDeviceToken(): string | null {
  return localStorage.getItem(STORAGE_KEY)
}

export function setDeviceToken(token: string): void {
  localStorage.setItem(STORAGE_KEY, token)
  localStorage.removeItem(REFUSED_KEY)
}

export function clearDeviceToken(): void {
  localStorage.removeItem(STORAGE_KEY)
}

export function getDispositivoId(): string | null {
  return localStorage.getItem(DEVICE_ID_KEY)
}

export function setDispositivoId(id: string): void {
  if (id) localStorage.setItem(DEVICE_ID_KEY, id)
}

export function markTokenRefused(): void {
  localStorage.setItem(REFUSED_KEY, new Date().toISOString())
  clearDeviceToken()
}

export function wasTokenRefused(): string | null {
  return localStorage.getItem(REFUSED_KEY)
}

export function clearTokenRefused(): void {
  localStorage.removeItem(REFUSED_KEY)
}

export function isDeviceProvisioned(): boolean {
  return localStorage.getItem(STORAGE_KEY) !== null
}
