/**
 * Sync.gs — Motor de sincronização multi-device (sync2).
 * Push de dirty records + pull por cursor de sequência do servidor.
 * Leitura em lote com mapa por ID; nunca relê a planilha por registro.
 */

var SHEET_CATEGORIAS = 'categorias';
var SHEET_MOVIMENTACOES = 'movimentacoes';
var SHEET_IDEMPOTENCIA = 'idempotencia';

var CATEGORIAS_HEADERS = [
  'categoria_id', 'nome', 'tipo', 'criado_em',
  'atualizado_em', 'deletado_em', 'versao', 'sequencia'
];
var COL_CATEGORIA_ID = 0;
var COL_CAT_NOME = 1;
var COL_CAT_TIPO = 2;
var COL_CAT_CRIADO_EM = 3;
var COL_CAT_ATUALIZADO_EM = 4;
var COL_CAT_DELETADO_EM = 5;
var COL_CAT_VERSAO = 6;
var COL_CAT_SEQUENCIA = 7;

var MOVIMENTACOES_HEADERS = [
  'transacao_id', 'descricao', 'valor', 'categoria_id',
  'data_transacao', 'criado_em', 'atualizado_em', 'deletado_em',
  'origem_registro', 'comprovante_url',
  'dispositivo_origem', 'versao', 'sequencia', 'auditoria'
];
var COL_TRANSACAO_ID = 0;
var COL_DESCRICAO = 1;
var COL_VALOR = 2;
var COL_CATEGORIA_ID_MOV = 3;
var COL_DATA_TRANSACAO = 4;
var COL_CRIADO_EM = 5;
var COL_ATUALIZADO_EM = 6;
var COL_DELETADO_EM = 7;
var COL_ORIGEM_REGISTRO = 8;
var COL_COMPROVANTE_URL = 9;
var COL_DISPOSITIVO_ORIGEM = 10;
var COL_VERSAO = 11;
var COL_SEQUENCIA = 12;
var COL_AUDITORIA = 13;

var IDEMPOTENCIA_HEADERS = [
  'idempotency_key', 'payload_hash', 'transacao_id', 'sequencia', 'criado_em'
];

var GENESIS_CANONICO = '1970-01-01T00:00:00.000Z';

var CATEGORIAS_CANONICAS = [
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
  { categoria_id: 'cat-outros', nome: 'Outros', tipo: 'misto' }
];

function obterTimestamp(valorData) {
  if (valorData instanceof Date) return valorData.getTime();
  if (!valorData) return 0;
  return new Date(valorData).getTime();
}

function validarDataISO(valor) {
  if (typeof valor !== 'string' || !valor) return false;
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (!m) return false;
  var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) &&
    d.getUTCMonth() === Number(m[2]) - 1 &&
    d.getUTCDate() === Number(m[3]);
}

function validarTimestamp(valor, obrigatorio) {
  if (valor === null || valor === undefined || valor === '') return !obrigatorio;
  if (typeof valor !== 'string') return false;
  return isFinite(new Date(valor).getTime());
}

function validarVersao(v) {
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 1;
}

function validarCategoria(cat) {
  if (!cat || typeof cat !== 'object') return 'registro_invalido';
  if (typeof cat.categoria_id !== 'string' || !cat.categoria_id || cat.categoria_id.length > 100) return 'categoria_id_invalido';
  if (typeof cat.nome !== 'string' || !cat.nome.trim() || cat.nome.length > 100) return 'nome_invalido';
  if (['entrada', 'saida', 'misto'].indexOf(cat.tipo) < 0) return 'tipo_invalido';
  if (!validarTimestamp(cat.criado_em, true)) return 'criado_em_invalido';
  if (!validarTimestamp(cat.atualizado_em, false)) return 'atualizado_em_invalido';
  if (cat.deletado_em && !validarTimestamp(cat.deletado_em, false)) return 'deletado_em_invalido';
  if (cat.versao !== undefined && !validarVersao(cat.versao)) return 'versao_invalida';
  return null;
}

