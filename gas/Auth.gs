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

function doProvision(dados) {
  var nomeDispositivo = String(dados.nome_dispositivo || 'Desconhecido').slice(0, 100);
  var token = gerarToken();
  var tokenHash = gerarHashHex(token);
  var agora = new Date().toISOString();

  var sheet = getDispositivosSheet();
  var dispositivoId = gerarToken();
  appendRow(sheet, [
    dispositivoId, nomeDispositivo, tokenHash, agora, '', '', 'sync'
  ]);

  return {
    ok: true,
    sucesso: true,
    dispositivo_id: dispositivoId,
    token_acesso: token,
    escopo: 'sync',
    criado_em: agora
  };
}

function validateToken(token, escopoNecessario) {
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
    var necessario = escopoNecessario || 'sync';
    if (escopos.indexOf(necessario) < 0 && escopos.indexOf('*') < 0) return null;

    try {
      sheet.getRange(linha, COL_ULTIMO_USO_EM + 1).setValue(new Date().toISOString());
    } catch (e) {
      console.error('Falha ao atualizar ultimo_uso_em: ' + e.message);
    }

    return {
      dispositivo_id: valorTexto(dados[COL_DISPOSITIVO_ID]),
      nome_dispositivo: valorTexto(dados[COL_NOME_DISPOSITIVO]),
      escopo: escopo
    };
  } catch (e) {
    console.error('Erro ao validar token: ' + e.message);
  }
  return null;
}

function gerarToken() {
  return Utilities.getUuid();
}
