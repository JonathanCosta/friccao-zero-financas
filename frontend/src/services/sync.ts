import { db, type Categoria, type Movimentacao } from '../db/dexie'
import { getEffectiveGasUrl } from '../config'
import {
  clearTokenRefused,
  getDeviceToken,
  markTokenRefused,
  setDispositivoId,
} from './device'
import { nowISO } from '../utils/formatters'

export interface SyncRejeitado {
  id: string
  motivo: string
}

export interface SyncPendencia {
  tipo: 'categorias' | 'movimentacoes'
  id: string
  motivo: string
}

export interface SyncResult {
  synced: boolean
  message: string
  details?: {
    inserts: number
    updates: number
    rejeitados: SyncRejeitado[]
    pendencias?: SyncPendencia[]
  }
}

interface Sync2Response {
  ok: boolean
  erro?: string
  dispositivo_id?: string
  aceitos?: { categorias?: string[]; movimentacoes?: string[] }
  rejeitados?: {
    categorias?: Array<{ id?: string; categoria_id?: string; motivo?: string; categoria_convergente?: string }>
    movimentacoes?: Array<{ id?: string; transacao_id?: string; motivo?: string }>
  }
  mapeamento_categorias?: Record<string, string>
  alteracoes?: {
    categorias?: Categoria[]
    movimentacoes?: Movimentacao[]
  }
  cursor?: number
  cursor_reset?: boolean
}

const PENDENCIAS_KEY = 'sync_pendencias'

export function getPendenciasSync(): SyncPendencia[] {
  try {
    const raw = localStorage.getItem(PENDENCIAS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (p): p is SyncPendencia =>
        p &&
        (p.tipo === 'categorias' || p.tipo === 'movimentacoes') &&
        typeof p.id === 'string' &&
        typeof p.motivo === 'string'
    )
  } catch {
    return []
  }
}

function salvarPendencias(pendencias: SyncPendencia[]): void {
  try {
    localStorage.setItem(PENDENCIAS_KEY, JSON.stringify(pendencias))
  } catch {
    // Sem storage disponível: mantém o fluxo sem bloquear o sync.
  }
}

function chavePendencia(p: { tipo: string; id: string }): string {
  return `${p.tipo}:${p.id}`
}

function remoteVence(
  local: { versao?: number; atualizado_em?: string; deletado_em?: string | null } | undefined,
  remoto: { versao?: number; atualizado_em?: string; deletado_em?: string | null }
): boolean {
  if (!local) return true
  // Delete-wins: um soft delete remoto não é desfeito por edição local antiga.
  if (remoto.deletado_em && !local.deletado_em) return true
  const vLocal = Number(local.versao || 1)
  const vRemoto = Number(remoto.versao || 1)
  if (vRemoto !== vLocal) return vRemoto > vLocal
  const tLocal = String(local.atualizado_em || '')
  const tRemoto = String(remoto.atualizado_em || '')
  return tRemoto > tLocal
}

function normalizarCategoria(c: Categoria): Categoria {
  return {
    categoria_id: c.categoria_id,
    nome: c.nome,
    tipo: c.tipo,
    criado_em: c.criado_em,
    atualizado_em: c.atualizado_em || c.criado_em,
    deletado_em: c.deletado_em ?? null,
    versao: Number(c.versao || 1),
  }
}

function normalizarMovimentacao(m: Movimentacao): Movimentacao {
  return {
    transacao_id: m.transacao_id,
    descricao: m.descricao ?? '',
    valor: Number(m.valor),
    categoria_id: m.categoria_id,
    data_transacao: m.data_transacao,
    criado_em: m.criado_em,
    atualizado_em: m.atualizado_em || m.criado_em,
    deletado_em: m.deletado_em ?? null,
    origem_registro: m.origem_registro || 'manual',
    comprovante_url: m.comprovante_url || '',
    dispositivo_origem: m.dispositivo_origem || m.origem_registro || 'desconhecido',
    versao: Number(m.versao || 1),
    auditoria: m.auditoria || '',
  }
}

