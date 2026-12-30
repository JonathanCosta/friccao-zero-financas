/**
 * Resumo.gs — Ação de leitura resumida para as Muses (action: resumo_semanal).
 * Autenticação por chave de Muse com escopo próprio 'leitura_resumo'.
 * Lê a planilha em lote e devolve apenas agregados da semana (segunda a domingo),
 * sem expor transacao_id, tokens, hashes nem a lista completa de lançamentos.
 */

var ESCOPO_RESUMO = 'leitura_resumo';

function hojeSaoPaulo() {
  return Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'yyyy-MM-dd');
}

function dataUTCparaISO(d) {
  var ano = d.getUTCFullYear();
  var mes = ('0' + (d.getUTCMonth() + 1)).slice(-2);
  var dia = ('0' + d.getUTCDate()).slice(-2);
  return ano + '-' + mes + '-' + dia;
}

function somarDiasISO(dataISO, dias) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataISO);
  var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + dias);
  return dataUTCparaISO(d);
}

function semanaDeReferencia(dataISO) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataISO);
  var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  var diaSemana = d.getUTCDay(); // 0 = domingo .. 6 = sabado
  var deslocamentoSegunda = (diaSemana + 6) % 7;
  var inicio = somarDiasISO(dataISO, -deslocamentoSegunda);
  var fim = somarDiasISO(inicio, 6);
  return { inicio: inicio, fim: fim };
}

function normalizarDataMovimento(valor) {
  if (valor instanceof Date) {
    return Utilities.formatDate(valor, 'America/Sao_Paulo', 'yyyy-MM-dd');
  }
  var texto = valorTexto(valor);
  if (!texto) return '';
  var m = /^(\d{4}-\d{2}-\d{2})/.exec(texto);
  if (!m) return '';
  return validarDataISO(m[1]) ? m[1] : '';
}

function valorEmCentavos(valor) {
  var n = typeof valor === 'number' ? valor : Number(valor);
  if (!isFinite(n) || n === 0) return 0;
  return Math.round(n * 100);
}

function lerNomesCategoriasResumo() {
  var mapa = {};
  var sheet;
  try {
    sheet = getSheet(SHEET_CATEGORIAS);
  } catch (e) {
    return mapa;
  }
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return mapa;
  var values = sheet.getRange(2, 1, lastRow - 1, CATEGORIAS_HEADERS.length).getValues();
  for (var i = 0; i < values.length; i++) {
    var row = padLinha(values[i], CATEGORIAS_HEADERS.length);
    var id = valorTexto(row[COL_CATEGORIA_ID]);
    if (!id) continue;
    mapa[id] = valorTexto(row[COL_CAT_NOME]);
  }
  return mapa;
}

