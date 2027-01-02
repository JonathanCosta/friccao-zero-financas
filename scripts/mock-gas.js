#!/usr/bin/env node
/**
 * Mock GAS Server — Simula o backend Google Apps Script localmente.
 * Contrato real: toda resposta tem `ok` booleano; autenticação falha com
 * `nao_autorizado`; ações provision | validar_token | renomear_dispositivo |
 * sync2 | lancar | resumo_semanal.
 *
 * Uso CLI: node scripts/mock-gas.js
 * Uso em testes: import { createMockGasServer } from './mock-gas.js'
 */

import http from 'node:http'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'

export const CANONICAL_CATEGORIES = [
  { categoria_id: 'cat-alimentacao', nome: 'Alimentação', tipo: 'saida' },
  { categoria_id: 'cat-transporte', nome: 'Transporte', tipo: 'saida' },
  { categoria_id: 'cat-moradia', nome: 'Moradia', tipo: 'saida' },
  { categoria_id: 'cat-saude', nome: 'Saúde', tipo: 'saida' },
  { categoria_id: 'cat-educacao', nome: 'Educação', tipo: 'saida' },
  { categoria_id: 'cat-lazer', nome: 'Lazer', tipo: 'saida' },
  { categoria_id: 'cat-assinaturas', nome: 'Assinaturas', tipo: 'saida' },
  { categoria_id: 'cat-compras', nome: 'Compras', tipo: 'saida' },
  { categoria_id: 'cat-mercado', nome: 'Mercado', tipo: 'saida' },
  { categoria_id: 'cat-salario', nome: 'Salário', tipo: 'entrada' },
  { categoria_id: 'cat-freelance', nome: 'Freelance', tipo: 'entrada' },
  { categoria_id: 'cat-investimentos', nome: 'Investimentos', tipo: 'entrada' },
  { categoria_id: 'cat-outros', nome: 'Outros', tipo: 'misto' },
]

const DEFAULT_DATA_FILE = new URL('./mock-gas-data.json', import.meta.url)

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex')
}

function nowISO() {
  return new Date().toISOString()
}

// Timestamp determinístico do registro canônico criado pelo servidor:
// qualquer seed/edição feita por um aparelho vence por LWW sem rejeição transitória.
const GENESIS_CANONICO = '1970-01-01T00:00:00.000Z'

function validarDataISO(valor) {
  if (typeof valor !== 'string') return false
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) &&
    d.getUTCMonth() === Number(m[2]) - 1 &&
    d.getUTCDate() === Number(m[3])
}

function validarTimestamp(valor, obrigatorio) {
  if (valor === null || valor === undefined || valor === '') return !obrigatorio
  if (typeof valor !== 'string') return false
  return Number.isFinite(new Date(valor).getTime())
}

function validarVersao(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1
}

function compararRecente(incoming, existing) {
  const vIn = Number(incoming.versao) || 1
  const vEx = Number(existing.versao) || 1
  if (vIn !== vEx) return vIn > vEx ? 1 : -1
  const tIn = new Date(incoming.atualizado_em || 0).getTime() || 0
  const tEx = new Date(existing.atualizado_em || 0).getTime() || 0
  if (tIn !== tEx) return tIn > tEx ? 1 : -1
  return 0
}

function timestampMs(valor) {
  if (!valor) return 0
  return new Date(valor).getTime() || 0
}

function ehRestauracaoExplicita(incoming, existing) {
  if (!incoming || !existing || !existing.deletado_em) return false
  if (incoming.deletado_em) return false
  const tRest = timestampMs(incoming.restaurado_em)
  const tDel = timestampMs(existing.deletado_em)
  if (!(tRest > 0 && tDel > 0 && tRest > tDel)) return false
  return compararRecente(incoming, existing) > 0
}

function chaveCategoriaNormalizada(nome, tipo) {
  return normalizarNomeCategoria(nome) + '|' + String(tipo || '')
}