async function aplicarAlteracoes(resposta: Sync2Response): Promise<{ inserts: number; updates: number }> {
  let inserts = 0
  let updates = 0
  const cats = resposta.alteracoes?.categorias || []
  const movs = resposta.alteracoes?.movimentacoes || []

  await db.transaction('rw', db.categorias, db.movimentacoes, async () => {
    for (const raw of cats) {
      const remota = normalizarCategoria(raw)
      const local = await db.categorias.get(remota.categoria_id)
      if (!remoteVence(local, remota)) continue
      await db.categorias.put(remota)
      if (local) updates++
      else inserts++
    }
    for (const raw of movs) {
      const remota = normalizarMovimentacao(raw)
      const local = await db.movimentacoes.get(remota.transacao_id)
      if (!remoteVence(local, remota)) continue
      await db.movimentacoes.put(remota)
      if (local) updates++
      else inserts++
    }
  })

  return { inserts, updates }
}

async function aplicarMapeamentoCategorias(mapping: Record<string, string>): Promise<void> {
  const entradas = Object.entries(mapping).filter(
    ([antigo, convergente]) => antigo && convergente && antigo !== convergente
  )
  if (entradas.length === 0) return
  const now = nowISO()

  await db.transaction('rw', db.categorias, db.movimentacoes, async () => {
    for (const [antigoId, convergenteId] of entradas) {
      const antiga = await db.categorias.get(antigoId)
      const canonica = await db.categorias.get(convergenteId)
      if (antiga && !canonica) {
        await db.categorias.put({
          ...antiga,
          categoria_id: convergenteId,
          atualizado_em: now,
          versao: (antiga.versao || 1) + 1,
        })
      }
      await db.movimentacoes
        .where('categoria_id')
        .equals(antigoId)
        .modify((m) => {
          m.categoria_id = convergenteId
          m.atualizado_em = now
          m.versao = (m.versao || 1) + 1
        })
      if (antiga) await db.categorias.delete(antigoId)
    }
  })
}

