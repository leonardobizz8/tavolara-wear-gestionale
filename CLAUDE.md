# CLAUDE.md — Tavolara Wear (Gestionale Finanziario & Modulo Ordini)

Questo file contiene le istruzioni di progetto per **Claude** (Claude Code, Claude Desktop, Claude Projects).

---

## 1. Panoramica del Progetto

Piattaforma proprietaria full-stack per **Tavolara Wear** composta da:
1. **Gestionale Finanziario & Business Hub** (SPA per i soci: Overview KPI + grafici Chart.js, Attivo/Entrate, Passivo/Uscite in categorie `trasporto`, `imballaggio`, `prove`, `magliette`, `altre`, Gestione Ordini, Insights & Analytics con matrice Taglia × Colore, Import/Sync Excel & Google Sheets, Export CSV).
2. **Modulo Ordini Clienti** (`/modulo`, `/ordina`, `/ordine/<token>`): configuratore taglia/colore con disponibilità in tempo reale, calcolo spedizione (`locker`, `home`, `hand`), codici sconto (`TAVOLARA5`), generazione causale bonifico univoca e ricevuta protetta da `order_token`.
3. **Persistenza Ibrida**: SQLite locale in modalità WAL (`data/tavolara_orders.db`, copiato in `/tmp/tavolara_orders.db` su Vercel) + sincronizzazione Excel (`data/tavolara_ordini_live.xlsx`) / Google Sheets + integrazione Supabase PostgreSQL.

---

## 2. Stack & Architettura

- **Backend**: Python standard library (`http.server.HTTPServer` + `socketserver.ThreadingMixIn` in `server.py`), zero framework esterni (solo `openpyxl` e `requests` in `requirements.txt`).
- **Deploy Serverless**: Vercel (`vercel.json` + entrypoint `api/index.py` che wrappa `TavolaraHandler`).
- **Frontend**: Vanilla HTML/CSS/JS + Chart.js (`public/js/chart.umd.min.js`) + client Supabase opzionale (`public/js/supabaseClient.js`).
- **Database**:
  - Locale: SQLite (`database.py` -> `data/tavolara_orders.db`).
  - Cloud: Supabase (`supabase_tavolara_schema.sql` / `supabase_schema.sql`), configurato via `.env` / variabili Vercel.

---

## 3. Mappa dei File Principali

### Backend & Sync (Root)
- `server.py` — Server HTTP multi-thread, autenticazione admin (HMAC/token/cookie), routing API `/api/*`, routing SPA statico e avvio di `ExcelAutoWatcher` (ogni 5s).
- `database.py` — Inizializzazione SQLite (`init_db()`), tabelle `config`, `variants`, `discount_codes`, `orders`, `order_items`, `admin_sessions`, `incomes`, `expenses` e supporto `/tmp` su Vercel.
- `financial.py` — Motore finanziario: overview KPI, ripartizione soci, CRUD entrate/uscite, analytics taglie/colori/matrice, export CSV UTF-8 BOM (`;`).
- `excel_sync.py` — Motore di sincronizzazione bidirezionale tra file Excel live (`data/tavolara_ordini_live.xlsx`), Google Sheets/Drive, SQLite e Supabase.
- `api/index.py` — Entrypoint Vercel Serverless Function che normalizza `?__path__=` e delega a `TavolaraHandler`.
- `vercel.json` — Regole di rewrite per `/api/*`, `/modulo`, `/ordina`, `/admin`, `/gestionale`, ecc. e header CORS/PWA.

### Frontend (`public/` vs `static/` vs `ordina/`)
- **`public/`** — **CARTELLA ATTIVA PRINCIPALE** servita sia in locale da `server.py` (prioritaria se esiste) sia da Vercel:
  - `public/admin.html` & `public/index.html` — SPA del Gestionale Finanziario (vedi nota di attenzione sotto!).
  - `public/modulo.html` — Modulo pubblico d'ordine clienti.
  - `public/css/admin.css`, `public/css/style.css`
  - `public/js/admin.js`, `public/js/app.js`, `public/js/supabaseClient.js`, `public/js/chart.umd.min.js`
  - `public/manifest.json`, `public/sw.js`, `public/assets/`
- **`static/`** — Copia legacy/secondaria: `server.py` la usa **solo** se `public/` non esiste. Alcune modifiche recenti sono in `public/` e non replicate in `static/`.
- **`ordina/`** (e `ordina.zip`) — Pacchetto standalone pronto per essere trascinato in un sito esterno (`tavolarawear.it/ordina`), con `ordina/ISTRUZIONI_INTEGRAZIONE.txt`.

