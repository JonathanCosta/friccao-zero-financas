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
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createMockGasServer, CANONICAL_CATEGORIES } from './mock-gas.js'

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