function parseAuditoria(valor) {
  if (!valor || typeof valor !== 'string') return []
  try {
    const parsed = JSON.parse(valor)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function mesclarAuditoria(existente, incoming) {
  if (!incoming) return existente || ''
  if (!existente) return incoming
  if (String(existente) === String(incoming)) return String(existente)
  const ex = parseAuditoria(existente)
  const inc = parseAuditoria(incoming)
  if (ex.length === 0 && inc.length === 0) return String(existente)
  const saida = ex.slice()
  const vistos = new Set(saida.map((e) => JSON.stringify(e)))
  for (const evento of inc) {
    const chave = JSON.stringify(evento)
    if (!vistos.has(chave)) {
      vistos.add(chave)
      saida.push(evento)
    }
  }
  return JSON.stringify(saida)
}

function normalizarNomeCategoria(nome) {
  if (typeof nome !== 'string') return ''
  return nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function nomeCategoriaExibicao(nome) {
  return String(nome || '').replace(/\s+/g, ' ').trim()
}

function validarCategoria(cat) {
  if (!cat || typeof cat !== 'object') return 'registro_invalido'
  if (typeof cat.categoria_id !== 'string' || !cat.categoria_id || cat.categoria_id.length > 100) return 'categoria_id_invalido'
  if (typeof cat.nome !== 'string' || !cat.nome.trim() || cat.nome.length > 100) return 'nome_invalido'
  if (!['entrada', 'saida', 'misto'].includes(cat.tipo)) return 'tipo_invalido'
  if (!validarTimestamp(cat.criado_em, true)) return 'criado_em_invalido'
  if (!validarTimestamp(cat.atualizado_em, false)) return 'atualizado_em_invalido'
  if (cat.deletado_em && !validarTimestamp(cat.deletado_em, false)) return 'deletado_em_invalido'
  if (cat.versao !== undefined && !validarVersao(cat.versao)) return 'versao_invalida'
  return null
}

function validarMovimentacao(mov, categorias) {
  if (!mov || typeof mov !== 'object') return 'registro_invalido'
  if (typeof mov.transacao_id !== 'string' || !mov.transacao_id || mov.transacao_id.length > 100) return 'transacao_id_invalido'
  if (typeof mov.descricao !== 'string' || mov.descricao.length > 200) return 'descricao_invalida'
  if (typeof mov.valor !== 'number' || !Number.isFinite(mov.valor)) return 'valor_invalido'
  const cat = categorias.find((c) => c.categoria_id === mov.categoria_id)
  if (typeof mov.categoria_id !== 'string' || !mov.categoria_id || !cat || cat.deletado_em) return 'categoria_inexistente'
  if (!validarDataISO(mov.data_transacao)) return 'data_invalida'
  if (!validarTimestamp(mov.criado_em, true)) return 'criado_em_invalido'
  if (!validarTimestamp(mov.atualizado_em, true)) return 'atualizado_em_invalido'
  if (mov.deletado_em && !validarTimestamp(mov.deletado_em, false)) return 'deletado_em_invalido'
  if (mov.origem_registro !== undefined && (typeof mov.origem_registro !== 'string' || mov.origem_registro.length > 100)) return 'origem_invalida'
  if (mov.comprovante_url !== undefined && mov.comprovante_url !== null && (typeof mov.comprovante_url !== 'string' || mov.comprovante_url.length > 500)) return 'comprovante_invalido'
  if (mov.dispositivo_origem !== undefined && (typeof mov.dispositivo_origem !== 'string' || mov.dispositivo_origem.length > 100)) return 'dispositivo_origem_invalido'
  if (mov.versao !== undefined && !validarVersao(mov.versao)) return 'versao_invalida'
  return null
}

function payloadHashLancar(d) {
  // criado_em fora do hash: retry do mesmo conteúdo com timestamp novo é duplicado.
  const v = (x) => (x === undefined || x === null ? '' : String(x))
  const partes = [
    v(d.operacao || 'criar'), v(d.transacao_id), v(d.data_compra),
    v(d.valor_centavos), v(d.tipo), v(d.categoria), v(d.descricao),
    v(d.origem), v(d.criar_categoria), v(d.categoria_tipo),
  ]
  return sha256(partes.join('|'))
}

function jsonReply(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': 'http://localhost:5173',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  })
  res.end(body)
}

export async function createMockGasServer(options = {}) {
  const dataFile = options.dataFile || DEFAULT_DATA_FILE
  const dataPath = dataFile instanceof URL ? dataFile : new URL(dataFile)
  const masterKey = options.masterKey || null

  let banco = {
    dispositivos: [], categorias: [], movimentacoes: [],
    idempotencia: [], muses: [], seq: 0,
  }

  function carregar() {
    try {
      const raw = fs.readFileSync(dataPath, 'utf-8')
      const parsed = JSON.parse(raw)
      banco = {
        dispositivos: parsed.dispositivos || [],
        categorias: parsed.categorias || [],
        movimentacoes: parsed.movimentacoes || [],
        idempotencia: parsed.idempotencia || [],
        muses: parsed.muses || [],
        seq: Number(parsed.seq) || 0,
      }
    } catch {
      // mantém banco vazio
    }
    // Compatibilidade com arquivo local antigo: migra token em texto para hash.
    for (const d of banco.dispositivos) {
      if (d.token_acesso && !d.token_hash) d.token_hash = sha256(d.token_acesso)
      delete d.token_acesso
      if (!d.escopo) d.escopo = 'sync'
      if (d.revogado_em === undefined) d.revogado_em = null
    }
    if (options.muses && typeof options.muses === 'object') {
      for (const [muse, chave] of Object.entries(options.muses)) {
        if (!banco.muses.some((m) => m.muse === muse)) {
          banco.muses.push({
            muse, chave_hash: sha256(chave), escopo: 'criar_lancamento',
            criado_em: nowISO(), ultimo_uso_em: null, revogado_em: null,
          })
        }
      }
    }
    // Backfill de seq e seed canônico sem duplicar.
    for (const c of banco.categorias) if (!c.sequencia) c.sequencia = ++banco.seq
    for (const m of banco.movimentacoes) if (!m.sequencia) m.sequencia = ++banco.seq
    for (const canon of CANONICAL_CATEGORIES) {
      const porId = banco.categorias.find((c) => c.categoria_id === canon.categoria_id)
      if (porId) continue
      const agora = nowISO()
      const legados = banco.categorias.filter(
        (c) => !c.deletado_em &&
          !CANONICAL_CATEGORIES.some((k) => k.categoria_id === c.categoria_id) &&
          c.nome.trim().toLowerCase() === canon.nome.toLowerCase()
      )
      for (const legado of legados) {
        for (const m of banco.movimentacoes) {
          if (m.categoria_id === legado.categoria_id) {
            m.categoria_id = canon.categoria_id
            m.atualizado_em = agora
            m.versao = (m.versao || 1) + 1
            m.sequencia = ++banco.seq
          }
        }
        legado.deletado_em = agora
        legado.atualizado_em = agora
        legado.versao = (legado.versao || 1) + 1
        legado.sequencia = ++banco.seq
      }
      const base = legados[0]?.criado_em || GENESIS_CANONICO
      banco.categorias.push({
        categoria_id: canon.categoria_id, nome: canon.nome, tipo: canon.tipo,
        criado_em: base, atualizado_em: base,
        deletado_em: null, versao: 1, sequencia: ++banco.seq,
      })
    }
  }

  function salvar() {
    if (dataPath.protocol === 'file:') {
      fs.writeFileSync(dataPath, JSON.stringify(banco, null, 2))
    }
  }

  function temEscopo(escopo, necessario) {
    const lista = String(escopo || '').split(',').map((e) => e.trim())
    return lista.includes(necessario) || lista.includes('*')
  }

  function autenticarDispositivo(token) {
    if (!token || typeof token !== 'string') return null
    const hash = sha256(token)
    const disp = banco.dispositivos.find(
      (d) => d.token_hash === hash && !d.revogado_em &&
        temEscopo(d.escopo || 'sync', 'sync')
    )
    if (!disp) return null
    disp.ultimo_uso_em = nowISO()
    return disp
  }

  function autenticarMuse(chave, escopoNecessario) {
    if (!chave || typeof chave !== 'string') return null
    const hash = sha256(chave)
    const necessario = escopoNecessario || 'criar_lancamento'
    const muse = banco.muses.find(
      (m) => m.chave_hash === hash && !m.revogado_em &&
        temEscopo(m.escopo || '', necessario)
    )
    if (!muse) return null
    muse.ultimo_uso_em = nowISO()
    return muse
  }

  function handleProvision(dados) {
    // Mesmo contrato do GAS real: sem chave mestra configurada, provisionamento
    // é sempre recusado; com chave configurada, precisa ser igual.
    if (!masterKey || !dados.chave || dados.chave !== masterKey) {
      return { status: 200, body: { ok: false, erro: 'nao_autorizado' } }
    }
    const nome = String(dados.nome_dispositivo || 'Desconhecido').slice(0, 100)
    const agora = nowISO()
    const token = crypto.randomUUID()

    // Com token_atual válido (escopo sync, não revogado): reaproveita a linha,
    // troca token_hash, mantém dispositivo_id e devolve reaproveitado: true.
    const atual = dados.token_atual
      ? banco.dispositivos.find(
          (d) => d.token_hash === sha256(String(dados.token_atual)) && !d.revogado_em &&
            temEscopo(d.escopo || 'sync', 'sync')
        )
      : null
    if (atual) {
      atual.token_hash = sha256(token)
      atual.nome_dispositivo = nome
      atual.ultimo_uso_em = agora
      salvar()
      return {
        status: 200,
        body: {
          ok: true, sucesso: true, dispositivo_id: atual.dispositivo_id,
          token_acesso: token, escopo: 'sync', criado_em: agora,
          reaproveitado: true,
        },
      }
    }

    const dispositivoId = crypto.randomUUID()
    banco.dispositivos.push({
      dispositivo_id: dispositivoId,
      nome_dispositivo: nome,
      token_hash: sha256(token),
      criado_em: agora,
      ultimo_uso_em: agora,
      revogado_em: null,
      escopo: 'sync',
    })
    salvar()
    return {
      status: 200,
      body: {
        ok: true, sucesso: true, dispositivo_id: dispositivoId,
        token_acesso: token, escopo: 'sync', criado_em: agora,
        reaproveitado: false,
      },
    }
  }

  function handleValidarToken(dados) {
    const dispositivo = autenticarDispositivo(dados.token)
    if (!dispositivo) return { status: 200, body: { ok: false, erro: 'nao_autorizado' } }
    return {
      status: 200,
      body: {
        ok: true,
        dispositivo_id: dispositivo.dispositivo_id,
        nome_dispositivo: dispositivo.nome_dispositivo,
      },
    }
  }

  function handleRenomearDispositivo(dados) {
    const dispositivo = autenticarDispositivo(dados.token)
    if (!dispositivo) return { status: 200, body: { ok: false, erro: 'nao_autorizado' } }
    const nome = typeof dados.nome_dispositivo === 'string' || typeof dados.nome_dispositivo === 'number'
      ? String(dados.nome_dispositivo).trim()
      : ''
    if (!nome || nome.length > 100) {
      return { status: 200, body: { ok: false, erro: 'nome_invalido' } }
    }
    dispositivo.nome_dispositivo = nome
    dispositivo.ultimo_uso_em = nowISO()
    salvar()
    return {
      status: 200,
      body: {
        ok: true,
        dispositivo_id: dispositivo.dispositivo_id,
        nome_dispositivo: nome,
      },
    }
  }

  function handleSync2(dados) {
    const dispositivo = autenticarDispositivo(dados.token)
    if (!dispositivo) return { status: 200, body: { ok: false, erro: 'nao_autorizado' } }

    const seqState = { seq: banco.seq }
    const aceitos = { categorias: [], movimentacoes: [] }
    const rejeitados = { categorias: [], movimentacoes: [] }
    const mapeamentoCategorias = {}
    const push = dados.push || {}
    const catPush = Array.isArray(push.categorias) ? push.categorias : []
    const movPush = Array.isArray(push.movimentacoes) ? push.movimentacoes : []

    const indiceCategorias = new Map()
    for (const c of banco.categorias) {
      if (c.deletado_em) continue
      indiceCategorias.set(chaveCategoriaNormalizada(c.nome, c.tipo), c.categoria_id)
    }

    for (const cat of catPush) {
      const id = cat && typeof cat.categoria_id === 'string' ? cat.categoria_id : ''
      const motivo = validarCategoria(cat)
      if (motivo) { rejeitados.categorias.push({ id, motivo }); continue }
      const normalizada = {
        categoria_id: cat.categoria_id, nome: cat.nome, tipo: cat.tipo,
        criado_em: cat.criado_em, atualizado_em: cat.atualizado_em || cat.criado_em,
        deletado_em: cat.deletado_em || null, restaurado_em: cat.restaurado_em || null,
        versao: cat.versao || 1,
      }
      const idx = banco.categorias.findIndex((c) => c.categoria_id === id)
      const existente = idx >= 0 ? banco.categorias[idx] : null
      if (existente && existente.deletado_em && !normalizada.deletado_em &&
          !ehRestauracaoExplicita(normalizada, existente)) {
        rejeitados.categorias.push({ id, motivo: 'delete_wins' })
        continue
      }
      if (!normalizada.deletado_em) {
        const chave = chaveCategoriaNormalizada(normalizada.nome, normalizada.tipo)
        const dono = indiceCategorias.get(chave)
        if (dono && dono !== id) {
          mapeamentoCategorias[id] = dono
          rejeitados.categorias.push({
            id, motivo: 'categoria_duplicada', categoria_convergente: dono,
          })
          continue
        }
      }
      if (existente) {
        const cmp = compararRecente(normalizada, existente)
        if (cmp < 0) { rejeitados.categorias.push({ id, motivo: 'desatualizado' }); continue }
        if (cmp > 0) {
          if (!existente.deletado_em) {
            const chaveAntiga = chaveCategoriaNormalizada(existente.nome, existente.tipo)
            if (indiceCategorias.get(chaveAntiga) === id) indiceCategorias.delete(chaveAntiga)
          }
          normalizada.sequencia = ++seqState.seq
          banco.categorias[idx] = normalizada
        }
        aceitos.categorias.push(id)
      } else {
        normalizada.sequencia = ++seqState.seq
        banco.categorias.push(normalizada)
        aceitos.categorias.push(id)
      }
      if (!normalizada.deletado_em) {
        indiceCategorias.set(chaveCategoriaNormalizada(normalizada.nome, normalizada.tipo), id)
      }
    }

    for (const movOriginal of movPush) {
      const id = movOriginal && typeof movOriginal.transacao_id === 'string' ? movOriginal.transacao_id : ''
      let mov = movOriginal
      if (movOriginal && typeof movOriginal.categoria_id === 'string' &&
          mapeamentoCategorias[movOriginal.categoria_id]) {
        mov = { ...movOriginal, categoria_id: mapeamentoCategorias[movOriginal.categoria_id] }
      }
      const motivo = validarMovimentacao(mov, banco.categorias)
      if (motivo) { rejeitados.movimentacoes.push({ id, motivo }); continue }
      const idx = banco.movimentacoes.findIndex((m) => m.transacao_id === id)
      const existente = idx >= 0 ? banco.movimentacoes[idx] : null
      const normalizada = {
        transacao_id: mov.transacao_id, descricao: mov.descricao || '',
        valor: mov.valor, categoria_id: mov.categoria_id,
        data_transacao: mov.data_transacao, criado_em: mov.criado_em,
        atualizado_em: mov.atualizado_em, deletado_em: mov.deletado_em || null,
        restaurado_em: mov.restaurado_em || null,
        origem_registro: mov.origem_registro || 'manual',
        comprovante_url: mov.comprovante_url || '',
        dispositivo_origem: mov.dispositivo_origem || dispositivo.dispositivo_id || 'desconhecido',
        versao: mov.versao || 1,
        auditoria: mesclarAuditoria(existente ? existente.auditoria || '' : '', mov.auditoria || ''),
      }
      if (existente && existente.deletado_em && !normalizada.deletado_em &&
          !ehRestauracaoExplicita(normalizada, existente)) {
        rejeitados.movimentacoes.push({ id, motivo: 'delete_wins' })
        continue
      }
      if (existente) {
        const cmp = compararRecente(normalizada, existente)
        if (cmp < 0) { rejeitados.movimentacoes.push({ id, motivo: 'desatualizado' }); continue }
        if (cmp > 0) {
          normalizada.sequencia = ++seqState.seq
          banco.movimentacoes[idx] = normalizada
        }
        aceitos.movimentacoes.push(id)
      } else {
        normalizada.sequencia = ++seqState.seq
        banco.movimentacoes.push(normalizada)
        aceitos.movimentacoes.push(id)
      }
    }

    banco.seq = seqState.seq
    salvar()
    let cursorAnterior = Number(dados.cursor) || 0
    let cursorReset = false
    if (cursorAnterior > seqState.seq) {
      cursorAnterior = 0
      cursorReset = true
    }
    const alteracoes = {
      categorias: banco.categorias.filter((c) => c.sequencia > cursorAnterior),
      movimentacoes: banco.movimentacoes.filter((m) => m.sequencia > cursorAnterior)
        .map((m) => ({
          transacao_id: m.transacao_id, descricao: m.descricao, valor: m.valor,
          categoria_id: m.categoria_id, data_transacao: m.data_transacao,
          criado_em: m.criado_em, atualizado_em: m.atualizado_em,
          deletado_em: m.deletado_em, origem_registro: m.origem_registro,
          comprovante_url: m.comprovante_url, dispositivo_origem: m.dispositivo_origem,
          versao: m.versao, auditoria: m.auditoria || '',
        })),
    }
    return {
      status: 200,
      body: {
        ok: true, aceitos, rejeitados, mapeamento_categorias: mapeamentoCategorias,
        alteracoes, cursor: seqState.seq, cursor_reset: cursorReset,
        dispositivo_id: dispositivo.dispositivo_id,
      },
    }
  }

  function resolverCategoriaPorNome(nome) {
    const alvo = normalizarNomeCategoria(nome)
    if (!alvo) return null
    const cat = banco.categorias.find(
      (c) => !c.deletado_em && normalizarNomeCategoria(c.nome) === alvo
    )
    return cat ? cat.categoria_id : null
  }

  function resolverOuCriarCategoria(nome, criar, categoriaTipo, tipoLancamento) {
    const existente = resolverCategoriaPorNome(nome)
    if (existente) return { ok: true, id: existente, criada: false }
    if (!criar) return { ok: false, id: null, criada: false }
    const tipo = ['entrada', 'saida', 'misto'].includes(categoriaTipo)
      ? categoriaTipo
      : (tipoLancamento === 'entrada' ? 'entrada' : 'saida')
    const agora = nowISO()
    const nova = {
      categoria_id: 'cat-' + crypto.randomUUID(),
      nome: nomeCategoriaExibicao(nome),
      tipo,
      criado_em: agora,
      atualizado_em: agora,
      deletado_em: null,
      versao: 1,
      sequencia: ++banco.seq,
    }
    banco.categorias.push(nova)
    return { ok: true, id: nova.categoria_id, criada: true }
  }

  function validarLancamento(d, operacao) {
    if (typeof d.idempotency_key !== 'string' || !d.idempotency_key || d.idempotency_key.length > 200) return 'idempotency_key_invalida'
    if (typeof d.origem !== 'string' || !d.origem.trim() || d.origem.length > 100) return 'origem_invalida'
    if (!validarTimestamp(d.criado_em, true)) return 'criado_em_invalido'
    if (operacao === 'cancelar') {
      if (typeof d.transacao_id !== 'string' || !d.transacao_id || d.transacao_id.length > 100) return 'transacao_id_invalido'
      return null
    }
    if (operacao === 'corrigir') {
      if (typeof d.transacao_id !== 'string' || !d.transacao_id || d.transacao_id.length > 100) return 'transacao_id_invalido'
    }
    if (!validarDataISO(d.data_compra)) return 'data_compra_invalida'
    if (typeof d.valor_centavos !== 'number' || !Number.isFinite(d.valor_centavos) ||
        !Number.isInteger(d.valor_centavos) || d.valor_centavos <= 0) return 'valor_centavos_invalido'
    if (d.tipo !== 'saida' && d.tipo !== 'entrada') return 'tipo_invalido'
    if (typeof d.categoria !== 'string' || !d.categoria.trim() || d.categoria.length > 100) return 'categoria_invalida'
    if (d.criar_categoria !== undefined && d.criar_categoria !== null && typeof d.criar_categoria !== 'boolean') return 'criar_categoria_invalido'
    if (d.categoria_tipo !== undefined && d.categoria_tipo !== null &&
        !['entrada', 'saida', 'misto'].includes(d.categoria_tipo)) return 'categoria_tipo_invalido'
    if (d.descricao !== undefined && d.descricao !== null &&
        (typeof d.descricao !== 'string' || d.descricao.length > 200)) return 'descricao_invalida'
    return null
  }

  function handleLancar(dados) {
    const muse = autenticarMuse(dados.chave_muse, 'criar_lancamento')
    if (!muse) return { status: 200, body: { ok: false, erro: 'nao_autorizado' } }

    const operacao = dados.operacao || 'criar'
    if (!['criar', 'corrigir', 'cancelar'].includes(operacao)) {
      return { status: 200, body: { ok: false, erro: 'operacao_invalida' } }
    }
    if (typeof dados.idempotency_key !== 'string' || !dados.idempotency_key || dados.idempotency_key.length > 200) {
      return { status: 200, body: { ok: false, erro: 'dados_invalidos', motivo: 'idempotency_key_invalida' } }
    }

    const hash = payloadHashLancar(dados)
    const idem = banco.idempotencia.find((i) => i.idempotency_key === dados.idempotency_key)
    if (idem) {
      if (idem.payload_hash === hash) {
        return {
          status: 200,
          body: { ok: true, status: 'duplicado', transacao_id: idem.transacao_id, sequencia: idem.sequencia },
        }
      }
      return {
        status: 200,
        body: {
          ok: false, status: 'conflito', erro: 'conflito_idempotencia',
          transacao_id: idem.transacao_id, sequencia: idem.sequencia,
        },
      }
    }

    const motivo = validarLancamento(dados, operacao)
    if (motivo) return { status: 200, body: { ok: false, erro: 'dados_invalidos', motivo } }

    if (operacao === 'criar') {
      const resolvida = resolverOuCriarCategoria(
        dados.categoria, dados.criar_categoria === true, dados.categoria_tipo, dados.tipo
      )
      if (!resolvida.ok) return { status: 200, body: { ok: false, erro: 'categoria_inexistente' } }
      const categoriaId = resolvida.id
      const transacaoId = crypto.randomUUID()
      const sequencia = ++banco.seq
      const agora = nowISO()
      banco.movimentacoes.push({
        transacao_id: transacaoId, descricao: dados.descricao || '',
        valor: (dados.tipo === 'entrada' ? Math.abs(dados.valor_centavos) : -Math.abs(dados.valor_centavos)) / 100, categoria_id: categoriaId,
        data_transacao: dados.data_compra, criado_em: dados.criado_em,
        atualizado_em: agora, deletado_em: null, origem_registro: dados.origem,
        comprovante_url: '', dispositivo_origem: 'muse:' + muse.muse,
        versao: 1, sequencia, auditoria: '',
      })
      banco.idempotencia.push({
        idempotency_key: dados.idempotency_key, payload_hash: hash,
        transacao_id: transacaoId, sequencia, criado_em: agora,
      })
      salvar()
      return { status: 200, body: { ok: true, status: 'criado', transacao_id: transacaoId, sequencia } }
    }

    const mov = banco.movimentacoes.find((m) => m.transacao_id === dados.transacao_id)
    if (!mov) return { status: 200, body: { ok: false, erro: 'transacao_inexistente' } }

    if (operacao === 'cancelar') {
      if (mov.deletado_em) return { status: 200, body: { ok: false, erro: 'transacao_ja_cancelada' } }
      const sequencia = ++banco.seq
      const agora = nowISO()
      let auditoria = []
      try { auditoria = JSON.parse(mov.auditoria || '[]') } catch { auditoria = [] }
      if (!Array.isArray(auditoria)) auditoria = []
      auditoria.push({
        operacao: 'cancelar', idempotency_key: dados.idempotency_key,
        origem: dados.origem, muse: muse.muse, criado_em: dados.criado_em,
        registrado_em: agora, versao_anterior: mov.versao,
      })
      mov.deletado_em = agora
      mov.atualizado_em = agora
      mov.versao = (mov.versao || 1) + 1
      mov.sequencia = sequencia
      mov.auditoria = JSON.stringify(auditoria)
      banco.idempotencia.push({
        idempotency_key: dados.idempotency_key, payload_hash: hash,
        transacao_id: mov.transacao_id, sequencia, criado_em: agora,
      })
      salvar()
      return { status: 200, body: { ok: true, status: 'criado', transacao_id: mov.transacao_id, sequencia } }
    }

    // corrigir
    if (mov.deletado_em) return { status: 200, body: { ok: false, erro: 'transacao_cancelada' } }
    const resolvida = resolverOuCriarCategoria(
      dados.categoria, dados.criar_categoria === true, dados.categoria_tipo, dados.tipo
    )
    if (!resolvida.ok) return { status: 200, body: { ok: false, erro: 'categoria_inexistente' } }
    const categoriaId = resolvida.id
    const sequencia = ++banco.seq
    const agora = nowISO()
    let auditoria = []
    try { auditoria = JSON.parse(mov.auditoria || '[]') } catch { auditoria = [] }
    if (!Array.isArray(auditoria)) auditoria = []
    auditoria.push({
      operacao: 'corrigir', idempotency_key: dados.idempotency_key,
      origem: dados.origem, muse: muse.muse, criado_em: dados.criado_em,
      registrado_em: agora, versao_anterior: mov.versao,
      valor_anterior: mov.valor, data_anterior: mov.data_transacao,
      categoria_anterior: mov.categoria_id, descricao_anterior: mov.descricao,
    })
    mov.descricao = dados.descricao || ''
    mov.valor = (dados.tipo === 'entrada' ? Math.abs(dados.valor_centavos) : -Math.abs(dados.valor_centavos)) / 100
    mov.categoria_id = categoriaId
    mov.data_transacao = dados.data_compra
    mov.atualizado_em = agora
    mov.versao = (mov.versao || 1) + 1
    mov.sequencia = sequencia
    mov.auditoria = JSON.stringify(auditoria)
    banco.idempotencia.push({
      idempotency_key: dados.idempotency_key, payload_hash: hash,
      transacao_id: mov.transacao_id, sequencia, criado_em: agora,
    })
    salvar()
    return { status: 200, body: { ok: true, status: 'criado', transacao_id: mov.transacao_id, sequencia } }
  }

  function hojeSaoPaulo() {
    const partes = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date())
    const porTipo = Object.fromEntries(partes.map((p) => [p.type, p.value]))
    return `${porTipo.year}-${porTipo.month}-${porTipo.day}`
  }

  function somarDiasISO(dataISO, dias) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataISO)
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    d.setUTCDate(d.getUTCDate() + dias)
    const ano = d.getUTCFullYear()
    const mes = String(d.getUTCMonth() + 1).padStart(2, '0')
    const dia = String(d.getUTCDate()).padStart(2, '0')
    return `${ano}-${mes}-${dia}`
  }

  function semanaDeReferencia(dataISO) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataISO)
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    const diaSemana = d.getUTCDay()
    const deslocamentoSegunda = (diaSemana + 6) % 7
    const inicio = somarDiasISO(dataISO, -deslocamentoSegunda)
    const fim = somarDiasISO(inicio, 6)
    return { inicio, fim }
  }

  function handleResumoSemanal(dados) {
    const muse = autenticarMuse(dados.chave_muse, 'leitura_resumo')
    if (!muse) return { status: 200, body: { ok: false, erro: 'nao_autorizado' } }

    let referencia
    if (dados.semana_inicio !== undefined && dados.semana_inicio !== null && dados.semana_inicio !== '') {
      referencia = dados.semana_inicio
    } else if (dados.data_referencia !== undefined && dados.data_referencia !== null && dados.data_referencia !== '') {
      referencia = dados.data_referencia
    } else {
      referencia = hojeSaoPaulo()
    }
    if (typeof referencia !== 'string' || !validarDataISO(referencia)) {
      return { status: 200, body: { ok: false, erro: 'data_invalida' } }
    }

    const semana = semanaDeReferencia(referencia)
    const semanaAnterior = semanaDeReferencia(somarDiasISO(semana.inicio, -7))

    const nomesCategorias = new Map()
    for (const c of banco.categorias) {
      if (c.categoria_id) nomesCategorias.set(c.categoria_id, c.nome)
    }

    const totais = {
      entradas_centavos: 0, saidas_centavos: 0, saldo_centavos: 0, lancamentos: 0,
    }
    const totaisAnterior = { entradas_centavos: 0, saidas_centavos: 0 }
    const catAtual = new Map()
    const catAnterior = new Map()
    const origemMap = new Map()
    const gastos = []

    for (const mov of banco.movimentacoes) {
      if (mov.deletado_em) continue
      const data = typeof mov.data_transacao === 'string'
        ? mov.data_transacao.slice(0, 10)
        : ''
      if (!validarDataISO(data)) continue

      const naAtual = data >= semana.inicio && data <= semana.fim
      const naAnterior = data >= semanaAnterior.inicio && data <= semanaAnterior.fim
      if (!naAtual && !naAnterior) continue

      const valorNum = typeof mov.valor === 'number' ? mov.valor : Number(mov.valor)
      const centavos = !Number.isFinite(valorNum) || valorNum === 0
        ? 0
        : Math.round(valorNum * 100)
      const categoria = nomesCategorias.get(mov.categoria_id) || 'Sem categoria'
      const tipo = centavos > 0 ? 'entrada' : 'saida'
      const absoluto = Math.abs(centavos)
      const chaveCategoria = `${categoria}|${tipo}`

      if (naAnterior) {
        if (tipo === 'entrada') totaisAnterior.entradas_centavos += absoluto
        else totaisAnterior.saidas_centavos += absoluto
        catAnterior.set(chaveCategoria, (catAnterior.get(chaveCategoria) || 0) + absoluto)
      }

      if (!naAtual) continue

      totais.lancamentos++
      if (tipo === 'entrada') {
        totais.entradas_centavos += absoluto
      } else {
        totais.saidas_centavos += absoluto
        gastos.push({
          data, descricao: mov.descricao || '', categoria, valor_centavos: absoluto,
        })
      }

      if (!catAtual.has(chaveCategoria)) {
        catAtual.set(chaveCategoria, {
          categoria, tipo, total_centavos: 0, lancamentos: 0,
        })
      }
      const itemCat = catAtual.get(chaveCategoria)
      itemCat.total_centavos += absoluto
      itemCat.lancamentos++

      const origem = mov.origem_registro || mov.dispositivo_origem || 'desconhecido'
      if (!origemMap.has(origem)) {
        origemMap.set(origem, { origem, lancamentos: 0, saidas_centavos: 0 })
      }
      const itemOrigem = origemMap.get(origem)
      itemOrigem.lancamentos++
      if (tipo === 'saida') itemOrigem.saidas_centavos += absoluto
    }

    totais.saldo_centavos = totais.entradas_centavos - totais.saidas_centavos

    const por_categoria = Array.from(catAtual.entries()).map(([chave, item]) => ({
      categoria: item.categoria,
      tipo: item.tipo,
      total_centavos: item.total_centavos,
      lancamentos: item.lancamentos,
      delta_centavos_vs_anterior: item.total_centavos - (catAnterior.get(chave) || 0),
    }))
    por_categoria.sort((a, b) => {
      if (a.tipo !== b.tipo) return a.tipo === 'saida' ? -1 : 1
      if (b.total_centavos !== a.total_centavos) return b.total_centavos - a.total_centavos
      return a.categoria < b.categoria ? -1 : (a.categoria > b.categoria ? 1 : 0)
    })

    gastos.sort((a, b) => {
      if (b.valor_centavos !== a.valor_centavos) return b.valor_centavos - a.valor_centavos
      if (a.data !== b.data) return a.data < b.data ? -1 : 1
      return a.descricao < b.descricao ? -1 : (a.descricao > b.descricao ? 1 : 0)
    })
    const maiores_gastos = gastos.slice(0, 5)

    const por_origem = Array.from(origemMap.values())
    por_origem.sort((a, b) => {
      if (b.saidas_centavos !== a.saidas_centavos) return b.saidas_centavos - a.saidas_centavos
      if (b.lancamentos !== a.lancamentos) return b.lancamentos - a.lancamentos
      return a.origem < b.origem ? -1 : (a.origem > b.origem ? 1 : 0)
    })

    const deltaSaidas = totais.saidas_centavos - totaisAnterior.saidas_centavos
    let percentual = null
    if (totaisAnterior.saidas_centavos > 0) {
      percentual = Math.round((deltaSaidas / totaisAnterior.saidas_centavos) * 10000) / 100
    } else if (totais.saidas_centavos === 0) {
      percentual = 0
    }

    return {
      status: 200,
      body: {
        ok: true,
        semana,
        semana_anterior: semanaAnterior,
        totais,
        comparacao: {
          saidas_centavos_delta: deltaSaidas,
          saidas_percentual: percentual,
        },
        por_categoria,
        maiores_gastos,
        por_origem,
      },
    }
  }

  carregar()

  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': 'http://localhost:5173',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      })
      res.end()
      return
    }
    if (req.method === 'GET') {
      jsonReply(res, 200, { ok: true, status: 'ok', app: 'Financeiro PWA' })
      return
    }
    if (req.method !== 'POST') {
      jsonReply(res, 405, { ok: false, erro: 'metodo_nao_permitido' })
      return
    }
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      let dados
      try {
        dados = JSON.parse(body)
      } catch {
        jsonReply(res, 400, { ok: false, erro: 'requisicao_invalida' })
        return
      }
      if (!dados.chave_muse) {
        const q = new URL(req.url, 'http://localhost').searchParams.get('chave_muse')
        if (q) dados.chave_muse = q
      }
      const action = dados.action || ''
      let saida
      if (action === 'provision') saida = handleProvision(dados)
      else if (action === 'validar_token') saida = handleValidarToken(dados)
      else if (action === 'renomear_dispositivo') saida = handleRenomearDispositivo(dados)
      else if (action === 'sync2') saida = handleSync2(dados)
      else if (action === 'lancar') saida = handleLancar(dados)
      else if (action === 'resumo_semanal') saida = handleResumoSemanal(dados)
      else saida = { status: 200, body: { ok: false, erro: 'acao_invalida' } }
      jsonReply(res, saida.status, saida.body)
    })
  })

  const port = options.port === undefined ? 0 : options.port
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  const endereco = server.address()
  const url = `http://127.0.0.1:${endereco.port}`
  return {
    server, url, port: endereco.port, banco, dataPath, salvar,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const muses = process.env.MOCK_MUSES ? JSON.parse(process.env.MOCK_MUSES) : undefined
  const masterKey = process.env.MOCK_MASTER_KEY || 'teste123'
  const srv = await createMockGasServer({ port: 3100, muses, masterKey })
  console.log(`[MOCK] Servidor GAS simulado ativo em ${srv.url}`)
}