function validarMovimentacao(mov, mapaCategorias) {
  if (!mov || typeof mov !== 'object') return 'registro_invalido';
  if (typeof mov.transacao_id !== 'string' || !mov.transacao_id || mov.transacao_id.length > 100) return 'transacao_id_invalido';
  if (typeof mov.descricao !== 'string' || mov.descricao.length > 200) return 'descricao_invalida';
  if (typeof mov.valor !== 'number' || !isFinite(mov.valor)) return 'valor_invalido';
  if (typeof mov.categoria_id !== 'string' || !mov.categoria_id || !mapaCategorias[mov.categoria_id] || mapaCategorias[mov.categoria_id].deletado_em) return 'categoria_inexistente';
  if (!validarDataISO(mov.data_transacao)) return 'data_invalida';
  if (!validarTimestamp(mov.criado_em, true)) return 'criado_em_invalido';
  if (!validarTimestamp(mov.atualizado_em, true)) return 'atualizado_em_invalido';
  if (mov.deletado_em && !validarTimestamp(mov.deletado_em, false)) return 'deletado_em_invalido';
  if (mov.origem_registro !== undefined && (typeof mov.origem_registro !== 'string' || mov.origem_registro.length > 100)) return 'origem_invalida';
  if (mov.comprovante_url !== undefined && mov.comprovante_url !== null && (typeof mov.comprovante_url !== 'string' || mov.comprovante_url.length > 500)) return 'comprovante_invalido';
  if (mov.dispositivo_origem !== undefined && (typeof mov.dispositivo_origem !== 'string' || mov.dispositivo_origem.length > 100)) return 'dispositivo_origem_invalido';
  if (mov.versao !== undefined && !validarVersao(mov.versao)) return 'versao_invalida';
  return null;
}

function criarAbaCategoriasSeNecessario() {
  return getOrCreateSheet(SHEET_CATEGORIAS, CATEGORIAS_HEADERS);
}

function criarAbaMovimentacoesSeNecessario() {
  return getOrCreateSheet(SHEET_MOVIMENTACOES, MOVIMENTACOES_HEADERS);
}

function criarAbaIdempotenciaSeNecessario() {
  return getOrCreateSheet(SHEET_IDEMPOTENCIA, IDEMPOTENCIA_HEADERS);
}

function padLinha(row, len) {
  var out = [];
  for (var i = 0; i < len; i++) out.push(i < row.length ? row[i] : '');
  return out;
}

function lerCategoriaLinha(row) {
  return {
    categoria_id: valorTexto(row[COL_CATEGORIA_ID]),
    nome: valorTexto(row[COL_CAT_NOME]),
    tipo: valorTexto(row[COL_CAT_TIPO]),
    criado_em: normalizarISO(row[COL_CAT_CRIADO_EM]),
    atualizado_em: normalizarISO(row[COL_CAT_ATUALIZADO_EM]) || normalizarISO(row[COL_CAT_CRIADO_EM]),
    deletado_em: normalizarISO(row[COL_CAT_DELETADO_EM]) || null,
    versao: Number(row[COL_CAT_VERSAO]) || 1,
    sequencia: Number(row[COL_CAT_SEQUENCIA]) || 0
  };
}

function categoriaParaLinha(c) {
  return [
    c.categoria_id, c.nome, c.tipo, c.criado_em,
    c.atualizado_em, c.deletado_em || '', c.versao, c.sequencia
  ];
}

function lerMovimentacaoLinha(row) {
  var valor = row[COL_VALOR];
  if (typeof valor === 'string' && valor !== '') valor = Number(valor);
  return {
    transacao_id: valorTexto(row[COL_TRANSACAO_ID]),
    descricao: valorTexto(row[COL_DESCRICAO]),
    valor: valor,
    categoria_id: valorTexto(row[COL_CATEGORIA_ID_MOV]),
    data_transacao: valorTexto(row[COL_DATA_TRANSACAO]),
    criado_em: normalizarISO(row[COL_CRIADO_EM]),
    atualizado_em: normalizarISO(row[COL_ATUALIZADO_EM]) || normalizarISO(row[COL_CRIADO_EM]),
    deletado_em: normalizarISO(row[COL_DELETADO_EM]) || null,
    origem_registro: valorTexto(row[COL_ORIGEM_REGISTRO]) || 'manual',
    comprovante_url: valorTexto(row[COL_COMPROVANTE_URL]),
    dispositivo_origem: valorTexto(row[COL_DISPOSITIVO_ORIGEM]) || valorTexto(row[COL_ORIGEM_REGISTRO]) || 'desconhecido',
    versao: Number(row[COL_VERSAO]) || 1,
    sequencia: Number(row[COL_SEQUENCIA]) || 0,
    auditoria: valorTexto(row[COL_AUDITORIA])
  };
}

