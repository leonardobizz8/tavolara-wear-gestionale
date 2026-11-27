/**
 * Tavolara Wear — scrittura automatica nel foglio "ordini".
 *
 * Il gestionale chiama questo script quando un cliente compila il modulo
 * "Spedizione e pagamento" e lui scrive indirizzo, telefono e pagamento scelto
 * nelle righe di quel cliente (trovate con la colonna "N. ordine").
 *
 * Non tocca mai le celle con una formula e non tocca "Pagamento ricevuto":
 * quella la segnate voi quando vedete arrivare i soldi.
 *
 * Installazione: vedi google_apps_script/ISTRUZIONI.md
 */

// Deve essere uguale a GOOGLE_SHEET_WEBHOOK_SECRET su Vercel.
var SECRET = 'SCRIVI-QUI-LA-PAROLA-SEGRETA';

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!SECRET || SECRET.indexOf('SCRIVI-QUI') === 0 || body.secret !== SECRET) {
      return reply_({ ok: false, error: 'Parola segreta errata' });
    }
    var rows = (body.rows || []).map(Number).filter(function (n) { return n > 0; });
    var values = body.values || {};
    if (!rows.length) return reply_({ ok: false, error: 'Nessuna riga indicata' });

    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      return reply_(writeRows_(rows, values));
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return reply_({ ok: false, error: String(err) });
  }
}

function writeRows_(rows, values) {
  var sheet = findSheet_();
  var data = sheet.getDataRange().getValues();

  // Riga di intestazione: quella che contiene "Cliente"
  var headerIdx = -1;
  for (var r = 0; r < Math.min(data.length, 30); r++) {
    if (data[r].some(function (c) { return norm_(c) === 'cliente'; })) { headerIdx = r; break; }
  }
  if (headerIdx < 0) return { ok: false, error: "Intestazione con 'Cliente' non trovata" };

  var header = data[headerIdx].map(norm_);
  var numCol = header.findIndex(function (h) { return h.indexOf('n. ordine') === 0 || h.indexOf('n ordine') === 0 || h === 'numero'; });
  if (numCol < 0) return { ok: false, error: "Colonna 'N. ordine' non trovata" };

  // Colonna per ogni campo; quelle che mancano vengono aggiunte in fondo
  var cols = {};
  Object.keys(values).forEach(function (name) {
    var idx = header.indexOf(norm_(name));
    if (idx < 0) {
      idx = firstFreeColumn_(data[headerIdx]);
      sheet.getRange(headerIdx + 1, idx + 1).setValue(name).setFontWeight('bold');
      data[headerIdx][idx] = name;
      header[idx] = norm_(name);
    }
    cols[name] = idx;
  });

  var wanted = {};
  rows.forEach(function (n) { wanted[n] = true; });

  var updated = 0;
  for (var i = headerIdx + 1; i < data.length; i++) {
    var n = Number(data[i][numCol]);
    if (!wanted[n]) continue;
    Object.keys(cols).forEach(function (name) {
      var cell = sheet.getRange(i + 1, cols[name] + 1);
      if (cell.getFormula()) return; // mai sovrascrivere formule
      var v = values[name] == null ? '' : String(values[name]);
      // Telefono: non cancellare un numero già presente se il cliente non ne ha dato uno
      if (name === 'Telefono' && !v) return;
      cell.setNumberFormat('@').setValue(v);
    });
    updated++;
  }
  return { ok: true, updated: updated };
}

function findSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getName().toLowerCase().indexOf('ordin') >= 0) return sheets[i];
  }
  return sheets[0];
}

function firstFreeColumn_(headerRow) {
  for (var c = headerRow.length - 1; c >= 0; c--) {
    if (String(headerRow[c]).trim() !== '') return c + 1;
  }
  return 0;
}

function norm_(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Prova manuale dall'editor: scrive un indirizzo finto nella riga con N. ordine 999 (se esiste). */
function provaScrittura() {
  Logger.log(JSON.stringify(writeRows_([999], { 'Tipo spedizione': 'PROVA' })));
}
