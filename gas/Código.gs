/**
 * Código.gs — Entrypoint do Web App GAS.
 * Recebe POST com Content-Type: text/plain e JSON no body.
 * Contrato único: toda resposta tem booleano `ok`.
 * Erro de autenticação usa sempre `nao_autorizado`.
 * Rotas: provision | validar_token | renomear_dispositivo | sync2 | lancar | resumo_semanal.
 */

function respostaJSON(obj) {
  var saida = ContentService.createTextOutput();
  saida.setMimeType(ContentService.MimeType.JSON);
  saida.setContent(JSON.stringify(obj));
  return saida;
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return respostaJSON({ ok: false, erro: 'requisicao_invalida' });
    }

    var dados;
    try {
      dados = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return respostaJSON({ ok: false, erro: 'requisicao_invalida' });
    }

    var action = dados.action || '';

    // Cofre de credenciais injeta a chave na URL, nao no body.
    if (!dados.chave_muse && e.parameter && e.parameter.chave_muse) {
      dados.chave_muse = e.parameter.chave_muse;
    }

    if (action === 'provision') {
      if (!verificarChaveMestra(dados.chave)) {
        return respostaJSON({ ok: false, erro: 'nao_autorizado' });
      }
      return respostaJSON(doProvision(dados));
    }

    if (action === 'validar_token') {
      return respostaJSON(doValidarToken(dados));
    }

    if (action === 'renomear_dispositivo') {
      return respostaJSON(doRenomearDispositivo(dados));
    }

    if (action === 'sync2') {
      var token = dados.token || '';
      var dispositivo = validateToken(token, 'sync');
      if (!dispositivo) {
        return respostaJSON({ ok: false, erro: 'nao_autorizado' });
      }
      return respostaJSON(doSync2(dados, dispositivo));
    }

    if (action === 'lancar') {
      return respostaJSON(doLancar(dados));
    }

    if (action === 'resumo_semanal') {
      return respostaJSON(doResumoSemanal(dados));
    }

    return respostaJSON({ ok: false, erro: 'acao_invalida' });
  } catch (err) {
    console.error('Erro critico no doPost: ' + err.stack);
    return respostaJSON({ ok: false, erro: 'erro_interno_servidor' });
  }
}

function doGet(e) {
  return respostaJSON({ ok: true, status: 'ok', app: 'Financeiro PWA' });
}