function movimentacaoParaLinha(m) {
  return [
    m.transacao_id, m.descricao, m.valor, m.categoria_id,
    m.data_transacao, m.criado_em, m.atualizado_em, m.deletado_em || '',
    m.origem_registro || 'manual', m.comprovante_url || '',
    m.dispositivo_origem || m.origem_registro || 'desconhecido',
    m.versao, m.sequencia, m.auditoria || ''
  ];
}

function carregarMapa(sheet, headers, leitor, idField) {
  var lastRow = sheet.getLastRow();
  var mapa = {};
  if (lastRow < 2) return { mapa: mapa, maxSeq: 0 };
  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var maxSeq = 0;
  for (var i = 0; i < values.length; i++) {
    var row = padLinha(values[i], headers.length);
    var obj = leitor(row);
    var id = obj[idField];
    if (!id) continue;
    obj._rowIndex = i + 2;
    obj._row = row;
    mapa[id] = obj;
    if (obj.sequencia > maxSeq) maxSeq = obj.sequencia;
  }
  return { mapa: mapa, maxSeq: maxSeq };
}

function obterSequenciaAtual(maxRows) {
  var prop = Number(PropertiesService.getScriptProperties().getProperty('SYNC_SEQ')) || 0;
  return Math.max(prop, maxRows || 0);
}

function compararRecente(incoming, existing) {
  var vIn = Number(incoming.versao) || 1;
  var vEx = Number(existing.versao) || 1;
  if (vIn !== vEx) return vIn > vEx ? 1 : -1;
  var tIn = obterTimestamp(incoming.atualizado_em);
  var tEx = obterTimestamp(existing.atualizado_em);
  if (tIn !== tEx) return tIn > tEx ? 1 : -1;
  return 0;
}

function ehRestauracaoExplicita(incoming, existing) {
  if (!incoming || !existing || !existing.deletado_em) return false;
  if (incoming.deletado_em) return false;
  var tRest = obterTimestamp(incoming.restaurado_em);
  var tDel = obterTimestamp(existing.deletado_em);
  if (!(tRest > 0 && tDel > 0 && tRest > tDel)) return false;
  return compararRecente(incoming, existing) > 0;
}

function chaveCategoriaNormalizada(nome, tipo) {
  return normalizarNomeCategoria(nome) + '|' + String(tipo || '');
}

