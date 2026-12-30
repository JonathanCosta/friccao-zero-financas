/**
 * Lancar.gs — Endpoint estreito para as Muses (action: lancar).
 * Autenticação por chave separada por Muse (hash na aba 'muses').
 * Não lista lançamentos, usa busca pontual por chave e só cria categoria
 * customizada quando o payload traz criar_categoria: true.
 */

var SHEET_MUSES = 'muses';
var MUSES_HEADERS = [
  'muse', 'chave_hash', 'escopo', 'criado_em', 'ultimo_uso_em', 'revogado_em'
];

function autenticarMuse(chaveMuse, escopoNecessario) {
  if (!chaveMuse || typeof chaveMuse !== 'string' || chaveMuse.length > 300) return null;
  try {
    var sheet = getOrCreateSheet(SHEET_MUSES, MUSES_HEADERS);
    var hash = gerarHashHex(chaveMuse);
    var linha = findRowByKeyFast(sheet, 1, hash);
    if (!linha) return null;
    var row = sheet.getRange(linha, 1, 1, MUSES_HEADERS.length).getValues()[0];
    if (valorTexto(row[5])) return null;
    var escopo = valorTexto(row[2]) || '';
    var escopos = escopo.split(',').map(function (e) { return e.trim(); });
    var necessario = escopoNecessario || 'criar_lancamento';
    if (escopos.indexOf(necessario) < 0 && escopos.indexOf('*') < 0) return null;
    try {
      sheet.getRange(linha, 5).setValue(new Date().toISOString());
    } catch (e) {
      console.error('Falha ao atualizar ultimo_uso_em da muse: ' + e.message);
    }
    return { muse: valorTexto(row[0]), escopo: escopo };
  } catch (e) {
    console.error('Erro ao autenticar muse: ' + e.message);
    return null;
  }
}

function payloadHashLancar(d) {
  // criado_em fica fora do hash: retry do mesmo conteúdo com timestamp novo
  // continua sendo duplicado, não conflito.
  function v(x) { return x === undefined || x === null ? '' : String(x); }
  var partes = [
    v(d.operacao || 'criar'), v(d.transacao_id), v(d.data_compra),
    v(d.valor_centavos), v(d.tipo), v(d.categoria), v(d.descricao),
    v(d.origem), v(d.criar_categoria), v(d.categoria_tipo)
  ];
  return gerarHashHex(partes.join('|'));
}

function buscarIdempotencia(sheet, key) {
  var linha = findRowByKeyFast(sheet, 0, sanitizarCelulaSheet(String(key)));
  if (!linha) return null;
  var row = sheet.getRange(linha, 1, 1, IDEMPOTENCIA_HEADERS.length).getValues()[0];
  return {
    idempotency_key: valorTexto(row[0]),
    payload_hash: valorTexto(row[1]),
    transacao_id: valorTexto(row[2]),
    sequencia: Number(row[3]) || 0
  };
}

