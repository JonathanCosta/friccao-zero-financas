import { saveGasUrl } from '../config'

const STORAGE_KEY = 'device_token'
const DEVICE_ID_KEY = 'dispositivo_id'
const REFUSED_KEY = 'token_recusado_em'
const NOME_KEY = 'nome_dispositivo'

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

export function clearDispositivoId(): void {
  localStorage.removeItem(DEVICE_ID_KEY)
}

export function clearTokenRefused(): void {
  localStorage.removeItem(REFUSED_KEY)
}

export function getDispositivoId(): string | null {
  return localStorage.getItem(DEVICE_ID_KEY)
}

export function setDispositivoId(id: string): void {
  if (id) localStorage.setItem(DEVICE_ID_KEY, id)
}

export function markTokenRefused(): void {
  // NÃO apaga o token: dados locais continuam lançáveis offline;
  // apenas marca a data da recusa para o banner de reconfiguração.
  localStorage.setItem(REFUSED_KEY, new Date().toISOString())
}

export function wasTokenRefused(): string | null {
  return localStorage.getItem(REFUSED_KEY)
}

export function isDeviceProvisioned(): boolean {
  return localStorage.getItem(STORAGE_KEY) !== null
}

export function getNomeDispositivo(): string {
  return localStorage.getItem(NOME_KEY) || ''
}

export function setNomeDispositivo(nome: string): void {
  if (nome) localStorage.setItem(NOME_KEY, nome)
  else localStorage.removeItem(NOME_KEY)
}

export interface ConfigSnapshot {
  gas_url: string | null
  device_token: string | null
  dispositivo_id: string | null
  nome_dispositivo: string | null
  sync_cursor: string | null
  ultimo_push: string | null
  sync_pendencias: string | null
  ultimo_sync: string | null
  token_recusado_em: string | null
}

const SNAPSHOT_KEYS: Array<keyof ConfigSnapshot> = [
  'gas_url', 'device_token', 'dispositivo_id', 'nome_dispositivo',
  'sync_cursor', 'ultimo_push', 'sync_pendencias', 'ultimo_sync',
  'token_recusado_em',
]

/** Retrato da configuração atual para desfazer em caso de falha na gravação. */
export function capturarConfigSnapshot(): ConfigSnapshot {
  const snapshot = {} as ConfigSnapshot
  for (const chave of SNAPSHOT_KEYS) {
    try {
      snapshot[chave] = localStorage.getItem(chave)
    } catch {
      snapshot[chave] = null
    }
  }
  return snapshot
}

export function restaurarConfigSnapshot(snapshot: ConfigSnapshot): void {
  for (const chave of SNAPSHOT_KEYS) {
    const valor = snapshot[chave]
    try {
      if (valor === null) localStorage.removeItem(chave)
      else localStorage.setItem(chave, valor)
    } catch {
      // Sem storage disponível: nada a fazer.
    }
  }
}

export interface CommitConfigParams {
  url: string
  token?: string
  dispositivoId?: string
  nome: string
  resetSync?: boolean
}

/**
 * Grava a nova configuração localmente. Em qualquer falha restaura o retrato
 * e relança o erro. Nunca toca em sync_pendencias nem nos dados do Dexie.
 * A URL nova é salva ANTES de qualquer reset de vínculo.
 */
export function commitConfig(params: CommitConfigParams): void {
  const snapshot = capturarConfigSnapshot()
  try {
    if (!saveGasUrl(params.url)) {
      throw new Error('Não foi possível salvar a URL neste aparelho.')
    }
    if (params.token) {
      localStorage.setItem(STORAGE_KEY, params.token)
    }
    if (params.dispositivoId) {
      localStorage.setItem(DEVICE_ID_KEY, params.dispositivoId)
    }
    if (params.nome) {
      localStorage.setItem(NOME_KEY, params.nome)
    }
    localStorage.removeItem(REFUSED_KEY)
    if (params.resetSync) {
      localStorage.removeItem('sync_cursor')
      localStorage.removeItem('ultimo_push')
      localStorage.removeItem('ultimo_sync')
    }
  } catch (e) {
    restaurarConfigSnapshot(snapshot)
    throw e
  }
}