function parseAuditoria(valor) {
  if (!valor) return [];
  if (typeof valor !== 'string') return [];
  try {
    var parsed = JSON.parse(valor);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function mesclarAuditoria(existente, incoming) {
  if (!incoming) return existente || '';
  if (!existente) return incoming;
  if (String(existente) === String(incoming)) return String(existente);
  var ex = parseAuditoria(existente);
  var inc = parseAuditoria(incoming);
  if (ex.length === 0 && inc.length === 0) return String(existente);
  var saida = ex.slice();
  var vistos = {};
  for (var i = 0; i < saida.length; i++) {
    vistos[JSON.stringify(saida[i])] = true;
  }
  for (var j = 0; j < inc.length; j++) {
    var chave = JSON.stringify(inc[j]);
    if (!vistos[chave]) {
      vistos[chave] = true;
      saida.push(inc[j]);
    }
  }
  return JSON.stringify(saida);
}

/**
 * Migra categorias legadas (mesmo nome de uma canônica, ID antigo) para o ID
 * canônico: atualiza movimentações, faz soft delete da categoria antiga e cria
 * a canônica. Categorias personalizadas do usuário não são tocadas.
 */
function reconciliarCategoriasCanonicas(catSheet, movSheet, mapaCat, mapaMov, seq) {
  var agora = new Date().toISOString();
  for (var ci = 0; ci < CATEGORIAS_CANONICAS.length; ci++) {
    var canon = CATEGORIAS_CANONICAS[ci];
    if (mapaCat[canon.categoria_id]) continue;

    var idsLegados = [];
    for (var idCat in mapaCat) {
      if (!Object.prototype.hasOwnProperty.call(mapaCat, idCat)) continue;
      var c = mapaCat[idCat];
      if (c.deletado_em) continue;
      if (idCat === canon.categoria_id) continue;
      var ehCanonico = false;
      for (var k = 0; k < CATEGORIAS_CANONICAS.length; k++) {
        if (CATEGORIAS_CANONICAS[k].categoria_id === idCat) { ehCanonico = true; break; }
      }
      if (ehCanonico) continue;
      if (String(c.nome || '').trim().toLowerCase() === canon.nome.toLowerCase()) {
        idsLegados.push(idCat);
      }
    }

    var criadoBase = '';
    for (var li = 0; li < idsLegados.length; li++) {
      var legadoId = idsLegados[li];
      var legado = mapaCat[legadoId];
      if (!criadoBase) criadoBase = legado.criado_em || '';
      for (var idMov in mapaMov) {
        if (!Object.prototype.hasOwnProperty.call(mapaMov, idMov)) continue;
        var mov = mapaMov[idMov];
        if (mov.categoria_id !== legadoId) continue;
        mov.categoria_id = canon.categoria_id;
        mov.atualizado_em = agora;
        mov.versao = (mov.versao || 1) + 1;
        seq++;
        mov.sequencia = seq;
        updateRow(movSheet, mov._rowIndex, movimentacaoParaLinha(mov));
      }
      legado.deletado_em = agora;
      legado.atualizado_em = agora;
      legado.versao = (legado.versao || 1) + 1;
      seq++;
      legado.sequencia = seq;
      updateRow(catSheet, legado._rowIndex, categoriaParaLinha(legado));
    }

    // Cria a canônica mesmo sem legado (bootstrap do servidor). Timestamp
    // determinístico evita rejeição LWW quando o aparelho também fez seed.
    var base = criadoBase || GENESIS_CANONICO;
    var canonObj = {
      categoria_id: canon.categoria_id,
      nome: canon.nome,
      tipo: canon.tipo,
      criado_em: base,
      atualizado_em: base,
      deletado_em: null,
      versao: 1,
      sequencia: 0
    };
    seq++;
    canonObj.sequencia = seq;
    appendRow(catSheet, categoriaParaLinha(canonObj));
    canonObj._rowIndex = catSheet.getLastRow();
    mapaCat[canon.categoria_id] = canonObj;
  }
  return seq;
}

function doSync2(dados, dispositivo) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var catSheet = criarAbaCategoriasSeNecessario();
    var movSheet = criarAbaMovimentacoesSeNecessario();
    criarAbaIdempotenciaSeNecessario();

    var carCat = carregarMapa(catSheet, CATEGORIAS_HEADERS, lerCategoriaLinha, 'categoria_id');
    var carMov = carregarMapa(movSheet, MOVIMENTACOES_HEADERS, lerMovimentacaoLinha, 'transacao_id');
    var mapaCat = carCat.mapa;
    var mapaMov = carMov.mapa;
    var seq = obterSequenciaAtual(Math.max(carCat.maxSeq, carMov.maxSeq));

    // Backfill de linhas legadas sem sequência para que apareçam no pull inicial.
    var idCat;
    for (idCat in mapaCat) {
      if (Object.prototype.hasOwnProperty.call(mapaCat, idCat) && !mapaCat[idCat].sequencia) {
        seq++;
        mapaCat[idCat].sequencia = seq;
        updateRow(catSheet, mapaCat[idCat]._rowIndex, categoriaParaLinha(mapaCat[idCat]));
      }
    }
    var idMov;
    for (idMov in mapaMov) {
      if (Object.prototype.hasOwnProperty.call(mapaMov, idMov) && !mapaMov[idMov].sequencia) {
        seq++;
        mapaMov[idMov].sequencia = seq;
        updateRow(movSheet, mapaMov[idMov]._rowIndex, movimentacaoParaLinha(mapaMov[idMov]));
      }
    }

    seq = reconciliarCategoriasCanonicas(catSheet, movSheet, mapaCat, mapaMov, seq);

    var aceitos = { categorias: [], movimentacoes: [] };
    var rejeitados = { categorias: [], movimentacoes: [] };
    var mapeamentoCategorias = {};
    var push = dados.push || {};
    var catPush = Array.isArray(push.categorias) ? push.categorias : [];
    var movPush = Array.isArray(push.movimentacoes) ? push.movimentacoes : [];

    // Índice por nome normalizado + tipo para impedir categorias duplicadas
    // criadas em devices diferentes. O ID já existente vira o ID de convergência.
    var indiceCategorias = {};
    for (var idIndice in mapaCat) {
      if (!Object.prototype.hasOwnProperty.call(mapaCat, idIndice)) continue;
      var catIndice = mapaCat[idIndice];
      if (catIndice.deletado_em) continue;
      indiceCategorias[chaveCategoriaNormalizada(catIndice.nome, catIndice.tipo)] = catIndice.categoria_id;
    }

    var novasCats = [];
    for (var i = 0; i < catPush.length; i++) {
      var cat = catPush[i];
      var idC = cat && typeof cat.categoria_id === 'string' ? cat.categoria_id : '';
      var motivoC = validarCategoria(cat);
      if (motivoC) {
        rejeitados.categorias.push({ id: idC, motivo: motivoC });
        continue;
      }
      var normalizada = {
        categoria_id: cat.categoria_id,
        nome: cat.nome,
        tipo: cat.tipo,
        criado_em: cat.criado_em,
        atualizado_em: cat.atualizado_em || cat.criado_em,
        deletado_em: cat.deletado_em || null,
        restaurado_em: cat.restaurado_em || null,
        versao: cat.versao || 1,
        sequencia: 0
      };
      var existenteC = mapaCat[idC];
      if (existenteC && existenteC.deletado_em && !normalizada.deletado_em &&
          !ehRestauracaoExplicita(normalizada, existenteC)) {
        rejeitados.categorias.push({ id: idC, motivo: 'delete_wins' });
        continue;
      }
      if (!normalizada.deletado_em) {
        var chaveNovaCat = chaveCategoriaNormalizada(normalizada.nome, normalizada.tipo);
        var donoChave = indiceCategorias[chaveNovaCat];
        if (donoChave && donoChave !== idC) {
          mapeamentoCategorias[idC] = donoChave;
          rejeitados.categorias.push({
            id: idC, motivo: 'categoria_duplicada',
            categoria_convergente: donoChave
          });
          continue;
        }
      }
      if (existenteC) {
        var cmpC = compararRecente(normalizada, existenteC);
        if (cmpC < 0) {
          rejeitados.categorias.push({ id: idC, motivo: 'desatualizado' });
          continue;
        }
        if (cmpC > 0) {
          if (!existenteC.deletado_em) {
            var chaveAntiga = chaveCategoriaNormalizada(existenteC.nome, existenteC.tipo);
            if (indiceCategorias[chaveAntiga] === idC) delete indiceCategorias[chaveAntiga];
          }
          seq++;
          normalizada.sequencia = seq;
          normalizada._rowIndex = existenteC._rowIndex;
          mapaCat[idC] = normalizada;
          updateRow(catSheet, existenteC._rowIndex, categoriaParaLinha(normalizada));
        }
        aceitos.categorias.push(idC);
      } else {
        seq++;
        normalizada.sequencia = seq;
        novasCats.push(normalizada);
        mapaCat[idC] = normalizada;
        aceitos.categorias.push(idC);
      }
      if (!normalizada.deletado_em) {
        indiceCategorias[chaveCategoriaNormalizada(normalizada.nome, normalizada.tipo)] = idC;
      }
    }

    if (novasCats.length > 0) {
      var startCat = catSheet.getLastRow() + 1;
      var linhasCats = novasCats.map(categoriaParaLinha);
      catSheet.getRange(startCat, 1, linhasCats.length, CATEGORIAS_HEADERS.length).setValues(linhasCats.map(function (r) { return sanitizarLinha(r); }));
      for (var nc = 0; nc < novasCats.length; nc++) novasCats[nc]._rowIndex = startCat + nc;
    }

    var novasMovs = [];
    for (var j = 0; j < movPush.length; j++) {
      var movOriginal = movPush[j];
      var idM = movOriginal && typeof movOriginal.transacao_id === 'string' ? movOriginal.transacao_id : '';
      var mov = movOriginal;
      if (movOriginal && typeof movOriginal.categoria_id === 'string' &&
          mapeamentoCategorias[movOriginal.categoria_id]) {
        mov = {};
        for (var campoMov in movOriginal) {
          if (Object.prototype.hasOwnProperty.call(movOriginal, campoMov)) mov[campoMov] = movOriginal[campoMov];
        }
        mov.categoria_id = mapeamentoCategorias[movOriginal.categoria_id];
      }
      var motivoM = validarMovimentacao(mov, mapaCat);
      if (motivoM) {
        rejeitados.movimentacoes.push({ id: idM, motivo: motivoM });
        continue;
      }
      var existenteM = mapaMov[idM];
      var normalizadaM = {
        transacao_id: mov.transacao_id,
        descricao: mov.descricao || '',
        valor: mov.valor,
        categoria_id: mov.categoria_id,
        data_transacao: mov.data_transacao,
        criado_em: mov.criado_em,
        atualizado_em: mov.atualizado_em,
        deletado_em: mov.deletado_em || null,
        restaurado_em: mov.restaurado_em || null,
        origem_registro: mov.origem_registro || 'manual',
        comprovante_url: mov.comprovante_url || '',
        dispositivo_origem: mov.dispositivo_origem || dispositivo.dispositivo_id || 'desconhecido',
        versao: mov.versao || 1,
        sequencia: 0,
        auditoria: mesclarAuditoria(existenteM ? existenteM.auditoria : '', mov.auditoria || '')
      };
      if (existenteM && existenteM.deletado_em && !normalizadaM.deletado_em &&
          !ehRestauracaoExplicita(normalizadaM, existenteM)) {
        rejeitados.movimentacoes.push({ id: idM, motivo: 'delete_wins' });
        continue;
      }
      if (existenteM) {
        var cmpM = compararRecente(normalizadaM, existenteM);
        if (cmpM < 0) {
          rejeitados.movimentacoes.push({ id: idM, motivo: 'desatualizado' });
          continue;
        }
        if (cmpM > 0) {
          seq++;
          normalizadaM.sequencia = seq;
          normalizadaM._rowIndex = existenteM._rowIndex;
          mapaMov[idM] = normalizadaM;
          updateRow(movSheet, existenteM._rowIndex, movimentacaoParaLinha(normalizadaM));
        }
        aceitos.movimentacoes.push(idM);
      } else {
        seq++;
        normalizadaM.sequencia = seq;
        novasMovs.push(normalizadaM);
        mapaMov[idM] = normalizadaM;
        aceitos.movimentacoes.push(idM);
      }
    }

    if (novasMovs.length > 0) {
      var startMov = movSheet.getLastRow() + 1;
      var linhasMovs = novasMovs.map(movimentacaoParaLinha);
      movSheet.getRange(startMov, 1, linhasMovs.length, MOVIMENTACOES_HEADERS.length).setValues(linhasMovs.map(function (r) { return sanitizarLinha(r); }));
      for (var nm = 0; nm < novasMovs.length; nm++) novasMovs[nm]._rowIndex = startMov + nm;
    }

    PropertiesService.getScriptProperties().setProperty('SYNC_SEQ', String(seq));

    var cursorAnterior = Number(dados.cursor) || 0;
    var cursorReset = false;
    if (cursorAnterior > seq) {
      // Planilha limpa/reconstruída: o cursor do device ficou à frente da
      // sequência atual. Reset para 0 e reenvia tudo desde o início.
      cursorAnterior = 0;
      cursorReset = true;
    }
    var alteracoesCats = [];
    for (var idc in mapaCat) {
      if (Object.prototype.hasOwnProperty.call(mapaCat, idc) && mapaCat[idc].sequencia > cursorAnterior) {
        var c = mapaCat[idc];
        alteracoesCats.push({
          categoria_id: c.categoria_id, nome: c.nome, tipo: c.tipo,
          criado_em: c.criado_em, atualizado_em: c.atualizado_em,
          deletado_em: c.deletado_em, versao: c.versao
        });
      }
    }
    var alteracoesMovs = [];
    for (var idm in mapaMov) {
      if (Object.prototype.hasOwnProperty.call(mapaMov, idm) && mapaMov[idm].sequencia > cursorAnterior) {
        var m = mapaMov[idm];
        alteracoesMovs.push({
          transacao_id: m.transacao_id, descricao: m.descricao, valor: m.valor,
          categoria_id: m.categoria_id, data_transacao: m.data_transacao,
          criado_em: m.criado_em, atualizado_em: m.atualizado_em,
          deletado_em: m.deletado_em, origem_registro: m.origem_registro,
          comprovante_url: m.comprovante_url, dispositivo_origem: m.dispositivo_origem,
          versao: m.versao, auditoria: m.auditoria || ''
        });
      }
    }

    return {
      ok: true,
      aceitos: aceitos,
      rejeitados: rejeitados,
      mapeamento_categorias: mapeamentoCategorias,
      alteracoes: { categorias: alteracoesCats, movimentacoes: alteracoesMovs },
      cursor: seq,
      cursor_reset: cursorReset,
      dispositivo_id: dispositivo.dispositivo_id
    };
  } finally {
    lock.releaseLock();
  }
}
