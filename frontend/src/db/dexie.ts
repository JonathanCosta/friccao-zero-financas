import Dexie, { type Table } from 'dexie'
import { generateUUID } from '../utils/uuid'
import { nowISO } from '../utils/formatters'
import { CANONICAL_CATEGORIES } from './canonical'

export interface Dispositivo {
  dispositivo_id: string
  nome_dispositivo: string
  token_acesso: string
  criado_em: string
}

export interface Categoria {
  categoria_id: string
  nome: string
  tipo: 'entrada' | 'saida' | 'misto'
  criado_em: string
  atualizado_em: string
  deletado_em: string | null
  versao: number
}

export interface Movimentacao {
  transacao_id: string
  descricao: string
  valor: number
  categoria_id: string
  data_transacao: string
  criado_em: string
  atualizado_em: string
  deletado_em: string | null
  origem_registro: string
  comprovante_url: string
  dispositivo_origem: string
  versao: number
  auditoria?: string
}

function getDispositivoOrigem(): string {
  try {
    return localStorage.getItem('dispositivo_id') || 'local'
  } catch {
    return 'local'
  }
}

export class FinanceiroDB extends Dexie {
  dispositivos!: Table<Dispositivo, string>
  categorias!: Table<Categoria, string>
  movimentacoes!: Table<Movimentacao, string>

  constructor() {
    super('financeiro')
    this.version(1).stores({
      dispositivos: 'dispositivo_id, token_acesso',
      categorias: 'categoria_id, nome, tipo',
      movimentacoes: 'transacao_id, categoria_id, data_transacao, deletado_em, atualizado_em',
    })
    this.version(2).stores({
      dispositivos: 'dispositivo_id, token_acesso',
      categorias: 'categoria_id, nome, tipo, criado_em',
      movimentacoes: 'transacao_id, categoria_id, data_transacao, deletado_em, atualizado_em',
    })
    this.version(3).stores({
      dispositivos: 'dispositivo_id, token_acesso',
      categorias: 'categoria_id, nome, tipo, criado_em, atualizado_em, deletado_em',
      movimentacoes: 'transacao_id, categoria_id, data_transacao, deletado_em, atualizado_em, versao',
    }).upgrade(async (tx) => {
      const now = nowISO()
      await tx.table('categorias').toCollection().modify((c: any) => {
        c.criado_em = c.criado_em || now
        c.atualizado_em = c.atualizado_em || c.criado_em || now
        c.deletado_em = c.deletado_em ?? null
        c.versao = typeof c.versao === 'number' ? c.versao : 1
      })
      await tx.table('movimentacoes').toCollection().modify((m: any) => {
        m.criado_em = m.criado_em || now
        m.atualizado_em = m.atualizado_em || m.criado_em || now
        m.deletado_em = m.deletado_em ?? null
        m.dispositivo_origem = m.dispositivo_origem || m.origem_registro || 'desconhecido'
        m.versao = typeof m.versao === 'number' ? m.versao : 1
      })
    })
  }

  async addMovimentacao(data: {
    descricao: string
    valor: number
    categoria_id: string
    data_transacao: string
    origem_registro?: string
  }): Promise<string> {
    const now = nowISO()
    const id = generateUUID()
    const mov: Movimentacao = {
      transacao_id: id,
      descricao: data.descricao,
      valor: data.valor,
      categoria_id: data.categoria_id,
      data_transacao: data.data_transacao,
      criado_em: now,
      atualizado_em: now,
      deletado_em: null,
      origem_registro: data.origem_registro ?? 'manual',
      comprovante_url: '',
      dispositivo_origem: getDispositivoOrigem(),
      versao: 1,
      auditoria: '',
    }
    await this.movimentacoes.add(mov)
    return id
  }

  async updateMovimentacao(
    id: string,
    data: Partial<Pick<Movimentacao, 'descricao' | 'valor' | 'categoria_id' | 'data_transacao'>>
  ): Promise<void> {
    const atual = await this.movimentacoes.get(id)
    if (!atual) return
    await this.movimentacoes.update(id, {
      ...data,
      atualizado_em: nowISO(),
      versao: (atual.versao || 1) + 1,
    })
  }

  async softDeleteMovimentacao(id: string): Promise<void> {
    const atual = await this.movimentacoes.get(id)
    if (!atual) return
    const now = nowISO()
    await this.movimentacoes.update(id, {
      deletado_em: now,
      atualizado_em: now,
      versao: (atual.versao || 1) + 1,
    })
  }

  async softDeleteMovimentacoesDoMes(ano: number, mes: number): Promise<number> {
    const prefix = `${ano}-${String(mes).padStart(2, '0')}`
    const all = await this.movimentacoes.toArray()
    const ids = all.filter(m => m.data_transacao.startsWith(prefix) && m.deletado_em === null).map(m => m.transacao_id)
    if (ids.length === 0) return 0
    const now = nowISO()
    await this.movimentacoes
      .where('transacao_id')
      .anyOf(ids)
      .modify((m) => {
        m.deletado_em = now
        m.atualizado_em = now
        m.versao = (m.versao || 1) + 1
      })
    return ids.length
  }

