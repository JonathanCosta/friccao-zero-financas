/**
 * Camada de abstração para acesso às abas da planilha.
 * NUNCA usar getSheets() por índice — sempre getSheetByName().
 */

function getOrCreateSheet(nome, headers) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(nome);
  if (sheet) {
    if (headers && headers.length > 0) ensureHeaders(sheet, headers);
    return sheet;
  }

  sheet = ss.insertSheet(nome);
  if (headers && headers.length > 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return sheet;
}

function getSheet(nome) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nome);
  if (!sheet) throw new Error('Aba "' + nome + '" não encontrada');
  return sheet;
}

function ensureHeaders(sheet, headers) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var atual = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var largura = Math.max(atual.length, headers.length);
  var novo = [];
  var mudou = false;

  for (var i = 0; i < largura; i++) {
    var existente = i < atual.length ? atual[i] : '';
    if (!existente && i < headers.length) {
      novo.push(headers[i]);
      mudou = true;
    } else {
      novo.push(existente);
    }
  }

  if (mudou) {
    sheet.getRange(1, 1, 1, novo.length).setValues([novo]);
  }
  return novo;
}

function findRowByKey(sheet, colIndex, key) {
  var dados = sheet.getDataRange().getValues();
  for (var i = 1; i < dados.length; i++) {
    if (String(dados[i][colIndex]) === String(key)) {
      return i + 1;
    }
  }
  return null;
}

function findRowByKeyFast(sheet, colIndex, key) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  var range = sheet.getRange(2, colIndex + 1, lastRow - 1, 1);
  var achado = range.createTextFinder(String(key)).matchEntireCell(true).findNext();
  return achado ? achado.getRow() : null;
}

function sanitizarCelulaSheet(valor) {
  if (typeof valor !== 'string') return valor;
  if (/^[=+\-@\t\r]/.test(valor)) return "'" + valor;
  return valor;
}

function dessanitizarCelulaSheet(valor) {
  if (typeof valor !== 'string') return valor;
  if (valor.length > 1 && valor.charAt(0) === "'" && /^[=+\-@\t\r]/.test(valor.charAt(1))) {
    return valor.substring(1);
  }
  return valor;
}

function sanitizarLinha(dados) {
  return dados.map(sanitizarCelulaSheet);
}

function appendRow(sheet, dados) {
  sheet.appendRow(sanitizarLinha(dados));
}

function updateRow(sheet, rowIndex, dados) {
  var numCols = dados.length;
  sheet.getRange(rowIndex, 1, 1, numCols).setValues([sanitizarLinha(dados)]);
}

function getHeaderRow(sheet) {
  var dados = sheet.getDataRange().getValues();
  return dados.length > 0 ? dados[0] : [];
}

function valorTexto(valor) {
  if (valor === null || valor === undefined) return '';
  if (valor instanceof Date) return valor.toISOString();
  return dessanitizarCelulaSheet(String(valor));
}

function normalizarISO(valor) {
  if (!valor) return '';
  if (valor instanceof Date) return valor.toISOString();
  return String(valor);
}

function gerarHashHex(texto) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(texto));
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += ('0' + b.toString(16)).slice(-2);
  }
  return hex;
}

function compararTempoConstante(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}