### Script, Schema & Documenti
- `supabase_tavolara_schema.sql` — Schema PostgreSQL ufficiale Tavolara Wear (con RLS).
- `supabase_schema.sql` — Schema Supabase precedente/alternativo.
- `scripts/` — Script di migrazione verso Supabase (`migrate_to_supabase.py`, `execute_supabase_migration.py`, `split_chunks.py`).
- `clean_test_orders.py` — Pulisce solo record `TEST` da SQLite/Supabase mantenendo ordini reali.
- `build_documents.py`, `generate_pdf.py` — Generazione Excel pianificazione stock e PDF ordine fornitore.
- `test_suite.py`, `test_financial_suite.py`, `test_supabase_integration.py` — Suite di test.

---

## 4. Comandi Rapidi

```bash
# Avvio server locale (porta 8080)
python3 server.py
# -> Gestionale Admin: http://localhost:8080/  (oppure /admin)
# -> Modulo Ordini:    http://localhost:8080/modulo  (oppure /ordina)

# Inizializzazione DB manuale
python3 database.py

# Test (con server avviato o secondo script)
python3 test_suite.py
python3 test_financial_suite.py
python3 test_supabase_integration.py
```

---

## 5. Attenzioni Critiche (Leggere Prima di Modificare)

1. **Un solo file per il gestionale: `public/admin.html`**:
   - `public/index.html` è stato eliminato (2026-11-26): sia `server.py` sia `vercel.json` servono `public/admin.html`.
2. **Supabase è l'unica fonte dei dati** (fase 1 sicurezza, 2026-11-26):
   - Modulo: ordini solo tramite RPC `create_tavolara_order` (prezzi ricalcolati dal DB, incasso creato dal DB). Il server Python inoltra a Supabase (`supabase_rest.py`) quando è configurato.
   - Gestionale: legge/scrive solo via `public/js/supabaseClient.js`; niente fallback silenziosi su SQLite e niente doppie scritture.
   - Accesso: account Supabase Auth personali; abilitati solo se `profiles.role` in (`admin`, `partner`) — funzione `is_admin()`. Il server verifica lo stesso token.
   - RLS: `anon` non legge ordini/clienti/incassi/spese. Migrazione: `supabase/migrations/20261126_fase1_sicurezza.sql`. Registro modifiche: tabella `activity_log`.
   - SQLite/Excel restano per sviluppo locale e import/export manuale.
3. **Routing `/` nel vecchio `README.md`**:
   - `README.md` descrive `/` come modulo clienti e `/admin` come dashboard, ma nel codice attuale (`server.py` e `vercel.json`) `/` apre il **Gestionale**, mentre il modulo clienti è su `/modulo` e `/ordina`.
4. **File `.env` e Sicurezza**:
   - **NON leggere, esporre o committare mai `.env`**. Usa `.env.example` come riferimento.
   - Usa esclusivamente il progetto Supabase **Tavolara Wear** (mai credenziali di vecchi database come "Blooming", come indicato in `.env.example`).
   - Nessuna password nel codice: in produzione si usa Supabase Auth; `ADMIN_PASSWORD` serve solo in locale senza Supabase.
5. **Effimero su Vercel**:
   - Su Vercel (`/tmp/tavolara_orders.db`) il filesystem SQLite non è persistente tra cold start: per persistenza cloud reale fanno fede **Supabase** e/o il sync con **Excel / Google Sheets**.
6. **Ordini: pagamento e consegna (2026-12-09)**:
   - `orders.payment_status` (`da_pagare`/`pagato`) e `orders.fulfillment_status` (`in_preparazione`/`consegnato`) sono INDIPENDENTI; `orders.status` è solo compatibilità (derivato).
   - Scritture admin solo via RPC `admin_set_order_state` / `admin_save_order` / `admin_delete_order` (migrazione `20261208_ordini_pagamento_consegna.sql`); l'incasso in `transactions` è una riga per ordine, aggiornata mai duplicata.
   - Raggruppare = solo `orders.shipping_group` (nessuna nuova vendita). Notifiche: coda `order_notifications` + `notifications.py`. UI: `public/js/orders-ui.js`. Test SQL: `scripts/sql_tests/`.
7. **Modifiche locali non committate**:
   - Prima di fare commit o merge, controlla `git status` (ci sono modifiche in `server.py`, `financial.py`, `clean_test_orders.py`, `public/admin.html`, `public/css/admin.css`, `public/js/admin.js`, `public/js/app.js`, `static/js/app.js`, `data/`).

---

## 6. Cartella di Handoff Dettagliata

Per contesto esteso, elenco completo endpoint API, istruzioni d'uso e bundle sorgente pronti per l'upload su Claude.ai, vedi la cartella:
`CLAUDE_HANDOFF/`
- `CLAUDE_HANDOFF/00_LEGGIMI_E_PROMPT_PER_CLAUDE.md`
- `CLAUDE_HANDOFF/01_ARCHITETTURA_API_E_DB.md`
- `CLAUDE_HANDOFF/02_STATO_ATTUALE_E_ATTENZIONI.md`