function normalizarNomeCategoria(nome) {
  if (typeof nome !== 'string') return '';
  var texto = nome;
  if (texto.normalize) texto = texto.normalize('NFD');
  return texto
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function nomeCategoriaExibicao(nome) {
  return String(nome || '').replace(/\s+/g, ' ').trim();
}

function resolverCategoriaPorNome(nome, sheet) {
  var alvo = normalizarNomeCategoria(nome);
  if (!alvo) return null;
  if (!sheet) {
    try {
      sheet = getSheet(SHEET_CATEGORIAS);
    } catch (e) {
      return null;
    }
  }
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  var values = sheet.getRange(2, 1, lastRow - 1, CATEGORIAS_HEADERS.length).getValues();
  for (var i = 0; i < values.length; i++) {
    var row = padLinha(values[i], CATEGORIAS_HEADERS.length);
    if (valorTexto(row[COL_CAT_DELETADO_EM])) continue;
    if (normalizarNomeCategoria(valorTexto(row[COL_CAT_NOME])) !== alvo) continue;
    var id = valorTexto(row[COL_CATEGORIA_ID]);
    if (id) return id;
  }
  return null;
}

function tipoCategoriaParaCriacao(categoriaTipo, tipoLancamento) {
  if (categoriaTipo === 'entrada' || categoriaTipo === 'saida' || categoriaTipo === 'misto') {
    return categoriaTipo;
  }
  return tipoLancamento === 'entrada' ? 'entrada' : 'saida';
}

function resolverOuCriarCategoria(nome, criar, categoriaTipo, tipoLancamento, catSheet, seqState) {
  var id = resolverCategoriaPorNome(nome, catSheet);
  if (id) return { ok: true, id: id, criada: false };
  if (!criar) return { ok: false, id: null, criada: false };
  if (!catSheet) catSheet = criarAbaCategoriasSeNecessario();
  var agora = new Date().toISOString();
  var nova = {
    categoria_id: 'cat-' + gerarToken(),
    nome: nomeCategoriaExibicao(nome),
    tipo: tipoCategoriaParaCriacao(categoriaTipo, tipoLancamento),
    criado_em: agora,
    atualizado_em: agora,
    deletado_em: null,
    versao: 1,
    sequencia: ++seqState.seq
  };
  appendRow(catSheet, categoriaParaLinha(nova));
  return { ok: true, id: nova.categoria_id, criada: true };
}

function lerMaxSequenciaColuna(sheet, colIndex) {
  if (!sheet) return 0;
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  var lastCol = sheet.getMaxColumns();
  if (colIndex + 1 > lastCol) return 0;
  var values = sheet.getRange(2, colIndex + 1, lastRow - 1, 1).getValues();
  var max = 0;
  for (var i = 0; i < values.length; i++) {
    var n = Number(values[i][0]) || 0;
    if (n > max) max = n;
  }
  return max;
}

function inicializarSequenciaLancar(catSheet, movSheet, props) {
  var atual = Number(props.getProperty('SYNC_SEQ')) || 0;
  // SYNC_SEQ é mantido por sync2 e lancar. A leitura das colunas de sequência
  // só é usada como bootstrap único em planilhas antigas sem a propriedade.
  if (atual > 0) return atual;
  var maxCat = lerMaxSequenciaColuna(catSheet, COL_CAT_SEQUENCIA);
  var maxMov = lerMaxSequenciaColuna(movSheet, COL_SEQUENCIA);
  return Math.max(maxCat, maxMov);
}

function validarLancamento(d, operacao) {
  if (typeof d.idempotency_key !== 'string' || !d.idempotency_key || d.idempotency_key.length > 200) return 'idempotency_key_invalida';
  if (typeof d.origem !== 'string' || !d.origem.trim() || d.origem.length > 100) return 'origem_invalida';
  if (!validarTimestamp(d.criado_em, true)) return 'criado_em_invalido';
  if (operacao === 'cancelar') {
    if (typeof d.transacao_id !== 'string' || !d.transacao_id || d.transacao_id.length > 100) return 'transacao_id_invalido';
    return null;
  }
  if (operacao === 'corrigir') {
    if (typeof d.transacao_id !== 'string' || !d.transacao_id || d.transacao_id.length > 100) return 'transacao_id_invalido';
  }
  if (!validarDataISO(d.data_compra)) return 'data_compra_invalida';
  if (typeof d.valor_centavos !== 'number' || !isFinite(d.valor_centavos) ||
      Math.floor(d.valor_centavos) !== d.valor_centavos || d.valor_centavos <= 0) return 'valor_centavos_invalido';
  if (d.tipo !== 'saida' && d.tipo !== 'entrada') return 'tipo_invalido';
  if (typeof d.categoria !== 'string' || !d.categoria.trim() || d.categoria.length > 100) return 'categoria_invalida';
  if (d.criar_categoria !== undefined && d.criar_categoria !== null && typeof d.criar_categoria !== 'boolean') return 'criar_categoria_invalido';
  if (d.categoria_tipo !== undefined && d.categoria_tipo !== null &&
      ['entrada', 'saida', 'misto'].indexOf(d.categoria_tipo) < 0) return 'categoria_tipo_invalido';
  if (d.descricao !== undefined && d.descricao !== null &&
      (typeof d.descricao !== 'string' || d.descricao.length > 200)) return 'descricao_invalida';
  return null;
}

function doLancar(dados) {
  var muse = autenticarMuse(dados.chave_muse, 'criar_lancamento');
  if (!muse) return { ok: false, erro: 'nao_autorizado' };

  var operacao = dados.operacao || 'criar';
  if (['criar', 'corrigir', 'cancelar'].indexOf(operacao) < 0) {
    return { ok: false, erro: 'operacao_invalida' };
  }
  if (typeof dados.idempotency_key !== 'string' || !dados.idempotency_key || dados.idempotency_key.length > 200) {
    return { ok: false, erro: 'dados_invalidos', motivo: 'idempotency_key_invalida' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var movSheet = criarAbaMovimentacoesSeNecessario();
    var catSheet = criarAbaCategoriasSeNecessario();
    var idemSheet = criarAbaIdempotenciaSeNecessario();
    var hash = payloadHashLancar(dados);

    var existenteIdem = buscarIdempotencia(idemSheet, dados.idempotency_key);
    if (existenteIdem) {
      if (compararTempoConstante(existenteIdem.payload_hash, hash)) {
        return {
          ok: true,
          status: 'duplicado',
          transacao_id: existenteIdem.transacao_id,
          sequencia: existenteIdem.sequencia
        };
      }
      return {
        ok: false,
        status: 'conflito',
        erro: 'conflito_idempotencia',
        transacao_id: existenteIdem.transacao_id,
        sequencia: existenteIdem.sequencia
      };
    }

    var motivo = validarLancamento(dados, operacao);
    if (motivo) return { ok: false, erro: 'dados_invalidos', motivo: motivo };

    var props = PropertiesService.getScriptProperties();
    var seqState = { seq: inicializarSequenciaLancar(catSheet, movSheet, props) };

    if (operacao === 'criar') {
      var resolvida = resolverOuCriarCategoria(
        dados.categoria, dados.criar_categoria === true, dados.categoria_tipo,
        dados.tipo, catSheet, seqState
      );
      if (!resolvida.ok) return { ok: false, erro: 'categoria_inexistente' };
      var categoriaId = resolvida.id;

      var transacaoId = gerarToken();
      var sequencia = ++seqState.seq;
      var agora = new Date().toISOString();
      var movNovo = {
        transacao_id: transacaoId,
        descricao: dados.descricao || '',
        valor: (dados.tipo === 'entrada' ? Math.abs(dados.valor_centavos) : -Math.abs(dados.valor_centavos)) / 100,
        categoria_id: categoriaId,
        data_transacao: dados.data_compra,
        criado_em: dados.criado_em,
        atualizado_em: agora,
        deletado_em: null,
        origem_registro: dados.origem,
        comprovante_url: '',
        dispositivo_origem: 'muse:' + muse.muse,
        versao: 1,
        sequencia: sequencia,
        auditoria: ''
      };
      appendRow(movSheet, movimentacaoParaLinha(movNovo));
      appendRow(idemSheet, [dados.idempotency_key, hash, transacaoId, sequencia, agora]);
      props.setProperty('SYNC_SEQ', String(seqState.seq));
      return { ok: true, status: 'criado', transacao_id: transacaoId, sequencia: sequencia };
    }

    var linhaMov = findRowByKeyFast(movSheet, COL_TRANSACAO_ID, sanitizarCelulaSheet(String(dados.transacao_id)));
    if (!linhaMov) return { ok: false, erro: 'transacao_inexistente' };
    var rowMov = padLinha(
      movSheet.getRange(linhaMov, 1, 1, MOVIMENTACOES_HEADERS.length).getValues()[0],
      MOVIMENTACOES_HEADERS.length
    );
    var atual = lerMovimentacaoLinha(rowMov);

    if (operacao === 'cancelar') {
      if (atual.deletado_em) {
        return { ok: false, erro: 'transacao_ja_cancelada' };
      }
      var seqCancel = ++seqState.seq;
      var agoraCancel = new Date().toISOString();
      var auditoriaCancel = [];
      if (atual.auditoria) {
        try { auditoriaCancel = JSON.parse(atual.auditoria); } catch (e) { auditoriaCancel = []; }
        if (!Array.isArray(auditoriaCancel)) auditoriaCancel = [];
      }
      auditoriaCancel.push({
        operacao: 'cancelar',
        idempotency_key: dados.idempotency_key,
        origem: dados.origem,
        muse: muse.muse,
        criado_em: dados.criado_em,
        registrado_em: agoraCancel,
        versao_anterior: atual.versao
      });
      atual.deletado_em = agoraCancel;
      atual.atualizado_em = agoraCancel;
      atual.versao = (atual.versao || 1) + 1;
      atual.sequencia = seqCancel;
      atual.auditoria = JSON.stringify(auditoriaCancel);
      updateRow(movSheet, linhaMov, movimentacaoParaLinha(atual));
      appendRow(idemSheet, [dados.idempotency_key, hash, atual.transacao_id, seqCancel, agoraCancel]);
      props.setProperty('SYNC_SEQ', String(seqState.seq));
      return { ok: true, status: 'criado', transacao_id: atual.transacao_id, sequencia: seqCancel };
    }

    // operacao === 'corrigir'
    if (atual.deletado_em) return { ok: false, erro: 'transacao_cancelada' };
    var resolvidaCorr = resolverOuCriarCategoria(
      dados.categoria, dados.criar_categoria === true, dados.categoria_tipo,
      dados.tipo, catSheet, seqState
    );
    if (!resolvidaCorr.ok) return { ok: false, erro: 'categoria_inexistente' };
    var categoriaCorrigida = resolvidaCorr.id;

    var seqCorr = ++seqState.seq;
    var agoraCorr = new Date().toISOString();
    var auditoriaCorr = [];
    if (atual.auditoria) {
      try { auditoriaCorr = JSON.parse(atual.auditoria); } catch (e) { auditoriaCorr = []; }
      if (!Array.isArray(auditoriaCorr)) auditoriaCorr = [];
    }
    auditoriaCorr.push({
      operacao: 'corrigir',
      idempotency_key: dados.idempotency_key,
      origem: dados.origem,
      muse: muse.muse,
      criado_em: dados.criado_em,
      registrado_em: agoraCorr,
      versao_anterior: atual.versao,
      valor_anterior: atual.valor,
      data_anterior: atual.data_transacao,
      categoria_anterior: atual.categoria_id,
      descricao_anterior: atual.descricao
    });
    atual.descricao = dados.descricao || '';
    atual.valor = (dados.tipo === 'entrada' ? Math.abs(dados.valor_centavos) : -Math.abs(dados.valor_centavos)) / 100;
    atual.categoria_id = categoriaCorrigida;
    atual.data_transacao = dados.data_compra;
    atual.atualizado_em = agoraCorr;
    atual.versao = (atual.versao || 1) + 1;
    atual.sequencia = seqCorr;
    atual.auditoria = JSON.stringify(auditoriaCorr);
    updateRow(movSheet, linhaMov, movimentacaoParaLinha(atual));
    appendRow(idemSheet, [dados.idempotency_key, hash, atual.transacao_id, seqCorr, agoraCorr]);
    props.setProperty('SYNC_SEQ', String(seqState.seq));
    return { ok: true, status: 'criado', transacao_id: atual.transacao_id, sequencia: seqCorr };
  } finally {
    lock.releaseLock();
  }
}