export async function syncToGAS(): Promise<SyncResult> {
  const token = getDeviceToken()
  if (!token) {
    return { synced: false, message: 'Dispositivo não provisionado' }
  }
  const gasUrl = getEffectiveGasUrl()
  if (!gasUrl) {
    return { synced: false, message: 'URL do servidor não configurada' }
  }

  const ultimoPush = localStorage.getItem('ultimo_push') || ''
  const dirty = await db.getDirtyRecords(ultimoPush)
  const cursor = Number(localStorage.getItem('sync_cursor') || '0') || 0
  const enviadoEm = nowISO()

  const pendenciasAntes = getPendenciasSync()
  const catPush = new Map<string, Categoria>(
    dirty.categorias.map((c) => [c.categoria_id, c])
  )
  const movPush = new Map<string, Movimentacao>(
    dirty.movimentacoes.map((m) => [m.transacao_id, m])
  )
  // Reenvia somente os registros da fila local de pendências, além dos dirty.
  for (const p of pendenciasAntes) {
    if (p.tipo === 'categorias' && !catPush.has(p.id)) {
      const cat = await db.categorias.get(p.id)
      if (cat) catPush.set(p.id, cat)
    } else if (p.tipo === 'movimentacoes' && !movPush.has(p.id)) {
      const mov = await db.movimentacoes.get(p.id)
      if (mov) movPush.set(p.id, mov)
    }
  }

  try {
    const response = await fetch(gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({
        action: 'sync2',
        token,
        push: {
          categorias: Array.from(catPush.values()),
          movimentacoes: Array.from(movPush.values()),
        },
        cursor,
      }),
    })

    const data = (await response.json()) as Sync2Response

    if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') {
      return { synced: false, message: 'Resposta inválida do servidor' }
    }

    if (!data.ok && data.erro === 'nao_autorizado') {
      // Não apaga o token: o aparelho continua lançável offline; o banner
      // de reconfiguração toma conta da recuperação.
      markTokenRefused()
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('dimdim-token-recusado'))
      }
      return {
        synced: false,
        message: 'Token recusado — reconfigure o aparelho; seus lançamentos locais estão salvos',
      }
    }

    if (!data.ok) {
      return { synced: false, message: data.erro || 'Erro no servidor' }
    }

    const aplicadas = await aplicarAlteracoes(data)

    // Sync voltou a funcionar: limpa a marca de recusado e avisa a UI.
    clearTokenRefused()
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dimdim-token-reautorizado'))
    }

    const mapping = data.mapeamento_categorias || {}
    await aplicarMapeamentoCategorias(mapping)

    const rejeitadosCats = data.rejeitados?.categorias || []
    const rejeitadosMovs = data.rejeitados?.movimentacoes || []
    const rejeitados: SyncRejeitado[] = [
      ...rejeitadosCats.map((r) => ({
        id: String(r.id || r.categoria_id || ''),
        motivo: String(r.motivo || 'rejeitado'),
      })),
      ...rejeitadosMovs.map((r) => ({
        id: String(r.id || r.transacao_id || ''),
        motivo: String(r.motivo || 'rejeitado'),
      })),
    ]

    // Atualiza a fila local: aceitos saem; rejeitados permanecem com o motivo.
    const pendenciasMap = new Map<string, SyncPendencia>(
      pendenciasAntes.map((p) => [chavePendencia(p), p])
    )
    for (const id of data.aceitos?.categorias || []) {
      pendenciasMap.delete(chavePendencia({ tipo: 'categorias', id: String(id) }))
    }
    for (const id of data.aceitos?.movimentacoes || []) {
      pendenciasMap.delete(chavePendencia({ tipo: 'movimentacoes', id: String(id) }))
    }
    for (const r of rejeitadosCats) {
      const id = String(r.id || r.categoria_id || '')
      if (!id) continue
      if (mapping[id]) {
        pendenciasMap.delete(chavePendencia({ tipo: 'categorias', id }))
        continue
      }
      pendenciasMap.set(chavePendencia({ tipo: 'categorias', id }), {
        tipo: 'categorias',
        id,
        motivo: String(r.motivo || 'rejeitado'),
      })
    }
    for (const r of rejeitadosMovs) {
      const id = String(r.id || r.transacao_id || '')
      if (!id) continue
      pendenciasMap.set(chavePendencia({ tipo: 'movimentacoes', id }), {
        tipo: 'movimentacoes',
        id,
        motivo: String(r.motivo || 'rejeitado'),
      })
    }
    const pendenciasAtuais = Array.from(pendenciasMap.values())
    salvarPendencias(pendenciasAtuais)

    // Cursor só avança depois de aplicar alterações remotas com aceite explícito.
    // Em reset de cursor (planilha limpa), o servidor reenvia tudo desde o início
    // e o cursor local volta para a sequência atual informada na resposta.
    if (typeof data.cursor === 'number') {
      localStorage.setItem('sync_cursor', String(data.cursor))
    }
    // Rejeitados não bloqueiam o push dos demais: o marcador avança e apenas
    // a fila local de pendências é reenviada nos próximos syncs.
    localStorage.setItem('ultimo_push', enviadoEm)
    await db.updateSyncTimestamp()

    if (data.dispositivo_id) setDispositivoId(data.dispositivo_id)

    const totalAceitos =
      (data.aceitos?.categorias?.length || 0) +
      (data.aceitos?.movimentacoes?.length || 0)
    const totalRecebidos = (data.alteracoes?.categorias?.length || 0) +
      (data.alteracoes?.movimentacoes?.length || 0)

    let message = `${totalAceitos} enviados, ${aplicadas.inserts} novos, ${aplicadas.updates} atualizados`
    if (totalRecebidos === 0 && aplicadas.inserts === 0 && aplicadas.updates === 0) {
      message = 'Sincronizado'
    }
    if (pendenciasAtuais.length > 0) {
      const motivos = pendenciasAtuais
        .map((p) => `${p.id}: ${p.motivo}`)
        .join('; ')
      message += ` | ${pendenciasAtuais.length} pendência(s): ${motivos}`
    }

    if (
      totalAceitos === 0 &&
      totalRecebidos === 0 &&
      pendenciasAtuais.length === 0
    ) {
      return { synced: false, message: 'Nada a sincronizar' }
    }

    return {
      synced: true,
      message,
      details: {
        inserts: aplicadas.inserts,
        updates: aplicadas.updates,
        rejeitados,
        pendencias: pendenciasAtuais,
      },
    }
  } catch (e) {
    const message =
      e instanceof TypeError
        ? 'Sem conexão com a internet'
        : 'Erro ao sincronizar'
    return { synced: false, message }
  }
}
