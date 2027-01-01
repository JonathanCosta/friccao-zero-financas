/**
 * Auth.gs — Provisionamento de dispositivos e validação de tokens.
 * O token é recebido DENTRO do corpo JSON (nunca do header Authorization).
 * A planilha guarda apenas o hash SHA-256 do token, nunca o valor em texto.
 */

var SHEET_DISPOSITIVOS = 'dispositivos';
var DISPOSITIVOS_HEADERS = [
  'dispositivo_id', 'nome_dispositivo', 'token_hash', 'criado_em',
  'ultimo_uso_em', 'revogado_em', 'escopo'
];

var COL_DISPOSITIVO_ID = 0;
var COL_NOME_DISPOSITIVO = 1;
var COL_TOKEN_HASH = 2;
var COL_CRIADO_EM = 3;
var COL_ULTIMO_USO_EM = 4;
var COL_REVOGADO_EM = 5;
var COL_ESCOPO = 6;

function verificarChaveMestra(chaveInformada) {
  var chaveSecreta = PropertiesService.getScriptProperties().getProperty('CHAVE_SECRETA');
  if (!chaveSecreta || !chaveInformada) return false;
  return compararTempoConstante(chaveInformada, chaveSecreta);
}

function getDispositivosSheet() {
  var sheet = getOrCreateSheet(SHEET_DISPOSITIVOS, DISPOSITIVOS_HEADERS);
  var header = sheet.getRange(1, COL_TOKEN_HASH + 1).getValue();
  if (String(header || '').trim() === 'token_acesso') {
    sheet.getRange(1, COL_TOKEN_HASH + 1).setValue('token_hash');
  }
  return sheet;
}

/**
 * buscarDispositivoPorToken(token)
 * Busca a linha da aba `dispositivos` pelo hash do token.
 * Retorna { linha, dispositivo } (dispositivo = objeto com os campos da linha)
 * ou null se não encontrar/revogado/sem escopo sync.
 */
function buscarDispositivoPorToken(token) {
  if (!token) return null;
  try {
    var sheet = getDispositivosSheet();
    var hash = gerarHashHex(token);
    var linha = findRowByKeyFast(sheet, COL_TOKEN_HASH, hash);
    if (!linha) return null;
    var dados = sheet.getRange(linha, 1, 1, DISPOSITIVOS_HEADERS.length).getValues()[0];

    if (valorTexto(dados[COL_REVOGADO_EM])) return null;
    var escopo = valorTexto(dados[COL_ESCOPO]) || 'sync';
    var escopos = escopo.split(',').map(function (e) { return e.trim(); });
    if (escopos.indexOf('sync') < 0 && escopos.indexOf('*') < 0) return null;

    return {
      linha: linha,
      dispositivo: {
        dispositivo_id: valorTexto(dados[COL_DISPOSITIVO_ID]),
        nome_dispositivo: valorTexto(dados[COL_NOME_DISPOSITIVO]),
        criado_em: valorTexto(dados[COL_CRIADO_EM]),
        escopo: escopo
      }
    };
  } catch (e) {
    console.error('Erro ao buscar dispositivo por token: ' + e.message);
  }
  return null;
}

function validateToken(token, escopoNecessario) {
  var necessario = escopoNecessario || 'sync';
  if (necessario !== 'sync') return null;
  var encontrada = buscarDispositivoPorToken(token);
  if (!encontrada) return null;

  try {
    getDispositivosSheet()
      .getRange(encontrada.linha, COL_ULTIMO_USO_EM + 1)
      .setValue(new Date().toISOString());
  } catch (e) {
    console.error('Falha ao atualizar ultimo_uso_em: ' + e.message);
  }

  return encontrada.dispositivo;
}

/**
 * doProvision(dados)
 * Com `token_atual` válido (escopo sync, não revogado), reaproveita a linha do
 * dispositivo: troca token_hash, atualiza nome_dispositivo e ultimo_uso_em,
 * mantém dispositivo_id e retorna `reaproveitado: true`.
 * Sem token_atual válido, cria dispositivo novo com `reaproveitado: false`.
 */
function doProvision(dados) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var nomeDispositivo = String(dados.nome_dispositivo || 'Desconhecido').slice(0, 100);
    var agora = new Date().toISOString();
    var sheet = getDispositivosSheet();

    var encontrada = null;
    if (dados.token_atual) {
      encontrada = buscarDispositivoPorToken(String(dados.token_atual));
    }

    if (encontrada) {
      var token = gerarToken();
      var tokenHash = gerarHashHex(token);
      sheet.getRange(encontrada.linha, COL_TOKEN_HASH + 1).setValue(tokenHash);
      sheet.getRange(encontrada.linha, COL_NOME_DISPOSITIVO + 1).setValue(nomeDispositivo);
      sheet.getRange(encontrada.linha, COL_ULTIMO_USO_EM + 1).setValue(agora);
      return {
        ok: true,
        sucesso: true,
        dispositivo_id: encontrada.dispositivo.dispositivo_id,
        token_acesso: token,
        escopo: 'sync',
        criado_em: encontrada.dispositivo.criado_em || agora,
        reaproveitado: true
      };
    }

    var tokenNovo = gerarToken();
    var tokenHashNovo = gerarHashHex(tokenNovo);
    var dispositivoId = gerarToken();
    appendRow(sheet, [
      dispositivoId, nomeDispositivo, tokenHashNovo, agora, agora, '', 'sync'
    ]);

    return {
      ok: true,
      sucesso: true,
      dispositivo_id: dispositivoId,
      token_acesso: tokenNovo,
      escopo: 'sync',
      criado_em: agora,
      reaproveitado: false
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * doValidarToken(dados): token válido (escopo sync, não revogado) retorna
 * { ok: true, dispositivo_id, nome_dispositivo }; caso contrário
 * { ok: false, erro: 'nao_autorizado' }.
 */
function doValidarToken(dados) {
  var dispositivo = validateToken(dados.token, 'sync');
  if (!dispositivo) {
    return { ok: false, erro: 'nao_autorizado' };
  }
  return {
    ok: true,
    dispositivo_id: dispositivo.dispositivo_id,
    nome_dispositivo: dispositivo.nome_dispositivo
  };
}

/**
 * doRenomearDispositivo(dados): exige token válido; nome aparado, não vazio,
 * até 100 caracteres. Atualiza nome_dispositivo e ultimo_uso_em na linha.
 */
function doRenomearDispositivo(dados) {
  var dispositivo = validateToken(dados.token, 'sync');
  if (!dispositivo) {
    return { ok: false, erro: 'nao_autorizado' };
  }

  var nome = String(dados.nome_dispositivo === undefined || dados.nome_dispositivo === null ? '' : dados.nome_dispositivo).trim();
  if (!nome || nome.length > 100) {
    return { ok: false, erro: 'nome_invalido' };
  }

  try {
    var sheet = getDispositivosSheet();
    var hash = gerarHashHex(dados.token);
    var linha = findRowByKeyFast(sheet, COL_TOKEN_HASH, hash);
    if (!linha) return { ok: false, erro: 'nao_autorizado' };
    sheet.getRange(linha, COL_NOME_DISPOSITIVO + 1).setValue(nome);
    sheet.getRange(linha, COL_ULTIMO_USO_EM + 1).setValue(new Date().toISOString());
  } catch (e) {
    console.error('Erro ao renomear dispositivo: ' + e.message);
    return { ok: false, erro: 'erro_interno_servidor' };
  }

  return {
    ok: true,
    dispositivo_id: dispositivo.dispositivo_id,
    nome_dispositivo: nome
  };
}

function gerarToken() {
  return Utilities.getUuid();
}