function calcularResumoSemanal(semana, semanaAnterior, movimentos, nomesCategorias) {
  var totais = {
    entradas_centavos: 0,
    saidas_centavos: 0,
    saldo_centavos: 0,
    lancamentos: 0
  };
  var totaisAnterior = { entradas_centavos: 0, saidas_centavos: 0 };
  var porCategoriaAtual = {};
  var porCategoriaAnterior = {};
  var porOrigem = {};
  var gastos = [];

  for (var i = 0; i < movimentos.length; i++) {
    var mov = movimentos[i];
    if (mov.deletado_em) continue;
    var data = mov.data_transacao;
    if (!data) continue;

    var naAtual = data >= semana.inicio && data <= semana.fim;
    var naAnterior = data >= semanaAnterior.inicio && data <= semanaAnterior.fim;
    if (!naAtual && !naAnterior) continue;

    var centavos = mov.valor_centavos;
    var categoria = nomesCategorias[mov.categoria_id];
    if (!categoria) categoria = 'Sem categoria';
    var tipo = centavos > 0 ? 'entrada' : 'saida';
    var absoluto = Math.abs(centavos);
    var chaveCategoria = categoria + '|' + tipo;

    if (naAnterior) {
      if (tipo === 'entrada') totaisAnterior.entradas_centavos += absoluto;
      else totaisAnterior.saidas_centavos += absoluto;
      if (!porCategoriaAnterior[chaveCategoria]) porCategoriaAnterior[chaveCategoria] = 0;
      porCategoriaAnterior[chaveCategoria] += absoluto;
    }

    if (!naAtual) continue;

    totais.lancamentos++;
    if (tipo === 'entrada') {
      totais.entradas_centavos += absoluto;
    } else {
      totais.saidas_centavos += absoluto;
      gastos.push({
        data: data,
        descricao: mov.descricao,
        categoria: categoria,
        valor_centavos: absoluto
      });
    }

    if (!porCategoriaAtual[chaveCategoria]) {
      porCategoriaAtual[chaveCategoria] = {
        categoria: categoria,
        tipo: tipo,
        total_centavos: 0,
        lancamentos: 0
      };
    }
    porCategoriaAtual[chaveCategoria].total_centavos += absoluto;
    porCategoriaAtual[chaveCategoria].lancamentos++;

    var origem = mov.origem || 'desconhecido';
    if (!porOrigem[origem]) {
      porOrigem[origem] = { origem: origem, lancamentos: 0, saidas_centavos: 0 };
    }
    porOrigem[origem].lancamentos++;
    if (tipo === 'saida') porOrigem[origem].saidas_centavos += absoluto;
  }

  totais.saldo_centavos = totais.entradas_centavos - totais.saidas_centavos;

  var por_categoria = [];
  for (var chave in porCategoriaAtual) {
    if (!Object.prototype.hasOwnProperty.call(porCategoriaAtual, chave)) continue;
    var item = porCategoriaAtual[chave];
    var anterior = porCategoriaAnterior[chave] || 0;
    por_categoria.push({
      categoria: item.categoria,
      tipo: item.tipo,
      total_centavos: item.total_centavos,
      lancamentos: item.lancamentos,
      delta_centavos_vs_anterior: item.total_centavos - anterior
    });
  }
  por_categoria.sort(function (a, b) {
    // Saídas primeiro, por total de saída desc; entradas separadas por tipo.
    if (a.tipo !== b.tipo) return a.tipo === 'saida' ? -1 : 1;
    if (b.total_centavos !== a.total_centavos) return b.total_centavos - a.total_centavos;
    return a.categoria < b.categoria ? -1 : (a.categoria > b.categoria ? 1 : 0);
  });

  gastos.sort(function (a, b) {
    if (b.valor_centavos !== a.valor_centavos) return b.valor_centavos - a.valor_centavos;
    if (a.data !== b.data) return a.data < b.data ? -1 : 1;
    return a.descricao < b.descricao ? -1 : (a.descricao > b.descricao ? 1 : 0);
  });
  var maiores_gastos = gastos.slice(0, 5);

  var por_origem = [];
  for (var chaveOrigem in porOrigem) {
    if (!Object.prototype.hasOwnProperty.call(porOrigem, chaveOrigem)) continue;
    por_origem.push(porOrigem[chaveOrigem]);
  }
  por_origem.sort(function (a, b) {
    if (b.saidas_centavos !== a.saidas_centavos) return b.saidas_centavos - a.saidas_centavos;
    if (b.lancamentos !== a.lancamentos) return b.lancamentos - a.lancamentos;
    return a.origem < b.origem ? -1 : (a.origem > b.origem ? 1 : 0);
  });

  var deltaSaidas = totais.saidas_centavos - totaisAnterior.saidas_centavos;
  var percentual = null;
  if (totaisAnterior.saidas_centavos > 0) {
    percentual = Math.round((deltaSaidas / totaisAnterior.saidas_centavos) * 10000) / 100;
  } else if (totais.saidas_centavos === 0) {
    percentual = 0;
  }

  return {
    semana: semana,
    semana_anterior: semanaAnterior,
    totais: totais,
    comparacao: {
      saidas_centavos_delta: deltaSaidas,
      saidas_percentual: percentual
    },
    por_categoria: por_categoria,
    maiores_gastos: maiores_gastos,
    por_origem: por_origem
  };
}

function doResumoSemanal(dados) {
  var muse = autenticarMuse(dados.chave_muse, ESCOPO_RESUMO);
  if (!muse) return { ok: false, erro: 'nao_autorizado' };

  var referencia;
  if (dados.semana_inicio !== undefined && dados.semana_inicio !== null && dados.semana_inicio !== '') {
    referencia = dados.semana_inicio;
  } else if (dados.data_referencia !== undefined && dados.data_referencia !== null && dados.data_referencia !== '') {
    referencia = dados.data_referencia;
  } else {
    referencia = hojeSaoPaulo();
  }
  if (typeof referencia !== 'string' || !validarDataISO(referencia)) {
    return { ok: false, erro: 'data_invalida' };
  }

  var semana = semanaDeReferencia(referencia);
  var semanaAnterior = semanaDeReferencia(somarDiasISO(semana.inicio, -7));
  var nomesCategorias = lerNomesCategoriasResumo();
  var movimentos = [];

  var movSheet;
  try {
    movSheet = getSheet(SHEET_MOVIMENTACOES);
  } catch (e) {
    movSheet = null;
  }
  if (movSheet) {
    var lastRow = movSheet.getLastRow();
    if (lastRow >= 2) {
      var values = movSheet.getRange(2, 1, lastRow - 1, MOVIMENTACOES_HEADERS.length).getValues();
      for (var i = 0; i < values.length; i++) {
        var row = padLinha(values[i], MOVIMENTACOES_HEADERS.length);
        if (valorTexto(row[COL_DELETADO_EM])) continue;
        movimentos.push({
          descricao: valorTexto(row[COL_DESCRICAO]),
          valor_centavos: valorEmCentavos(row[COL_VALOR]),
          categoria_id: valorTexto(row[COL_CATEGORIA_ID_MOV]),
          data_transacao: normalizarDataMovimento(row[COL_DATA_TRANSACAO]),
          deletado_em: null,
          origem: valorTexto(row[COL_ORIGEM_REGISTRO]) ||
            valorTexto(row[COL_DISPOSITIVO_ORIGEM]) || 'desconhecido'
        });
      }
    }
  }

  var resumo = calcularResumoSemanal(semana, semanaAnterior, movimentos, nomesCategorias);
  resumo.ok = true;
  return resumo;
}