  async softDeleteAllMovimentacoes(): Promise<number> {
    const all = await this.movimentacoes.toArray()
    const ids = all.filter(m => m.deletado_em === null).map(m => m.transacao_id)
    if (ids.length === 0) return 0
    const now = nowISO()
    await this.movimentacoes
      .where('transacao_id')
      .anyOf(ids)
      .modify((m) => {
        m.deletado_em = now
        m.atualizado_em = now
        m.versao = (m.versao || 1) + 1
      })
    return ids.length
  }

  async getCategorias(tipo?: 'entrada' | 'saida' | 'misto'): Promise<Categoria[]> {
    const ativas = tipo
      ? await this.categorias.where('tipo').equals(tipo).toArray()
      : await this.categorias.toArray()
    return ativas.filter((c) => c.deletado_em === null || c.deletado_em === undefined)
  }

  async getCategoriasByNome(search: string): Promise<Categoria[]> {
    const all = await this.categorias.toArray()
    const lower = search.toLowerCase()
    return all
      .filter((c) => c.deletado_em === null || c.deletado_em === undefined)
      .filter((c) => c.nome.toLowerCase().includes(lower))
  }

  async addCategoria(nome: string, tipo: 'entrada' | 'saida' | 'misto'): Promise<Categoria> {
    const now = nowISO()
    const cat: Categoria = {
      categoria_id: generateUUID(),
      nome,
      tipo,
      criado_em: now,
      atualizado_em: now,
      deletado_em: null,
      versao: 1,
    }
    await this.categorias.add(cat)
    return cat
  }

  async getMovimentacoesDoMes(ano: number, mes: number): Promise<Movimentacao[]> {
    const prefix = `${ano}-${String(mes).padStart(2, '0')}`
    const all = await this.movimentacoes.toArray()
    return all.filter(
      (m) => m.data_transacao.startsWith(prefix) && m.deletado_em === null
    )
  }

  async getDirtyRecords(since: string): Promise<{
    categorias: Categoria[]
    movimentacoes: Movimentacao[]
  }> {
    const categorias = !since
      ? await this.categorias.toArray()
      : await this.categorias.where('atualizado_em').above(since).toArray()
    const movimentacoes = !since
      ? await this.movimentacoes.toArray()
      : await this.movimentacoes.where('atualizado_em').above(since).toArray()
    return { categorias, movimentacoes }
  }

  /**
   * Garante as categorias canônicas com IDs fixos sem duplicar nem apagar
   * categorias antigas do usuário. Categorias legadas com mesmo nome/tipo são
   * migradas para o ID canônico preservando referências em movimentações.
   */
  async seedDefaultCategories(): Promise<void> {
    const now = nowISO()
    await this.transaction('rw', this.categorias, this.movimentacoes, async () => {
      const existentes = await this.categorias.toArray()
      const byId = new Map(existentes.map((c) => [c.categoria_id, c]))

      for (const canon of CANONICAL_CATEGORIES) {
        const atual = byId.get(canon.categoria_id)
        if (atual) continue

        const legados = existentes.filter(
          (c) =>
            (c.deletado_em === null || c.deletado_em === undefined) &&
            c.nome.trim().toLowerCase() === canon.nome.toLowerCase() &&
            !CANONICAL_CATEGORIES.some((k) => k.categoria_id === c.categoria_id)
        )

        for (const legado of legados) {
          // Migra referências e marca o registro legado como deletado (soft delete),
          // para que a substituição também seja sincronizada entre aparelhos.
          const afetadas = await this.movimentacoes
            .where('categoria_id')
            .equals(legado.categoria_id)
            .toArray()
          for (const mov of afetadas) {
            await this.movimentacoes.update(mov.transacao_id, {
              categoria_id: canon.categoria_id,
              atualizado_em: now,
              versao: (mov.versao || 1) + 1,
            })
          }
          await this.categorias.update(legado.categoria_id, {
            deletado_em: now,
            atualizado_em: now,
            versao: (legado.versao || 1) + 1,
          })
        }

        await this.categorias.add({
          categoria_id: canon.categoria_id,
          nome: canon.nome,
          tipo: canon.tipo,
          criado_em: legados[0]?.criado_em || now,
          atualizado_em: now,
          deletado_em: null,
          versao: 1,
        })
      }
    })
  }

  async updateSyncTimestamp(): Promise<void> {
    localStorage.setItem('ultimo_sync', nowISO())
  }

  getUltimoSync(): string | null {
    return localStorage.getItem('ultimo_sync')
  }
}

export const db = new FinanceiroDB()
