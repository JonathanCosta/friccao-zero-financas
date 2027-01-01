#!/usr/bin/env node
/**
 * Testes automatizados da evolução multi-device + endpoint das Muses.
 * Usa o mock GAS real (scripts/mock-gas.js), sem planilha real.
 * Executar: node scripts/test-evolution.mjs
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createMockGasServer, CANONICAL_CATEGORIES } from './mock-gas.js'
import {
  DEV_MOCK_GAS_URL,
  resolveGasUrl,
  validateGasUrl,
} from '../frontend/src/utils/gasUrl.js'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(DIR, '..')
const TMP = '/tmp/opencode'
fs.mkdirSync(TMP, { recursive: true })

let contador = 0
async function novoMock(opcoes = {}) {
  const arquivo = path.join(TMP, `dimdim-test-${process.pid}-${++contador}.json`)
  if (fs.existsSync(arquivo)) fs.unlinkSync(arquivo)
  const srv = await createMockGasServer({
    dataFile: pathToFileURL(arquivo),
    muses: { 'muse-teste': 'chave-muse-teste' },
    masterKey: 'dev',
    ...opcoes,
  })
  return srv
}

async function post(srv, payload) {
  const res = await fetch(srv.url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(payload),
  })
  return res.json()
}

async function provisionar(srv) {
  const r = await post(srv, { action: 'provision', chave: 'dev', nome_dispositivo: 'teste' })
  assert.equal(r.ok, true)
  assert.ok(r.token_acesso)
  return r.token_acesso
}

test('contrato de erro: ok booleano e nao_autorizado', async () => {
  const srv = await novoMock()
  try {
    const acao = await post(srv, { action: 'desconhecida' })
    assert.equal(acao.ok, false)
    assert.equal(acao.erro, 'acao_invalida')

    const semChave = await post(srv, { action: 'provision', nome_dispositivo: 'x' })
    assert.equal(semChave.ok, false)
    assert.equal(semChave.erro, 'nao_autorizado')

    const syncSemToken = await post(srv, { action: 'sync2', token: 'invalido', push: {}, cursor: 0 })
    assert.equal(syncSemToken.ok, false)
    assert.equal(syncSemToken.erro, 'nao_autorizado')

    const lancarSemChave = await post(srv, { action: 'lancar' })
    assert.equal(lancarSemChave.ok, false)
    assert.equal(lancarSemChave.erro, 'nao_autorizado')
  } finally {
    await srv.close()
  }
})

test('categoria Mercado canônica com ID fixo e igual em toda instalação', async () => {
  const srv1 = await novoMock()
  const srv2 = await novoMock()
  try {
    const token1 = await provisionar(srv1)
    const token2 = await provisionar(srv2)
    const r1 = await post(srv1, { action: 'sync2', token: token1, push: {}, cursor: 0 })
    const r2 = await post(srv2, { action: 'sync2', token: token2, push: {}, cursor: 0 })
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)
    const m1 = r1.alteracoes.categorias.find((c) => c.nome === 'Mercado')
    const m2 = r2.alteracoes.categorias.find((c) => c.nome === 'Mercado')
    assert.ok(m1)
    assert.equal(m1.categoria_id, 'cat-mercado')
    assert.equal(m1.tipo, 'saida')
    assert.equal(m2.categoria_id, m1.categoria_id)

    const fonteFrontend = fs.readFileSync(path.join(ROOT, 'frontend/src/db/canonical.ts'), 'utf-8')
    for (const c of CANONICAL_CATEGORIES) {
      assert.ok(fonteFrontend.includes(`'${c.categoria_id}'`), `ID ausente no frontend: ${c.categoria_id}`)
    }
  } finally {
    await srv1.close()
    await srv2.close()
  }
})

test('dois dispositivos convergem e soft delete propaga', async () => {
  const srv = await novoMock()
  try {
    const tokenA = await provisionar(srv)
    const tokenB = await provisionar(srv)
    const pullInicialA = await post(srv, { action: 'sync2', token: tokenA, push: {}, cursor: 0 })
    let cursorA = pullInicialA.cursor
    const pullInicialB = await post(srv, { action: 'sync2', token: tokenB, push: {}, cursor: 0 })
    let cursorB = pullInicialB.cursor

    const agora = new Date().toISOString()
    const mov = {
      transacao_id: 'mov-convergencia',
      descricao: 'Mercado da semana',
      valor: -87.5,
      categoria_id: 'cat-mercado',
      data_transacao: '2026-12-29',
      criado_em: agora,
      atualizado_em: agora,
      deletado_em: null,
      origem_registro: 'manual',
      comprovante_url: '',
      dispositivo_origem: 'device-A',
      versao: 1,
    }

    const pushA = await post(srv, {
      action: 'sync2', token: tokenA, cursor: cursorA,
      push: { categorias: [], movimentacoes: [mov] },
    })
    assert.equal(pushA.ok, true)
    assert.deepEqual(pushA.aceitos.movimentacoes, ['mov-convergencia'])
    cursorA = pushA.cursor

    const pullB = await post(srv, { action: 'sync2', token: tokenB, push: {}, cursor: cursorB })
    cursorB = pullB.cursor
    const movEmB = pullB.alteracoes.movimentacoes.find((m) => m.transacao_id === 'mov-convergencia')
    assert.ok(movEmB)
    assert.equal(movEmB.descricao, 'Mercado da semana')
    assert.equal(movEmB.dispositivo_origem, 'device-A')

    const atualizado = new Date(Date.now() + 2000).toISOString()
    const bEditado = { ...movEmB, descricao: 'Mercado corrigido', valor: -90, atualizado_em: atualizado, dispositivo_origem: 'device-B', versao: 2 }
    const pushB = await post(srv, {
      action: 'sync2', token: tokenB, cursor: cursorB,
      push: { categorias: [], movimentacoes: [bEditado] },
    })
    assert.equal(pushB.ok, true)
    assert.deepEqual(pushB.aceitos.movimentacoes, ['mov-convergencia'])
    cursorB = pushB.cursor

    const pushAntigoA = await post(srv, {
      action: 'sync2', token: tokenA, cursor: cursorA,
      push: { categorias: [], movimentacoes: [mov] },
    })
    assert.equal(pushAntigoA.rejeitados.movimentacoes[0].motivo, 'desatualizado')

    const pullA = await post(srv, { action: 'sync2', token: tokenA, push: {}, cursor: cursorA })
    cursorA = pullA.cursor
    const movEmA = pullA.alteracoes.movimentacoes.find((m) => m.transacao_id === 'mov-convergencia')
    assert.equal(movEmA.descricao, 'Mercado corrigido')
    assert.equal(movEmA.versao, 2)
    assert.equal(movEmA.dispositivo_origem, 'device-B')

    const deletadoEm = new Date(Date.now() + 4000).toISOString()
    const bDeletado = { ...movEmA, deletado_em: deletadoEm, atualizado_em: deletadoEm, versao: 3 }
    const pushDelete = await post(srv, {
      action: 'sync2', token: tokenB, cursor: cursorB,
      push: { categorias: [], movimentacoes: [bDeletado] },
    })
    assert.deepEqual(pushDelete.aceitos.movimentacoes, ['mov-convergencia'])
    cursorB = pushDelete.cursor

    const pullDeleteA = await post(srv, { action: 'sync2', token: tokenA, push: {}, cursor: cursorA })
    const deletadoEmA = pullDeleteA.alteracoes.movimentacoes.find((m) => m.transacao_id === 'mov-convergencia')
    assert.equal(deletadoEmA.deletado_em, deletadoEm)
    assert.equal(deletadoEmA.versao, 3)
  } finally {
    await srv.close()
  }
})

test('endpoint lancar: idempotência, conflito de chave, correção e cancelamento', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)
    const pull = await post(srv, { action: 'sync2', token, push: {}, cursor: 0 })
    let cursor = pull.cursor

    const base = {
      action: 'lancar',
      chave_muse: 'chave-muse-teste',
      idempotency_key: 'idem-001',
      data_compra: '2026-12-29',
      valor_centavos: 1234,
      tipo: 'saida',
      categoria: 'Mercado',
      descricao: 'Mercado',
      origem: 'muse-teste',
      criado_em: '2026-12-29T12:00:00.000Z',
    }

    const criado = await post(srv, base)
    assert.equal(criado.ok, true)
    assert.equal(criado.status, 'criado')
    assert.ok(criado.transacao_id)
    assert.ok(criado.sequencia > 0)
    const qtdAntes = srv.banco.movimentacoes.length

    const duplicado = await post(srv, base)
    assert.equal(duplicado.ok, true)
    assert.equal(duplicado.status, 'duplicado')
    assert.equal(duplicado.transacao_id, criado.transacao_id)
    assert.equal(srv.banco.movimentacoes.length, qtdAntes)

    // Retry do mesmo conteúdo com criado_em novo continua sendo duplicado.
    const retryTimestampNovo = await post(srv, { ...base, criado_em: '2026-12-29T12:05:00.000Z' })
    assert.equal(retryTimestampNovo.ok, true)
    assert.equal(retryTimestampNovo.status, 'duplicado')
    assert.equal(retryTimestampNovo.transacao_id, criado.transacao_id)
    assert.equal(srv.banco.movimentacoes.length, qtdAntes)

    const conflito = await post(srv, { ...base, valor_centavos: 9999 })
    assert.equal(conflito.status, 'conflito')
    assert.equal(conflito.ok, false)
    assert.equal(conflito.erro, 'conflito_idempotencia')

    const pullLanc = await post(srv, { action: 'sync2', token, push: {}, cursor })
    cursor = pullLanc.cursor
    const movLanc = pullLanc.alteracoes.movimentacoes.find((m) => m.transacao_id === criado.transacao_id)
    assert.ok(movLanc)
    assert.equal(movLanc.valor, -12.34)
    assert.equal(movLanc.categoria_id, 'cat-mercado')
    assert.equal(movLanc.origem_registro, 'muse-teste')
    assert.equal(movLanc.dispositivo_origem, 'muse:muse-teste')

    const correcao = {
      ...base,
      idempotency_key: 'idem-002',
      operacao: 'corrigir',
      transacao_id: criado.transacao_id,
      valor_centavos: 2000,
      descricao: 'Mercado corrigido',
    }
    const corrigido = await post(srv, correcao)
    assert.equal(corrigido.ok, true)
    assert.equal(corrigido.status, 'criado')
    assert.equal(corrigido.transacao_id, criado.transacao_id)
    const correcaoDuplicada = await post(srv, correcao)
    assert.equal(correcaoDuplicada.status, 'duplicado')

    const pullCorr = await post(srv, { action: 'sync2', token, push: {}, cursor })
    cursor = pullCorr.cursor
    const movCorr = pullCorr.alteracoes.movimentacoes.find((m) => m.transacao_id === criado.transacao_id)
    assert.equal(movCorr.valor, -20)
    assert.equal(movCorr.versao, 2)
    assert.equal(movCorr.descricao, 'Mercado corrigido')

    const cancelamento = {
      action: 'lancar',
      chave_muse: 'chave-muse-teste',
      idempotency_key: 'idem-003',
      operacao: 'cancelar',
      transacao_id: criado.transacao_id,
      origem: 'muse-teste',
      criado_em: '2026-12-29T12:10:00.000Z',
    }
    const cancelado = await post(srv, cancelamento)
    assert.equal(cancelado.ok, true)
    assert.equal(cancelado.status, 'criado')
    const canceladoDup = await post(srv, cancelamento)
    assert.equal(canceladoDup.status, 'duplicado')

    const pullCancel = await post(srv, { action: 'sync2', token, push: {}, cursor })
    const movCancel = pullCancel.alteracoes.movimentacoes.find((m) => m.transacao_id === criado.transacao_id)
    assert.ok(movCancel.deletado_em)
    assert.equal(movCancel.versao, 3)

    const auditoria = JSON.parse(srv.banco.movimentacoes.find((m) => m.transacao_id === criado.transacao_id).auditoria)
    assert.equal(auditoria.length, 2)
    assert.equal(auditoria[0].operacao, 'corrigir')
    assert.equal(auditoria[1].operacao, 'cancelar')
  } finally {
    await srv.close()
  }
})

test('endpoint lancar: categoria customizada, normalização e erro sem flag', async () => {
  const srv = await novoMock()
  const normalizar = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase()
  try {
    const token = await provisionar(srv)
    const pull = await post(srv, { action: 'sync2', token, push: {}, cursor: 0 })
    let cursor = pull.cursor
    const base = {
      action: 'lancar',
      chave_muse: 'chave-muse-teste',
      data_compra: '2026-12-29',
      valor_centavos: 2500,
      tipo: 'saida',
      descricao: 'Feira da semana',
      origem: 'muse-teste',
      criado_em: '2026-12-29T12:00:00.000Z',
    }

    const criado = await post(srv, {
      ...base,
      idempotency_key: 'idem-cat-001',
      categoria: 'Feira Orgânica',
      criar_categoria: true,
      categoria_tipo: 'saida',
    })
    assert.equal(criado.ok, true)
    assert.equal(criado.status, 'criado')

    const cat = srv.banco.categorias.find((c) => normalizar(c.nome) === 'feira organica')
    assert.ok(cat)
    assert.ok(cat.categoria_id && cat.categoria_id.startsWith('cat-'))
    assert.equal(cat.tipo, 'saida')
    assert.equal(cat.deletado_em, null)
    assert.ok(cat.criado_em)
    assert.ok(cat.atualizado_em)
    assert.ok(cat.sequencia > 0)

    const pullCat = await post(srv, { action: 'sync2', token, push: {}, cursor })
    cursor = pullCat.cursor
    const catNoSync = pullCat.alteracoes.categorias.find((c) => c.categoria_id === cat.categoria_id)
    assert.ok(catNoSync)
    assert.equal(catNoSync.nome, 'Feira Orgânica')

    const repetido = await post(srv, {
      ...base,
      idempotency_key: 'idem-cat-002',
      categoria: '  FEIRA   organica ',
      criar_categoria: true,
    })
    assert.equal(repetido.ok, true)
    assert.equal(
      srv.banco.categorias.filter((c) => normalizar(c.nome) === 'feira organica').length,
      1
    )
    const movRepetido = srv.banco.movimentacoes.find((m) => m.transacao_id === repetido.transacao_id)
    assert.equal(movRepetido.categoria_id, cat.categoria_id)

    const desconhecida = await post(srv, {
      ...base,
      idempotency_key: 'idem-cat-003',
      categoria: 'Categoria Sem Flag XYZ',
    })
    assert.equal(desconhecida.ok, false)
    assert.equal(desconhecida.erro, 'categoria_inexistente')
    assert.equal(
      srv.banco.categorias.filter((c) => normalizar(c.nome) === 'categoria sem flag xyz').length,
      0
    )

    const correcao = await post(srv, {
      ...base,
      idempotency_key: 'idem-cat-004',
      operacao: 'corrigir',
      transacao_id: criado.transacao_id,
      categoria: 'Categoria Corrigida',
      criar_categoria: true,
      categoria_tipo: 'misto',
      descricao: 'Corrigida com categoria nova',
    })
    assert.equal(correcao.ok, true)
    const catCorrigida = srv.banco.categorias.find((c) => normalizar(c.nome) === 'categoria corrigida')
    assert.ok(catCorrigida)
    assert.equal(catCorrigida.tipo, 'misto')
    const movCorrigido = srv.banco.movimentacoes.find((m) => m.transacao_id === criado.transacao_id)
    assert.equal(movCorrigido.categoria_id, catCorrigida.categoria_id)
  } finally {
    await srv.close()
  }
})

test('sync2: cursor acima da sequência atual reseta e reenvia desde o início', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)
    const agora = new Date().toISOString()
    const primeiro = await post(srv, {
      action: 'sync2', token, cursor: 0,
      push: {
        categorias: [], movimentacoes: [{
          transacao_id: 'mov-antes-limpeza', descricao: 'Antes', valor: -10,
          categoria_id: 'cat-mercado', data_transacao: '2026-12-29',
          criado_em: agora, atualizado_em: agora, deletado_em: null,
          origem_registro: 'manual', comprovante_url: '',
          dispositivo_origem: 'device-a', versao: 1,
        }],
      },
    })
    assert.equal(primeiro.ok, true)
    const cursorAntigo = primeiro.cursor + 1000

    // Simula planilha limpa/reconstruída: sequência do servidor recomeça.
    srv.banco.categorias = []
    srv.banco.movimentacoes = []
    srv.banco.seq = 0

    const catNova = {
      categoria_id: 'cat-pos-limpeza', nome: 'Pós limpeza', tipo: 'saida',
      criado_em: agora, atualizado_em: agora, deletado_em: null, versao: 1,
    }
    const movNovo = {
      transacao_id: 'mov-pos-limpeza', descricao: 'Depois', valor: -20,
      categoria_id: 'cat-pos-limpeza', data_transacao: '2026-12-29',
      criado_em: agora, atualizado_em: agora, deletado_em: null,
      origem_registro: 'manual', comprovante_url: '',
      dispositivo_origem: 'device-a', versao: 1,
    }
    const reset = await post(srv, {
      action: 'sync2', token, cursor: cursorAntigo,
      push: { categorias: [catNova], movimentacoes: [movNovo] },
    })
    assert.equal(reset.ok, true)
    assert.equal(reset.cursor_reset, true)
    assert.ok(reset.cursor < cursorAntigo)
    assert.ok(reset.alteracoes.categorias.some((c) => c.categoria_id === 'cat-pos-limpeza'))
    assert.ok(reset.alteracoes.movimentacoes.some((m) => m.transacao_id === 'mov-pos-limpeza'))

    const proximo = await post(srv, { action: 'sync2', token, cursor: reset.cursor, push: {} })
    assert.equal(proximo.cursor_reset, false)
    assert.equal(proximo.alteracoes.movimentacoes.length, 0)
  } finally {
    await srv.close()
  }
})

test('sync2: delete-wins preserva soft delete contra edição concorrente sem restauração explícita', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)
    await post(srv, { action: 'sync2', token, cursor: 0, push: {} })
    const baseMov = {
      transacao_id: 'mov-delete-wins', descricao: 'Original', valor: -30,
      categoria_id: 'cat-mercado', data_transacao: '2026-12-29',
      criado_em: '2026-12-29T12:00:00.000Z',
      atualizado_em: '2026-12-29T12:00:00.000Z', deletado_em: null,
      origem_registro: 'manual', comprovante_url: '',
      dispositivo_origem: 'device-a', versao: 1,
    }
    const criado = await post(srv, {
      action: 'sync2', token, push: { categorias: [], movimentacoes: [baseMov] },
    })
    assert.deepEqual(criado.aceitos.movimentacoes, ['mov-delete-wins'])

    const deletadoEm = '2026-12-29T12:02:00.000Z'
    const deletado = {
      ...baseMov, deletado_em: deletadoEm, atualizado_em: deletadoEm, versao: 2,
    }
    const pushDelete = await post(srv, {
      action: 'sync2', token, push: { categorias: [], movimentacoes: [deletado] },
    })
    assert.deepEqual(pushDelete.aceitos.movimentacoes, ['mov-delete-wins'])

    // Edição concorrente mais nova em versão/timestamp, mas sem restauração explícita.
    const edicaoConcorrente = {
      ...baseMov, descricao: 'Editado sem saber do delete', valor: -99,
      deletado_em: null, atualizado_em: '2026-12-29T12:03:00.000Z', versao: 3,
    }
    const pushEdit = await post(srv, {
      action: 'sync2', token, push: { categorias: [], movimentacoes: [edicaoConcorrente] },
    })
    assert.equal(pushEdit.rejeitados.movimentacoes[0].motivo, 'delete_wins')
    let atual = srv.banco.movimentacoes.find((m) => m.transacao_id === 'mov-delete-wins')
    assert.equal(atual.deletado_em, deletadoEm)
    assert.equal(atual.descricao, 'Original')
    assert.equal(atual.versao, 2)

    // Restauração explícita mais nova (restaurado_em > deletado_em) é aceita.
    const restauradoEm = '2026-12-29T12:04:00.000Z'
    const restauracao = {
      ...baseMov, descricao: 'Restaurado', deletado_em: null,
      restaurado_em: restauradoEm, atualizado_em: restauradoEm, versao: 4,
    }
    const pushRestore = await post(srv, {
      action: 'sync2', token, push: { categorias: [], movimentacoes: [restauracao] },
    })
    assert.deepEqual(pushRestore.aceitos.movimentacoes, ['mov-delete-wins'])
    atual = srv.banco.movimentacoes.find((m) => m.transacao_id === 'mov-delete-wins')
    assert.equal(atual.deletado_em, null)
    assert.equal(atual.descricao, 'Restaurado')
    assert.equal(atual.versao, 4)
  } finally {
    await srv.close()
  }
})

test('sync2: auditoria existente é preservada e histórico novo é concatenado', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)
    await post(srv, { action: 'sync2', token, cursor: 0, push: {} })
    const base = {
      transacao_id: 'mov-auditoria', descricao: 'Auditada', valor: -40,
      categoria_id: 'cat-mercado', data_transacao: '2026-12-29',
      criado_em: '2026-12-29T12:00:00.000Z',
      atualizado_em: '2026-12-29T12:00:00.000Z', deletado_em: null,
      origem_registro: 'manual', comprovante_url: '',
      dispositivo_origem: 'device-a', versao: 1,
      auditoria: JSON.stringify([{ evento: 'inicial' }]),
    }
    await post(srv, {
      action: 'sync2', token, push: { categorias: [], movimentacoes: [base] },
    })

    const semAuditoria = {
      ...base, descricao: 'Editada sem auditoria', atualizado_em: '2026-12-29T12:01:00.000Z',
      versao: 2, auditoria: '',
    }
    const pushVazia = await post(srv, {
      action: 'sync2', token, push: { categorias: [], movimentacoes: [semAuditoria] },
    })
    assert.deepEqual(pushVazia.aceitos.movimentacoes, ['mov-auditoria'])
    let atual = srv.banco.movimentacoes.find((m) => m.transacao_id === 'mov-auditoria')
    assert.deepEqual(JSON.parse(atual.auditoria), [{ evento: 'inicial' }])

    const comNovoEvento = {
      ...base, descricao: 'Editada com evento', atualizado_em: '2026-12-29T12:02:00.000Z',
      versao: 3, auditoria: JSON.stringify([{ evento: 'novo' }]),
    }
    const pushNovo = await post(srv, {
      action: 'sync2', token, push: { categorias: [], movimentacoes: [comNovoEvento] },
    })
    assert.deepEqual(pushNovo.aceitos.movimentacoes, ['mov-auditoria'])
    atual = srv.banco.movimentacoes.find((m) => m.transacao_id === 'mov-auditoria')
    assert.deepEqual(JSON.parse(atual.auditoria), [{ evento: 'inicial' }, { evento: 'novo' }])
  } finally {
    await srv.close()
  }
})

test('sync2: auditoria também é transportada no pull', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)
    await post(srv, { action: 'sync2', token, cursor: 0, push: {} })
    const base = {
      transacao_id: 'mov-auditoria-pull', descricao: 'Auditada', valor: -45,
      categoria_id: 'cat-mercado', data_transacao: '2026-12-29',
      criado_em: '2026-12-29T12:00:00.000Z',
      atualizado_em: '2026-12-29T12:00:00.000Z', deletado_em: null,
      origem_registro: 'manual', comprovante_url: '',
      dispositivo_origem: 'device-a', versao: 1,
      auditoria: JSON.stringify([{ evento: 'pull' }]),
    }
    const push = await post(srv, {
      action: 'sync2', token, cursor: 0,
      push: { categorias: [], movimentacoes: [base] },
    })
    assert.deepEqual(push.aceitos.movimentacoes, ['mov-auditoria-pull'])

    const pull = await post(srv, {
      action: 'sync2', token, cursor: 0, push: {},
    })
    const mov = pull.alteracoes.movimentacoes
      .find((m) => m.transacao_id === 'mov-auditoria-pull')
    assert.ok(mov)
    assert.deepEqual(JSON.parse(mov.auditoria), [{ evento: 'pull' }])
  } finally {
    await srv.close()
  }
})

test('sync2: categorias customizadas duplicadas convergem com mapeamento e remapeiam movimentações', async () => {
  const srv = await novoMock()
  try {
    const tokenA = await provisionar(srv)
    const tokenB = await provisionar(srv)
    const agora = new Date().toISOString()
    const normalizar = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ').trim().toLowerCase()

    const catA = {
      categoria_id: 'cat-feira-device-a', nome: 'Feira Orgânica', tipo: 'saida',
      criado_em: agora, atualizado_em: agora, deletado_em: null, versao: 1,
    }
    const pushA = await post(srv, {
      action: 'sync2', token: tokenA, cursor: 0,
      push: { categorias: [catA], movimentacoes: [] },
    })
    assert.deepEqual(pushA.aceitos.categorias, ['cat-feira-device-a'])

    const catB = {
      categoria_id: 'cat-feira-device-b', nome: '  feira   organica ', tipo: 'saida',
      criado_em: agora, atualizado_em: agora, deletado_em: null, versao: 1,
    }
    const movB = {
      transacao_id: 'mov-feira-device-b', descricao: 'Feira', valor: -55,
      categoria_id: 'cat-feira-device-b', data_transacao: '2026-12-29',
      criado_em: agora, atualizado_em: agora, deletado_em: null,
      origem_registro: 'manual', comprovante_url: '',
      dispositivo_origem: 'device-b', versao: 1,
    }
    const pushB = await post(srv, {
      action: 'sync2', token: tokenB, cursor: 0,
      push: { categorias: [catB], movimentacoes: [movB] },
    })
    assert.equal(pushB.ok, true)
    assert.equal(pushB.rejeitados.categorias[0].motivo, 'categoria_duplicada')
    assert.equal(pushB.rejeitados.categorias[0].categoria_convergente, 'cat-feira-device-a')
    assert.equal(pushB.mapeamento_categorias['cat-feira-device-b'], 'cat-feira-device-a')
    assert.deepEqual(pushB.aceitos.movimentacoes, ['mov-feira-device-b'])

    const feira = srv.banco.categorias.filter(
      (c) => normalizar(c.nome) === 'feira organica'
    )
    assert.equal(feira.length, 1)
    const movSalvo = srv.banco.movimentacoes.find((m) => m.transacao_id === 'mov-feira-device-b')
    assert.equal(movSalvo.categoria_id, 'cat-feira-device-a')

    const catMercadoDuplicada = {
      categoria_id: 'cat-mercado-device-b', nome: 'Mercado', tipo: 'saida',
      criado_em: agora, atualizado_em: agora, deletado_em: null, versao: 1,
    }
    const pushCanonica = await post(srv, {
      action: 'sync2', token: tokenB, push: { categorias: [catMercadoDuplicada], movimentacoes: [] },
    })
    assert.equal(pushCanonica.rejeitados.categorias[0].motivo, 'categoria_duplicada')
    assert.equal(pushCanonica.mapeamento_categorias['cat-mercado-device-b'], 'cat-mercado')
  } finally {
    await srv.close()
  }
})

test('mock provision exige chave mestra configurada e correta como o GAS real', async () => {
  const semMestre = await novoMock({ masterKey: null })
  try {
    const comChave = await post(semMestre, {
      action: 'provision', chave: 'qualquer', nome_dispositivo: 'x',
    })
    assert.equal(comChave.ok, false)
    assert.equal(comChave.erro, 'nao_autorizado')
    const semChave = await post(semMestre, { action: 'provision', nome_dispositivo: 'x' })
    assert.equal(semChave.ok, false)
    assert.equal(semChave.erro, 'nao_autorizado')
  } finally {
    await semMestre.close()
  }

  const comMestre = await novoMock({ masterKey: 'segredo' })
  try {
    const errada = await post(comMestre, {
      action: 'provision', chave: 'dev', nome_dispositivo: 'x',
    })
    assert.equal(errada.ok, false)
    assert.equal(errada.erro, 'nao_autorizado')
    const certa = await post(comMestre, {
      action: 'provision', chave: 'segredo', nome_dispositivo: 'x',
    })
    assert.equal(certa.ok, true)
    assert.ok(certa.token_acesso)
  } finally {
    await comMestre.close()
  }
})

test('Muse sem escopo/revogada não autoriza e dispositivo revogado perde acesso', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)
    srv.banco.devDispositivo = undefined
    const disp = srv.banco.dispositivos[0]
    disp.revogado_em = new Date().toISOString()
    const r = await post(srv, { action: 'sync2', token, push: {}, cursor: 0 })
    assert.equal(r.ok, false)
    assert.equal(r.erro, 'nao_autorizado')

    const muse = srv.banco.muses[0]
    muse.revogado_em = new Date().toISOString()
    const r2 = await post(srv, { action: 'lancar', chave_muse: 'chave-muse-teste', idempotency_key: 'x' })
    assert.equal(r2.ok, false)
    assert.equal(r2.erro, 'nao_autorizado')
  } finally {
    await srv.close()
  }
})

test('resumo_semanal: totais, categorias, delta, maiores gastos e soft delete ignorado', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)
    srv.banco.muses[0].escopo = 'criar_lancamento,leitura_resumo'
    const agora = '2026-12-29T12:00:00.000Z'
    const mov = (id, data, valor, categoria_id, descricao, extra = {}) => ({
      transacao_id: id, descricao, valor, categoria_id,
      data_transacao: data, criado_em: agora, atualizado_em: agora,
      deletado_em: null, origem_registro: 'muse-teste',
      comprovante_url: '', dispositivo_origem: 'muse:muse-teste',
      versao: 1, ...extra,
    })
    const movs = [
      // Semana atual: 2026-12-28 (seg) a 2027-01-03 (dom)
      mov('mov-m1', '2026-12-29', -100.5, 'cat-mercado', 'Mercado 1'),
      mov('mov-m2', '2026-12-30', -50, 'cat-mercado', 'Mercado 2'),
      mov('mov-m3', '2026-12-29', 5000, 'cat-salario', 'Salário'),
      mov('mov-m4', '2026-12-31', -20, 'cat-lazer', 'Cinema'),
      mov('mov-m5', '2026-12-30', -10, 'cat-transporte', 'Ônibus'),
      mov('mov-m6', '2026-12-28', -300, 'cat-moradia', 'Aluguel'),
      mov('mov-m7', '2027-01-02', -5, 'cat-saude', 'Remédio'),
      // Soft delete não pode entrar em nenhum total
      mov('mov-del', '2026-12-29', -999, 'cat-mercado', 'Cancelado', {
        deletado_em: '2026-12-30T10:00:00.000Z',
      }),
      // Semana anterior: 2026-12-21 a 2026-12-27
      mov('mov-a1', '2026-12-22', -100, 'cat-mercado', 'Mercado anterior'),
      mov('mov-a2', '2026-12-23', -50, 'cat-lazer', 'Lazer anterior'),
      mov('mov-a3', '2026-12-24', 4000, 'cat-salario', 'Salário anterior'),
      // Fora das duas semanas
      mov('mov-x1', '2026-12-10', -777, 'cat-mercado', 'Muito antigo'),
    ]
    const push = await post(srv, {
      action: 'sync2', token, cursor: 0,
      push: { categorias: [], movimentacoes: movs },
    })
    assert.equal(push.ok, true)
    assert.equal(push.aceitos.movimentacoes.length, movs.length)

    const resumo = await post(srv, {
      action: 'resumo_semanal',
      chave_muse: 'chave-muse-teste',
      semana_inicio: '2026-12-28',
    })
    assert.equal(resumo.ok, true)
    assert.deepEqual(resumo.semana, { inicio: '2026-12-28', fim: '2027-01-03' })
    assert.deepEqual(resumo.semana_anterior, { inicio: '2026-12-21', fim: '2026-12-27' })

    assert.deepEqual(resumo.totais, {
      entradas_centavos: 500000,
      saidas_centavos: 48550,
      saldo_centavos: 451450,
      lancamentos: 7,
    })
    assert.equal(resumo.comparacao.saidas_centavos_delta, 33550)
    assert.equal(resumo.comparacao.saidas_percentual, 223.67)

    const mercado = resumo.por_categoria.find((c) => c.categoria === 'Mercado' && c.tipo === 'saida')
    assert.ok(mercado)
    assert.equal(mercado.total_centavos, 15050)
    assert.equal(mercado.lancamentos, 2)
    assert.equal(mercado.delta_centavos_vs_anterior, 5050)
    const lazer = resumo.por_categoria.find((c) => c.categoria === 'Lazer' && c.tipo === 'saida')
    assert.equal(lazer.delta_centavos_vs_anterior, -3000)
    const salario = resumo.por_categoria.find((c) => c.categoria === 'Salário' && c.tipo === 'entrada')
    assert.ok(salario)
    assert.equal(salario.total_centavos, 500000)
    assert.equal(salario.delta_centavos_vs_anterior, 100000)
    // Saídas vêm ordenadas por total desc antes das entradas
    assert.equal(resumo.por_categoria[0].categoria, 'Moradia')
    assert.equal(resumo.por_categoria[0].tipo, 'saida')
    assert.equal(resumo.por_categoria[resumo.por_categoria.length - 1].tipo, 'entrada')

    assert.equal(resumo.maiores_gastos.length, 5)
    assert.equal(resumo.maiores_gastos[0].categoria, 'Moradia')
    assert.equal(resumo.maiores_gastos[0].valor_centavos, 30000)
    assert.ok(resumo.maiores_gastos.every((g) => !('transacao_id' in g)))
    assert.ok(!resumo.maiores_gastos.some((g) => g.descricao === 'Cancelado'))

    assert.deepEqual(resumo.por_origem, [
      { origem: 'muse-teste', lancamentos: 7, saidas_centavos: 48550 },
    ])

    // Semana atual: aceita data_referencia e calcula segunda-domingo.
    const porReferencia = await post(srv, {
      action: 'resumo_semanal',
      chave_muse: 'chave-muse-teste',
      data_referencia: '2026-12-31',
    })
    assert.equal(porReferencia.ok, true)
    assert.deepEqual(porReferencia.semana, { inicio: '2026-12-28', fim: '2027-01-03' })

    const invalida = await post(srv, {
      action: 'resumo_semanal',
      chave_muse: 'chave-muse-teste',
      semana_inicio: '2026-02-30',
    })
    assert.equal(invalida.ok, false)
    assert.equal(invalida.erro, 'data_invalida')
  } finally {
    await srv.close()
  }
})

test('resumo_semanal: escopos separados (leitura_resumo x criar_lancamento)', async () => {
  const srv = await novoMock()
  try {
    const hash = (s) => crypto.createHash('sha256').update(s).digest('hex')
    srv.banco.muses.push(
      {
        muse: 'muse-so-lancar', chave_hash: hash('chave-so-lancar'),
        escopo: 'criar_lancamento', criado_em: new Date().toISOString(),
        ultimo_uso_em: null, revogado_em: null,
      },
      {
        muse: 'muse-so-resumo', chave_hash: hash('chave-so-resumo'),
        escopo: 'leitura_resumo', criado_em: new Date().toISOString(),
        ultimo_uso_em: null, revogado_em: null,
      }
    )

    // Chave com criar_lancamento não pode ler resumo.
    const semEscopoResumo = await post(srv, {
      action: 'resumo_semanal', chave_muse: 'chave-so-lancar',
    })
    assert.equal(semEscopoResumo.ok, false)
    assert.equal(semEscopoResumo.erro, 'nao_autorizado')

    // Chave com leitura_resumo não pode lançar.
    const semEscopoLancar = await post(srv, {
      action: 'lancar',
      chave_muse: 'chave-so-resumo',
      idempotency_key: 'idem-sem-permissao',
      data_compra: '2026-12-29',
      valor_centavos: 100,
      tipo: 'saida',
      categoria: 'Mercado',
      origem: 'muse-so-resumo',
      criado_em: '2026-12-29T12:00:00.000Z',
    })
    assert.equal(semEscopoLancar.ok, false)
    assert.equal(semEscopoLancar.erro, 'nao_autorizado')

    // Chave só de resumo lê normalmente.
    const resumo = await post(srv, {
      action: 'resumo_semanal', chave_muse: 'chave-so-resumo',
    })
    assert.equal(resumo.ok, true)
    assert.ok(resumo.semana.inicio && resumo.semana.fim)
  } finally {
    await srv.close()
  }
})

test('URL do GAS: validação e prioridade salva > build > mock DEV', () => {
  const gasUrl = 'https://script.google.com/macros/s/abc/exec'
  const buildUrl = 'https://script.google.com/macros/s/build/exec'

  assert.equal(validateGasUrl(gasUrl).valid, true)
  assert.equal(validateGasUrl(`  ${gasUrl}  `).url, gasUrl)
  assert.equal(validateGasUrl('').valid, false)
  assert.equal(validateGasUrl('http://script.google.com/macros/s/abc/exec').valid, false)
  assert.equal(validateGasUrl('https://example.com/macros/s/abc/exec').valid, false)
  assert.equal(validateGasUrl('URL_NAO_CONFIGURADA').valid, false)
  assert.equal(validateGasUrl(DEV_MOCK_GAS_URL).valid, false)
  assert.equal(validateGasUrl(DEV_MOCK_GAS_URL, { dev: true }).valid, true)
  assert.equal(validateGasUrl('http://localhost:3100', { dev: true }).valid, true)
  assert.equal(validateGasUrl('http://localhost:3100', { dev: false }).valid, false)

  assert.equal(resolveGasUrl({ savedUrl: gasUrl, buildUrl, dev: true }), gasUrl)
  assert.equal(resolveGasUrl({ savedUrl: 'invalida', buildUrl, dev: false }), buildUrl)
  assert.equal(resolveGasUrl({ savedUrl: '', buildUrl: 'URL_NAO_CONFIGURADA', dev: true }), DEV_MOCK_GAS_URL)
  assert.equal(resolveGasUrl({ savedUrl: '', buildUrl: '', dev: false }), '')
})

test('GET do mock responde identificação esperada pelo setup', async () => {
  const srv = await novoMock()
  try {
    const res = await fetch(srv.url)
    const data = await res.json()
    assert.equal(data.ok, true)
    assert.equal(data.app, 'Financeiro PWA')
  } finally {
    await srv.close()
  }
})

test('lancar: entrada grava valor positivo e aparece no resumo', async () => {
  const srv = await novoMock()
  try {
    srv.banco.muses[0].escopo = 'criar_lancamento,leitura_resumo'
    const base = {
      action: 'lancar', chave_muse: 'chave-muse-teste',
      data_compra: '2026-12-29', origem: 'muse-teste',
      criado_em: '2026-12-29T12:00:00.000Z',
    }
    const entrada = await post(srv, {
      ...base, idempotency_key: 'entrada-salario-1', valor_centavos: 850000,
      tipo: 'entrada', categoria: 'Salário', criar_categoria: true,
      descricao: 'Salário teste',
    })
    assert.equal(entrada.ok, true)
    assert.equal(entrada.status, 'criado')
    const mov = srv.banco.movimentacoes.find((m) => m.transacao_id === entrada.transacao_id)
    assert.equal(mov.valor, 8500)
    const cat = srv.banco.categorias.find((c) => c.categoria_id === mov.categoria_id)
    assert.equal(cat.tipo, 'entrada')
    const invalido = await post(srv, {
      ...base, idempotency_key: 'tipo-invalido-1', valor_centavos: 100,
      tipo: 'transferencia', categoria: 'Mercado',
    })
    assert.equal(invalido.ok, false)
    const resumo = await post(srv, {
      action: 'resumo_semanal', chave_muse: 'chave-muse-teste',
      semana_inicio: '2026-12-28',
    })
    assert.equal(resumo.totais.entradas_centavos, 850000)
  } finally {
    await srv.close()
  }
})

test('chave_muse via query string autentica lancar e resumo', async () => {
  const srv = await novoMock()
  try {
    srv.banco.muses[0].escopo = 'criar_lancamento,leitura_resumo'
    const res = await fetch(`${srv.url}/?chave_muse=chave-muse-teste`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({
        action: 'lancar', idempotency_key: 'query-1', data_compra: '2026-12-29',
        valor_centavos: 1000, tipo: 'saida', categoria: 'Mercado',
        origem: 'muse-teste', criado_em: '2026-12-29T12:00:00.000Z',
      }),
    })
    const data = await res.json()
    assert.equal(data.ok, true)
    assert.equal(data.status, 'criado')
  } finally {
    await srv.close()
  }
})

test('reconfig: validar_token aceita token válido e recusa inválido/revogado', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)
    const disp = srv.banco.dispositivos[0]

    const ok = await post(srv, { action: 'validar_token', token })
    assert.equal(ok.ok, true)
    assert.equal(ok.dispositivo_id, disp.dispositivo_id)
    assert.equal(ok.nome_dispositivo, 'teste')

    const recusado = await post(srv, { action: 'validar_token', token: 'inexistente' })
    assert.equal(recusado.ok, false)
    assert.equal(recusado.erro, 'nao_autorizado')

    const semToken = await post(srv, { action: 'validar_token' })
    assert.equal(semToken.ok, false)
    assert.equal(semToken.erro, 'nao_autorizado')

    disp.revogado_em = new Date().toISOString()
    const revogado = await post(srv, { action: 'validar_token', token })
    assert.equal(revogado.ok, false)
    assert.equal(revogado.erro, 'nao_autorizado')
  } finally {
    await srv.close()
  }
})

test('reconfig: renomear_dispositivo persiste, exige token e recusa nome vazio', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)

    const vazio = await post(srv, {
      action: 'renomear_dispositivo', token, nome_dispositivo: '   ',
    })
    assert.equal(vazio.ok, false)
    assert.equal(vazio.erro, 'nome_invalido')

    const invalido = await post(srv, {
      action: 'renomear_dispositivo', token: 'errado', nome_dispositivo: 'Novo nome',
    })
    assert.equal(invalido.ok, false)
    assert.equal(invalido.erro, 'nao_autorizado')

    const ok = await post(srv, {
      action: 'renomear_dispositivo', token, nome_dispositivo: '  Celular do João  ',
    })
    assert.equal(ok.ok, true)
    assert.equal(ok.nome_dispositivo, 'Celular do João')
    assert.ok(srv.banco.dispositivos[0].nome_dispositivo === 'Celular do João')
    assert.ok(srv.banco.dispositivos[0].ultimo_uso_em)
  } finally {
    await srv.close()
  }
})

test('reconfig: provision com token_atual válido reaproveita a linha e invalida o token antigo', async () => {
  const srv = await novoMock()
  try {
    const tokenAntigo = await provisionar(srv)
    const dispAntes = srv.banco.dispositivos[0]
    const qtdLinhasAntes = srv.banco.dispositivos.length

    const r = await post(srv, {
      action: 'provision', chave: 'dev', nome_dispositivo: 'renomeado',
      token_atual: tokenAntigo,
    })
    assert.equal(r.ok, true)
    assert.equal(r.reaproveitado, true)
    assert.equal(r.dispositivo_id, dispAntes.dispositivo_id)
    assert.ok(r.token_acesso && r.token_acesso !== tokenAntigo)
    assert.equal(srv.banco.dispositivos.length, qtdLinhasAntes)

    const dispDepois = srv.banco.dispositivos.find(
      (d) => d.dispositivo_id === dispAntes.dispositivo_id
    )
    assert.equal(dispDepois.nome_dispositivo, 'renomeado')
    assert.ok(dispDepois.token_hash)

    // Token antigo passa a ser recusado; o novo é aceito.
    const syncAntigo = await post(srv, { action: 'sync2', token: tokenAntigo, push: {}, cursor: 0 })
    assert.equal(syncAntigo.ok, false)
    assert.equal(syncAntigo.erro, 'nao_autorizado')

    const syncNovo = await post(srv, { action: 'sync2', token: r.token_acesso, push: {}, cursor: 0 })
    assert.equal(syncNovo.ok, true)
    assert.equal(syncNovo.dispositivo_id, dispAntes.dispositivo_id)
  } finally {
    await srv.close()
  }
})

test('reconfig: provision com token_atual inválido cria dispositivo novo', async () => {
  const srv = await novoMock()
  try {
    const token1 = await provisionar(srv)
    const qtdAntes = srv.banco.dispositivos.length

    const r = await post(srv, {
      action: 'provision', chave: 'dev', nome_dispositivo: 'outro',
      token_atual: 'token-inexistente',
    })
    assert.equal(r.ok, true)
    assert.equal(r.reaproveitado, false)
    assert.notEqual(r.dispositivo_id, srv.banco.dispositivos[0].dispositivo_id)
    assert.equal(srv.banco.dispositivos.length, qtdAntes + 1)

    const sync1 = await post(srv, { action: 'sync2', token: token1, push: {}, cursor: 0 })
    assert.equal(sync1.ok, true)
    const sync2 = await post(srv, { action: 'sync2', token: r.token_acesso, push: {}, cursor: 0 })
    assert.equal(sync2.ok, true)
  } finally {
    await srv.close()
  }
})

test('reconfig: chave mestra errada no provision não invalida token já provisionado', async () => {
  const srv = await novoMock()
  try {
    const token = await provisionar(srv)

    const errado = await post(srv, {
      action: 'provision', chave: 'errada', nome_dispositivo: 'x',
      token_atual: token,
    })
    assert.equal(errado.ok, false)
    assert.equal(errado.erro, 'nao_autorizado')

    const validar = await post(srv, { action: 'validar_token', token })
    assert.equal(validar.ok, true)

    const sync = await post(srv, { action: 'sync2', token, push: {}, cursor: 0 })
    assert.equal(sync.ok, true)
  } finally {
    await srv.close()
  }
})
