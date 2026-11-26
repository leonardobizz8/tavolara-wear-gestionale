"""
Tavolara Wear — Live Excel Synchronization Engine
Continuously links and synchronizes the brand's Excel order spreadsheet
(tavolr ordini novembredicembre2026.xlsx) with SQLite and the Web Gestionale.
"""

import os
import openpyxl
import sqlite3
import json
import ssl
import urllib.request
import re
import shutil
import threading
from datetime import datetime, timezone
from database import get_db
import supabase_rest

# Token Supabase dell'admin che ha avviato la sincronizzazione manuale.
# Il watcher automatico non ha token: quindi NON scrive mai su Supabase da solo.
_ctx = threading.local()

def set_user_token(token):
    _ctx.user_token = token

def get_user_token():
    return getattr(_ctx, "user_token", None)

def safe_int(v, default=1):
    try:
        return int(float(str(v).strip()))
    except Exception:
        return default

def safe_float(v, default=0.0):
    try:
        return float(str(v).strip().replace(",", "."))
    except Exception:
        return default

def normalize_date_str(val, default_date=None):
    if not default_date:
        default_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if not val:
        return default_date
    if isinstance(val, datetime):
        return val.strftime("%Y-%m-%d")
    s = str(val).strip()
    m = re.match(r"^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$", s)
    if m:
        day, month, year = m.groups()
        return f"{year}-{int(month):02d}-{int(day):02d}"
    m2 = re.match(r"^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})", s)
    if m2:
        year, month, day = m2.groups()
        return f"{year}-{int(month):02d}-{int(day):02d}"
    return s[:10] if len(s) >= 10 else default_date

def read_supabase_env():
    """URL + chiave anon di Supabase (nessuna password salvata nel codice)."""
    return supabase_rest.read_env()

def get_live_excel_path():
    if os.environ.get("VERCEL"):
        tmp_excel = "/tmp/tavolara_ordini_live.xlsx"
        if not os.path.exists(tmp_excel) and os.path.exists(DEFAULT_EXCEL_PATH):
            try:
                import shutil
                shutil.copy2(DEFAULT_EXCEL_PATH, tmp_excel)
            except Exception:
                pass
        return tmp_excel
    return DEFAULT_EXCEL_PATH

def find_best_excel_file():
    """Finds the most recent Excel file between data folder, Downloads, iCloud, and Desktop."""
    candidates = [
        get_live_excel_path(),
        DEFAULT_EXCEL_PATH,
        DOWNLOADS_PATH,
        FALLBACK_DOWNLOADS_PATH,
        ICLOUD_TAVOLARA_PATH
    ]
    existing = [p for p in set(candidates) if os.path.exists(p)]
    if not existing:
        return None
    # Return the one with the latest modification time
    return max(existing, key=lambda p: os.path.getmtime(p))

def normalize_color(color_raw):
    if not color_raw:
        return "navy", "Blu navy"
    c = str(color_raw).strip().lower()
    if "bianc" in c or "white" in c:
        return "white", "Bianca"
    return "navy", "Blu navy"

def normalize_size(size_raw):
    if not size_raw:
        return "M"
    s = str(size_raw).strip().upper()
    if "XXXL" in s or "3XL" in s:
        return "3XL"
    if "XXL" in s or "2XL" in s:
        return "XXL"
    if "XL" in s:
        return "XL"
    if "L" in s:
        return "L"
    if "M" in s:
        return "M"
    if "S" in s:
        return "S"
    return "M"

# Colonne riconosciute dal NOME dell'intestazione (funziona con il vecchio e il nuovo file,
# e continua a funzionare se aggiungete, togliete o spostate colonne).
_HEADER_KEYS = [
    ("num", ("n. ordine", "n ordine", "n°", "numero")),
    ("date", ("data",)),
    ("cliente", ("cliente",)),
    ("telefono", ("telefono", "cellulare")),
    ("colore", ("colore",)),
    ("taglia", ("taglia",)),
    ("qty", ("quantit",)),
    ("prezzo_unit", ("prezzo unitario", "prezzo")),
    ("sped_addeb", ("spedizione addebitata",)),
    ("incasso_prev", ("incasso previsto", "incasso")),
    ("costo_unit", ("costo unitario",)),
    ("costo_magl", ("costo magliette",)),
    ("costo_sped", ("costo spedizione",)),
    ("altre_spese", ("altre spese",)),
    ("utile", ("utile",)),
    ("pagato", ("pagamento ricevuto", "pagato", "pagamento")),
    ("indirizzo", ("indirizzo",)),
    ("cap", ("cap",)),
    ("citta", ("città", "citta")),
    ("provincia", ("provincia",)),
    ("tipo_sped", ("tipo spedizione", "metodo spedizione")),
    ("note", ("note",)),
]


def _map_headers(row):
    """Ritorna {campo: indice_colonna} se la riga è l'intestazione (contiene 'Cliente')."""
    cells = [str(c).strip().lower() if c is not None else "" for c in row]
    if "cliente" not in cells:
        return None
    mapping = {}
    for field, keys in _HEADER_KEYS:
        for idx, cell in enumerate(cells):
            if not cell or idx in mapping.values():
                continue
            # "cap" e "data" devono essere esatti, gli altri possono iniziare con la chiave
            if any(cell == k or (len(k) > 4 and cell.startswith(k)) for k in keys):
                mapping[field] = idx
                break
    return mapping


def parse_excel_orders(excel_path):
    """Legge il foglio ordini Tavolara. Ritorna (lista_ordini, messaggio_errore)."""
    try:
        wb = openpyxl.load_workbook(excel_path, read_only=True, data_only=True)
        sheet = None
        for sname in wb.sheetnames:
            if "ordin" in sname.lower():
                sheet = wb[sname]
                break
        if sheet is None:
            sheet = wb[wb.sheetnames[0]]
    except Exception as e:
        return None, f"Impossibile leggere il file Excel: {str(e)}"

    rows = sheet.iter_rows(values_only=True)
    cols = None
    for i, row in enumerate(rows):
        cols = _map_headers(row)
        if cols or i > 30:
            break
    if not cols or "cliente" not in cols:
        wb.close()
        return None, "Nel file non trovo la riga di intestazione con la colonna 'Cliente'."

    def cell(r, field):
        idx = cols.get(field)
        return r[idx] if idx is not None and idx < len(r) else None

    parsed_orders = []
    consecutive_empty = 0
    for r in rows:
        cliente = cell(r, "cliente")
        if cliente is None or str(cliente).strip() == "":
            consecutive_empty += 1
            if consecutive_empty >= 15:
                break
            continue
        cliente_raw = str(cliente).strip()
        if cliente_raw.lower() in ["cliente", "cliente:", "totale", "totali"]:
            continue
        consecutive_empty = 0

        num = safe_int(cell(r, "num"), len(parsed_orders) + 1)
        date_str = normalize_date_str(cell(r, "date"), default_date=None)
        color_code, color_label = normalize_color(cell(r, "colore"))
        size_code = normalize_size(cell(r, "taglia"))
        qty = safe_int(cell(r, "qty"), 1)
        if qty <= 0:
            qty = 1

        incasso_prev = safe_float(cell(r, "incasso_prev"), 25.0 * qty)
        prezzo_unit = safe_float(cell(r, "prezzo_unit"), round(incasso_prev / qty, 2))
        sped_addeb = safe_float(cell(r, "sped_addeb"), 0.0)
        costo_unit = safe_float(cell(r, "costo_unit"), 12.0)
        costo_magl = safe_float(cell(r, "costo_magl"), costo_unit * qty)
        costo_sped = safe_float(cell(r, "costo_sped"), 0.0)
        altre_spese = safe_float(cell(r, "altre_spese"), 0.0)
        utile = safe_float(cell(r, "utile"), incasso_prev - costo_magl - costo_sped - altre_spese)

        pagato_raw = cell(r, "pagato")
        is_pagato = str(pagato_raw).strip().lower() in ["si", "sì", "yes", "true", "1", "ok", "pagato", "x", "✓", "✔"] if pagato_raw is not None else False

        def txt(field):
            v = cell(r, field)
            if v is None:
                return ""
            if isinstance(v, float) and v.is_integer():
                v = int(v)
            return str(v).strip()

        parsed_orders.append({
            "num": num,
            "date": date_str,
            "cliente": " ".join(w.capitalize() for w in cliente_raw.split()),
            "telefono": txt("telefono"),
            "color_code": color_code,
            "color_label": color_label,
            "size_code": size_code,
            "qty": qty,
            "prezzo_unit": prezzo_unit,
            "sped_addeb": sped_addeb,
            "incasso_prev": incasso_prev,
            "costo_unit": costo_unit,
            "costo_magl": costo_magl,
            "costo_sped": costo_sped,
            "altre_spese": altre_spese,
            "utile": utile,
            "is_pagato": is_pagato,
            "indirizzo": txt("indirizzo"),
            "cap": txt("cap"),
            "citta": txt("citta"),
            "provincia": txt("provincia"),
            "tipo_spedizione": txt("tipo_sped"),
            "note": txt("note"),
        })

    wb.close()
    return parsed_orders, None


def sync_excel_to_db(excel_path=None, force=False):
    """
    Parses the Excel file and synchronizes orders, incomes, and expenses into SQLite.
    Returns status summary with exact figures.
    """
    if not excel_path:
        excel_path = find_best_excel_file()

    if not excel_path or not os.path.exists(excel_path):
        return {
            "success": False,
            "message": "Nessun file Excel trovato da sincronizzare."
        }

    mtime = os.path.getmtime(excel_path)
    file_size = os.path.getsize(excel_path)
    filename = os.path.basename(excel_path)

    conn = get_db()
    
    # Check if already synced with same mtime unless force=True
    last_mtime_row = conn.execute("SELECT value FROM config WHERE key = 'excel_last_mtime'").fetchone()
    if not force and last_mtime_row and last_mtime_row["value"] == str(mtime):
        conn.close()
        return {
            "success": True,
            "already_synced": True,
            "message": f"Il file Excel '{filename}' è già sincronizzato e aggiornato.",
            "file": filename,
            "excel_path": excel_path
        }

    parsed_orders, parse_err = parse_excel_orders(excel_path)
    if parse_err:
        conn.close()
        return {"success": False, "message": parse_err}

    if not parsed_orders:
        conn.close()
        return {
            "success": False,
            "message": "Nessuna riga d'ordine valida trovata nel foglio 'Ordini'."
        }

    now_iso = datetime.now(timezone.utc).isoformat()

    # Synchronize into Database atomically while preserving verified payment statuses
    with conn:
        preserved_sqlite = {}
        for r in conn.execute("SELECT order_reference, status FROM incomes WHERE order_reference IS NOT NULL").fetchall():
            preserved_sqlite[r["order_reference"]] = r["status"]

        # 1. Clear previous Excel-synced rows to prevent duplication
        conn.execute("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE order_token LIKE 'EXCEL-%')")
        conn.execute("DELETE FROM orders WHERE order_token LIKE 'EXCEL-%'")
        conn.execute("DELETE FROM incomes WHERE order_reference LIKE 'EXCEL-%'")
        conn.execute("DELETE FROM expenses WHERE notes LIKE '%[Excel-Sync]%'")

        total_turnover = 0.0
        total_costs = 0.0
        total_shirts = 0

        for o in parsed_orders:
            num = o["num"]
            order_num_str = f"EXCEL-{num:03d}"
            order_token_str = f"EXCEL-{num:03d}"

            # Split name
            parts = o["cliente"].split(maxsplit=1)
            first_name = parts[0]
            last_name = parts[1] if len(parts) > 1 else ""

            prev_st = preserved_sqlite.get(order_num_str)
            is_paid = o["is_pagato"] or (prev_st == "Incassata")
            status = "Pagamento verificato" if is_paid else ("Ordine confermato" if prev_st == "Confermata" else "In attesa di pagamento")
            income_status = prev_st if prev_st in ["Incassata", "Confermata"] else ("Incassata" if is_paid else "In attesa")

            # Insert into orders
            cur = conn.execute("""
                INSERT INTO orders (
                    order_number, order_token, customer_first_name, customer_last_name,
                    customer_email, customer_phone, delivery_method, delivery_address,
                    delivery_zip, delivery_city, delivery_province, shirt_price,
                    shipping_cost, total_amount, payment_method, wire_causale,
                    status, privacy_accepted, privacy_timestamp, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
            """, (
                order_num_str, order_token_str, first_name, last_name,
                f"{first_name.lower()}.{last_name.lower().replace(' ', '')}@tavolarawear.it",
                o["telefono"], "domicilio" if o["indirizzo"] else "a mano",
                o["indirizzo"], o["cap"], o["citta"], o["provincia"],
                o["prezzo_unit"], o["sped_addeb"], o["incasso_prev"],
                "Bonifico bancario", f"TAVOLARA WEAR - {o['cliente'].upper()} - {order_num_str}",
                status, now_iso, o["date"] + "T10:00:00", now_iso
            ))
            order_db_id = cur.lastrowid

            # Insert into order_items
            conn.execute("""
                INSERT INTO order_items (
                    order_id, product_name, color, color_name, size, quantity, unit_price, total_price
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                order_db_id, "T-shirt Tavolara Wear", o["color_code"], o["color_label"],
                o["size_code"], o["qty"], o["prezzo_unit"], o["incasso_prev"]
            ))

            # Insert into incomes (Attivo)
            inc_desc = f"Ordine #{num} — {o['cliente']} ({o['color_label']} {o['size_code']})"
            conn.execute("""
                INSERT INTO incomes (
                    description, amount, date, payment_method, order_reference,
                    order_id, status, notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                inc_desc, o["incasso_prev"], o["date"], "Bonifico bancario",
                order_num_str, order_db_id, income_status,
                f"[Excel-Sync] Utile riga: {o['utile']:.2f} €. {o['note']}".strip(),
                now_iso, now_iso
            ))

            total_turnover += o["incasso_prev"]
            total_shirts += o["qty"]

        # Aggregate Expenses from Excel:
        # A. Total Shirt Production Cost:
        tot_shirt_cost = sum(o["costo_magl"] for o in parsed_orders)
        if tot_shirt_cost > 0:
            conn.execute("""
                INSERT INTO expenses (
                    category, description, amount, date, quantity, unit_cost,
                    supplier, notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                "magliette", f"Produzione stock {total_shirts} T-shirt Tavolara Wear",
                tot_shirt_cost, parsed_orders[0]["date"], total_shirts, 12.00,
                "Manifattura Tessile Tavolara",
                f"[Excel-Sync] Costo base magliette da foglio Excel (12 € × {total_shirts} capi)",
                now_iso, now_iso
            ))
            total_costs += tot_shirt_cost

        # B. Shipping costs (if any):
        tot_ship_cost = sum(o["costo_sped"] for o in parsed_orders)
        if tot_ship_cost > 0:
            conn.execute("""
                INSERT INTO expenses (
                    category, description, amount, date, carrier, shipment_count,
                    shipment_type, notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                "trasporto", "Spese di spedizione ordini novembre-dicembre",
                tot_ship_cost, parsed_orders[0]["date"], "Corriere espresso",
                len(parsed_orders), "cumulativa",
                "[Excel-Sync] Costi spedizione aggregati dal foglio Excel",
                now_iso, now_iso
            ))
            total_costs += tot_ship_cost

        # C. Other expenses (if any):
        tot_other_exp = sum(o["altre_spese"] for o in parsed_orders)
        if tot_other_exp > 0:
            conn.execute("""
                INSERT INTO expenses (
                    category, description, amount, date, proof_type, notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                "prove", "Altre spese operative e di sviluppo",
                tot_other_exp, parsed_orders[0]["date"], "Spese varie",
                "[Excel-Sync] Altre spese dal foglio Excel",
                now_iso, now_iso
            ))
            total_costs += tot_other_exp

        # Save metadata in config table
        tot_profit = round(total_turnover - total_costs, 2)
        half_profit = round(tot_profit / 2.0, 2)

        config_updates = {
            "excel_linked": "1",
            "excel_file_path": excel_path,
            "excel_file_name": filename,
            "excel_last_mtime": str(mtime),
            "excel_last_synced": now_iso,
            "excel_rows_count": str(len(parsed_orders)),
            "excel_total_shirts": str(total_shirts),
            "excel_total_revenue": f"{total_turnover:.2f}",
            "excel_total_costs": f"{total_costs:.2f}",
            "excel_total_profit": f"{tot_profit:.2f}",
            "excel_partner_pala": f"{half_profit:.2f}",
            "excel_partner_bizz": f"{half_profit:.2f}"
        }
        for k, v in config_updates.items():
            conn.execute("""
                INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """, (k, v, now_iso))

    conn.close()

    # Synchronize to Supabase Cloud Database
    supabase_synced = False
    supabase_info = None
    try:
        if get_user_token():
            sb_res = push_parsed_orders_to_supabase(parsed_orders, get_user_token(), {"excel_file_name": filename})
        else:
            sb_res = {"success": False, "message": "Sincronizzazione verso Supabase disponibile solo avviandola dal gestionale."}
        supabase_synced = sb_res.get("success", False)
        supabase_info = sb_res
    except Exception as sb_err:
        print("[Excel Sync] Supabase sync aviso:", sb_err)

    return {
        "success": True,
        "already_synced": False,
        "supabase_synced": supabase_synced,
        "message": f"Sincronizzazione completata con successo da '{filename}'!" + (" (Supabase Cloud aggiornato)" if supabase_synced else ""),
        "file": filename,
        "orders_synced": len(parsed_orders),
        "total_shirts": total_shirts,
        "total_revenue": total_turnover,
        "total_costs": total_costs,
        "total_profit": tot_profit,
        "pala_profit": half_profit,
        "bizz_profit": half_profit,
        "last_synced": now_iso
    }

def update_excel_order_status(order_id_or_num, new_status, is_paid=None, tracking=None, shipping_status=None, notes=None, excel_path=None):
    """
    Reverse Sync (Dashboard -> Excel):
    Updates a specific order in the live Excel file when modified in the dashboard.
    Sets 'Pagamento ricevuto' (Col P / 16) to 'Sì' or '', updates tracking, notes, etc.
    """
    if not excel_path:
        excel_path = find_best_excel_file()
    if not excel_path or not os.path.exists(excel_path):
        return {"success": False, "message": "Nessun file Excel trovato da aggiornare."}

    conn = get_db()
    order = None
    if isinstance(order_id_or_num, int) or str(order_id_or_num).isdigit():
        order = conn.execute("SELECT * FROM orders WHERE id = ?", (int(order_id_or_num),)).fetchone()
    if not order:
        order = conn.execute("SELECT * FROM orders WHERE order_number = ? OR order_token = ?", (str(order_id_or_num), str(order_id_or_num))).fetchone()
    conn.close()

    if not order:
        return {"success": False, "message": f"Ordine '{order_id_or_num}' non trovato nel database."}

    # Determine is_paid
    if is_paid is None:
        paid_statuses = ["Pagamento verificato", "Ordine pagato", "Spedito / Consegnato", "In preparazione"]
        is_paid = new_status in paid_statuses

    try:
        wb = openpyxl.load_workbook(excel_path, data_only=False)
        sheet = None
        for sname in wb.sheetnames:
            if "ordin" in sname.lower():
                sheet = wb[sname]
                break
        if sheet is None:
            sheet = wb[wb.sheetnames[0]]

        order_num_str = str(order["order_number"])
        clean_num = None
        m = re.search(r'\d+', order_num_str)
        if m:
            clean_num = int(m.group(0))

        target_row = None
        for r in range(10, 508):
            row_num_val = sheet.cell(r, 1).value
            client_val = sheet.cell(r, 3).value
            if clean_num is not None:
                if (r - 9) == clean_num:
                    target_row = r
                    break
                elif str(row_num_val).strip() == str(clean_num):
                    target_row = r
                    break
            
            if client_val and order["customer_last_name"]:
                c_clean = str(client_val).strip().lower()
                first = (order["customer_first_name"] or "").strip().lower()
                last = (order["customer_last_name"] or "").strip().lower()
                if last in c_clean and (first in c_clean or not first):
                    target_row = r
                    break

        if not target_row:
            wb.close()
            return {"success": False, "message": f"Riga per ordine {order_num_str} non trovata in Excel."}

        # Update Col 16 (Pagamento ricevuto)
        sheet.cell(target_row, 16).value = "Sì" if is_paid else ""

        # Update Col 23 (Stato spedizione)
        if shipping_status:
            sheet.cell(target_row, 23).value = shipping_status
        elif new_status:
            sheet.cell(target_row, 23).value = new_status

        # Update Col 24 (Tracking)
        if tracking:
            sheet.cell(target_row, 24).value = tracking

        # Update Col 25 (Note)
        if notes:
            curr_notes = sheet.cell(target_row, 25).value or ""
            sheet.cell(target_row, 25).value = f"{curr_notes} | {notes}".strip(" |")

        wb.save(excel_path)
        wb.close()

        # Update mtime in config to PREVENT auto-watcher loop
        new_mtime = str(os.path.getmtime(excel_path))
        now_iso = datetime.now(timezone.utc).isoformat()
        conn = get_db()
        conn.execute("UPDATE config SET value = ?, updated_at = ? WHERE key = 'excel_last_mtime'", (new_mtime, now_iso))
        conn.commit()
        conn.close()

        print(f"[Excel Sync] Ordine {order_num_str} aggiornato in Excel (riga {target_row}, Pagato: {'Sì' if is_paid else 'No'})")
        return {"success": True, "target_row": target_row, "is_paid": is_paid, "message": f"File Excel aggiornato con successo alla riga {target_row}."}
    except PermissionError:
        return {"success": False, "message": "Il file Excel è bloccato da un'altra applicazione. Chiudi il file per consentire il salvataggio."}
    except Exception as e:
        print("[Excel Sync] Errore aggiornamento ordine in Excel:", e)
        return {"success": False, "message": str(e)}

def append_order_to_excel(order_data, excel_path=None):
    """
    Reverse Sync (Dashboard / Web Form -> Excel):
    Appends a new order (e.g. from web form modulo.html) to the next available row in Excel.
    Preserves all existing formulas and formatting.
    """
    if not excel_path:
        excel_path = find_best_excel_file()
    if not excel_path or not os.path.exists(excel_path):
        return {"success": False, "message": "Nessun file Excel trovato."}

    try:
        wb = openpyxl.load_workbook(excel_path, data_only=False)
        sheet = None
        for sname in wb.sheetnames:
            if "ordin" in sname.lower():
                sheet = wb[sname]
                break
        if sheet is None:
            sheet = wb[wb.sheetnames[0]]

        # Find first empty row (where Col 3 / Cliente is empty)
        next_row = 10
        for r in range(10, 508):
            c_val = sheet.cell(r, 3).value
            if not c_val or str(c_val).strip() == "" or str(c_val).strip().lower() in ["cliente", "totale"]:
                next_row = r
                break

        prev_row = next_row - 1
        if not sheet.cell(next_row, 1).value:
            sheet.cell(next_row, 1).value = f"=A{prev_row}+1"

        # Col 2: Data
        sheet.cell(next_row, 2).value = order_data.get("date", datetime.now().strftime("%Y-%m-%d"))

        # Col 3: Cliente
        sheet.cell(next_row, 3).value = order_data.get("cliente", "")

        # Col 4: Telefono
        sheet.cell(next_row, 4).value = order_data.get("phone", "")

        # Col 5: Colore
        color_val = order_data.get("color", "Blu navy")
        sheet.cell(next_row, 5).value = "Bianco" if "bianc" in str(color_val).lower() or "white" in str(color_val).lower() else "Blu navy"

        # Col 6: Taglia
        sheet.cell(next_row, 6).value = order_data.get("size", "M").upper()

        # Col 7: Quantità
        qty = safe_int(order_data.get("qty", 1), 1)
        sheet.cell(next_row, 7).value = qty

        # Col 8: Prezzo unitario €
        price_unit = safe_float(order_data.get("price", 25.0), 25.0)
        sheet.cell(next_row, 8).value = price_unit

        # Col 9: Spedizione addebitata €
        ship_charged = safe_float(order_data.get("shipping_charged", 0.0), 0.0)
        sheet.cell(next_row, 9).value = ship_charged

        # Col 10: Incasso previsto € (Formula con fallback)
        sheet.cell(next_row, 10).value = f'=IF(OR(G{next_row}="",H{next_row}=""),"",G{next_row}*H{next_row}+I{next_row})'

        # Col 11: Costo unitario €
        cost_unit = safe_float(order_data.get("cost_unit", 12.0), 12.0)
        sheet.cell(next_row, 11).value = cost_unit

        # Col 12: Costo magliette €
        sheet.cell(next_row, 12).value = f'=IF(OR(G{next_row}="",K{next_row}=""),"",G{next_row}*K{next_row})'

        # Col 13: Costo spedizione €
        cost_ship = safe_float(order_data.get("cost_shipping", ship_charged), ship_charged)
        sheet.cell(next_row, 13).value = cost_ship

        # Col 14: Altre spese €
        sheet.cell(next_row, 14).value = safe_float(order_data.get("other_expenses", 0.0), 0.0)

        # Col 15: Utile €
        sheet.cell(next_row, 15).value = f'=J{next_row}-L{next_row}-M{next_row}-N{next_row}'

        # Col 16: Pagamento ricevuto
        is_paid = order_data.get("is_paid", False)
        sheet.cell(next_row, 16).value = "Sì" if is_paid else ""

        # Col 17: Indirizzo e n. civico
        sheet.cell(next_row, 17).value = order_data.get("address", "")

        # Col 18: CAP
        sheet.cell(next_row, 18).value = str(order_data.get("zip", ""))

        # Col 19: Città
        sheet.cell(next_row, 19).value = order_data.get("city", "")

        # Col 20: Provincia
        sheet.cell(next_row, 20).value = order_data.get("province", "")

        # Col 21: Paese
        sheet.cell(next_row, 21).value = "Italia"

        # Col 22: Tipo spedizione
        del_type = order_data.get("delivery_type", "domicilio")
        sheet.cell(next_row, 22).value = "A mano" if "hand" in str(del_type).lower() or "mano" in str(del_type).lower() else "Domicilio"

        # Col 23: Stato spedizione
        sheet.cell(next_row, 23).value = order_data.get("status", "Nuovo ordine")

        # Col 24: Tracking
        sheet.cell(next_row, 24).value = order_data.get("tracking", "")

        # Col 25: Note
        sheet.cell(next_row, 25).value = order_data.get("notes", "")

        wb.save(excel_path)
        wb.close()

        # Update mtime in config to PREVENT loop
        new_mtime = str(os.path.getmtime(excel_path))
        now_iso = datetime.now(timezone.utc).isoformat()
        conn = get_db()
        conn.execute("UPDATE config SET value = ?, updated_at = ? WHERE key = 'excel_last_mtime'", (new_mtime, now_iso))
        conn.commit()
        conn.close()

        print(f"[Excel Sync] Nuovo ordine aggiunto a Excel alla riga {next_row}: {order_data.get('cliente')}")
        return {"success": True, "row": next_row, "message": f"Nuovo ordine registrato nella riga {next_row} del foglio Excel."}
    except PermissionError:
        return {"success": False, "message": "Il file Excel è bloccato da un'altra applicazione. Chiudi il file per consentire il salvataggio."}
    except Exception as e:
        print("[Excel Sync] Errore aggiunta ordine a Excel:", e)
        return {"success": False, "message": str(e)}

def sync_db_to_excel(excel_path=None):
    """
    Full Reverse Sync: SQLite/Supabase Database -> Excel.
    Aligns payment status ('Sì'/empty), shipping status, tracking, and appends
    any orders present in DB that are not yet recorded in Excel.
    """
    if not excel_path:
        excel_path = find_best_excel_file()
    if not excel_path or not os.path.exists(excel_path):
        return {"success": False, "message": "Nessun file Excel trovato."}

    conn = get_db()
    db_orders = conn.execute("""
        SELECT o.*, i.product_name, i.color, i.color_name, i.size, i.quantity
        FROM orders o
        LEFT JOIN order_items i ON o.id = i.order_id
        ORDER BY o.id ASC
    """).fetchall()
    conn.close()

    try:
        wb = openpyxl.load_workbook(excel_path, data_only=False)
        sheet = None
        for sname in wb.sheetnames:
            if "ordin" in sname.lower():
                sheet = wb[sname]
                break
        if sheet is None:
            sheet = wb[wb.sheetnames[0]]

        updated_count = 0
        appended_count = 0

        # Build index of existing rows in Excel
        existing_rows = {}
        next_empty_row = 10
        for r in range(10, 508):
            c_val = sheet.cell(r, 3).value
            if c_val and str(c_val).strip() and str(c_val).strip().lower() not in ["cliente", "totale"]:
                existing_rows[r - 9] = r
                next_empty_row = r + 1
            else:
                next_empty_row = r
                break

        paid_statuses = ["Pagamento verificato", "Ordine pagato", "Spedito / Consegnato", "In preparazione"]

        for o in db_orders:
            num = None
            if o["order_number"] and "EXCEL-" in o["order_number"]:
                m = re.search(r'\d+', o["order_number"])
                if m:
                    num = int(m.group(0))

            is_paid = o["status"] in paid_statuses
            
            if num and num in existing_rows:
                r = existing_rows[num]
                sheet.cell(r, 16).value = "Sì" if is_paid else ""
                updated_count += 1
            elif not num:
                already_exists = False
                for ex_r in range(10, next_empty_row):
                    note_val = str(sheet.cell(ex_r, 25).value or "")
                    if o["order_number"] in note_val:
                        already_exists = True
                        sheet.cell(ex_r, 16).value = "Sì" if is_paid else ""
                        break
                
                if not already_exists and next_empty_row < 508:
                    r = next_empty_row
                    prev_r = r - 1
                    sheet.cell(r, 1).value = f"=A{prev_r}+1"
                    sheet.cell(r, 2).value = (o["created_at"] or "")[:10]
                    sheet.cell(r, 3).value = f"{o['customer_first_name']} {o['customer_last_name']}".strip()
                    sheet.cell(r, 4).value = o["customer_phone"] or ""
                    sheet.cell(r, 5).value = "Bianco" if "whit" in (o["color"] or "").lower() or "bianc" in (o["color_name"] or "").lower() else "Blu navy"
                    sheet.cell(r, 6).value = (o["size"] or "M").upper()
                    sheet.cell(r, 7).value = safe_int(o["quantity"] or 1, 1)
                    sheet.cell(r, 8).value = safe_float(o["shirt_price"] or 25.0, 25.0)
                    sheet.cell(r, 9).value = safe_float(o["shipping_cost"] or 0.0, 0.0)
                    sheet.cell(r, 10).value = f'=IF(OR(G{r}="",H{r}=""),"",G{r}*H{r}+I{r})'
                    sheet.cell(r, 11).value = 12.0
                    sheet.cell(r, 12).value = f'=IF(OR(G{r}="",K{r}=""),"",G{r}*K{r})'
                    sheet.cell(r, 13).value = safe_float(o["shipping_cost"] or 0.0, 0.0)
                    sheet.cell(r, 14).value = 0.0
                    sheet.cell(r, 15).value = f'=J{r}-L{r}-M{r}-N{r}'
                    sheet.cell(r, 16).value = "Sì" if is_paid else ""
                    sheet.cell(r, 17).value = o["delivery_address"] or ""
                    sheet.cell(r, 18).value = o["delivery_zip"] or ""
                    sheet.cell(r, 19).value = o["delivery_city"] or ""
                    sheet.cell(r, 20).value = o["delivery_province"] or ""
                    sheet.cell(r, 21).value = "Italia"
                    sheet.cell(r, 22).value = "A mano" if o["delivery_method"] == "hand" else "Domicilio"
                    sheet.cell(r, 23).value = o["status"]
                    sheet.cell(r, 24).value = ""
                    sheet.cell(r, 25).value = f"Web order {o['order_number']}"
                    next_empty_row += 1
                    appended_count += 1

        wb.save(excel_path)
        wb.close()

        # Update mtime in config to PREVENT loop
        new_mtime = str(os.path.getmtime(excel_path))
        now_iso = datetime.now(timezone.utc).isoformat()
        conn = get_db()
        conn.execute("UPDATE config SET value = ?, updated_at = ? WHERE key = 'excel_last_mtime'", (new_mtime, now_iso))
        conn.commit()
        conn.close()

        msg = f"Sincronizzazione completata: {updated_count} stati verificati in Excel"
        if appended_count > 0:
            msg += f", {appended_count} nuovi ordini web aggiunti"
        msg += "!"

        return {
            "success": True,
            "message": msg,
            "orders_updated": updated_count,
            "orders_appended": appended_count,
            "file": os.path.basename(excel_path)
        }
    except PermissionError:
        return {"success": False, "message": "Il file Excel è bloccato da un'altra applicazione. Chiudi il file per consentire il salvataggio."}
    except Exception as e:
        print("[Excel Sync] Errore sync_db_to_excel:", e)
        return {"success": False, "message": str(e)}

def sync_bidirectional(excel_path=None):
    """
    Two-Way Synchronization Reconciliation:
    1. Reads external updates from Excel -> updates DB & Supabase.
    2. Writes back any new DB orders/status updates -> updates Excel.
    """
    res_in = sync_excel_to_db(excel_path=excel_path, force=False)
    res_out = sync_db_to_excel(excel_path=excel_path)
    return {
        "success": True,
        "message": "Sincronizzazione bidirezionale completata con successo!",
        "from_excel": res_in,
        "to_excel": res_out
    }

def get_excel_sync_status():
    """Returns current live sync status and metadata."""
    conn = get_db()
    rows = conn.execute("SELECT key, value FROM config WHERE key LIKE 'excel_%'").fetchall()
    conn.close()
    cfg = {r["key"]: r["value"] for r in rows}

    active_file = find_best_excel_file()
    has_file = active_file is not None and os.path.exists(active_file)
    is_up_to_date = False

    if has_file and "excel_last_mtime" in cfg:
        curr_mtime = str(os.path.getmtime(active_file))
        is_up_to_date = (cfg["excel_last_mtime"] == curr_mtime)

    google_url = cfg.get("excel_google_drive_url", "")
    if not google_url:
        try:
            sb_cfg = read_supabase_env()
            if sb_cfg["is_configured"]:
                ctx = supabase_rest.make_ssl_context()
                sb_req = urllib.request.Request(
                    f"{sb_cfg['supabase_url']}/rest/v1/config?key=eq.excel_google_drive_url&select=value",
                    headers={"apikey": sb_cfg["supabase_anon_key"], "Authorization": f"Bearer {get_user_token() or sb_cfg['supabase_anon_key']}"}
                )
                with urllib.request.urlopen(sb_req, context=ctx, timeout=3) as r:
                    sb_data = json.loads(r.read().decode())
                    if sb_data and len(sb_data) > 0:
                        google_url = sb_data[0].get("value", "")
        except Exception:
            pass

    return {
        "is_connected": bool(cfg.get("excel_linked") == "1"),
        "is_up_to_date": is_up_to_date,
        "file_name": cfg.get("excel_file_name", os.path.basename(active_file) if active_file else "Nessun file collegato"),
        "file_path": active_file or cfg.get("excel_file_path", ""),
        "last_synced": cfg.get("excel_last_synced", "Mai"),
        "orders_count": int(cfg.get("excel_rows_count", 0)),
        "total_shirts": int(cfg.get("excel_total_shirts", 0)),
        "total_revenue": float(cfg.get("excel_total_revenue", 0.0)),
        "total_costs": float(cfg.get("excel_total_costs", 0.0)),
        "total_profit": float(cfg.get("excel_total_profit", 0.0)),
        "google_drive_url": google_url,
        "pala_profit": float(cfg.get("excel_partner_pala", 0.0)),
        "bizz_profit": float(cfg.get("excel_partner_bizz", 0.0))
    }

def sync_google_drive_to_db(url):
    """
    Downloads spreadsheet from Google Drive / Google Sheets URL and syncs into DB.
    """
    import re
    match = re.search(r'(?:/d/|id=)([a-zA-Z0-9_-]+)', url)
    if not match:
        return {"success": False, "message": "Link Google Drive non valido. Incolla l'URL completo del foglio o file condiviso."}

    file_id = match.group(1)
    target_path = get_live_excel_path()

    urls_to_try = [
        f"https://docs.google.com/spreadsheets/d/{file_id}/export?format=xlsx",
        f"https://drive.google.com/uc?export=download&id={file_id}"
    ]

    ctx = supabase_rest.make_ssl_context()
        
    last_err = None
    downloaded = False
    headers = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"}

    for u in urls_to_try:
        try:
            req = urllib.request.Request(u, headers=headers)
            with urllib.request.urlopen(req, context=ctx, timeout=20) as resp:
                content = resp.read()
                # Check for XLSX signature (ZIP archive starts with PK\x03\x04)
                if content.startswith(b"PK\x03\x04"):
                    with open(target_path, "wb") as f:
                        f.write(content)
                    downloaded = True
                    break
                elif b"<html" in content.lower():
                    last_err = "Assicurati che su Google Drive la condivisione sia impostata su 'Chiunque abbia il link' (visualizzatore)."
        except Exception as e:
            last_err = str(e)
            continue

    if not downloaded:
        msg = "Impossibile scaricare il file da Google Drive."
        if last_err:
            msg += f" {last_err}"
        return {"success": False, "message": msg}

    # Save to config
    conn = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    conn.execute("""
        INSERT INTO config (key, value, updated_at) VALUES ('excel_google_drive_url', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    """, (url, now_iso))
    conn.commit()
    conn.close()

    # Also persist to Supabase Cloud
    try:
        cfg = read_supabase_env()
        if cfg["is_configured"] and get_user_token():
            ctx = supabase_rest.make_ssl_context()
            sb_url = f"{cfg['supabase_url']}/rest/v1/config?on_conflict=key"
            sb_headers = {
                "apikey": cfg["supabase_anon_key"],
                "Authorization": f"Bearer {get_user_token()}",
                "Content-Type": "application/json",
                "Prefer": "resolution=merge-duplicates"
            }
            sb_payload = json.dumps([{"key": "excel_google_drive_url", "value": url, "updated_at": now_iso}]).encode("utf-8")
            sb_req = urllib.request.Request(sb_url, data=sb_payload, headers=sb_headers, method="POST")
            urllib.request.urlopen(sb_req, context=ctx)
    except Exception as e:
        print("[Excel Sync] Errore salvataggio google_drive_url su Supabase:", e)

    res = sync_excel_to_db(excel_path=target_path, force=True)
    res["google_drive_synced"] = True
    return res

def check_auto_sync():
    """
    Checks if the local Excel file has been modified on disk and triggers auto-sync.
    Can be called transparently on API requests or periodically.
    """
    active_file = find_best_excel_file()
    if not active_file or not os.path.exists(active_file):
        return False

    conn = get_db()
    row = conn.execute("SELECT value FROM config WHERE key = 'excel_last_mtime'").fetchone()
    conn.close()

    curr_mtime = str(os.path.getmtime(active_file))
    if not row or row["value"] != curr_mtime:
        # File modified on disk! Sync automatically
        res = sync_excel_to_db(excel_path=active_file, force=True)
        return res.get("success", False)
    return False

if __name__ == "__main__":
    res = sync_excel_to_db(force=True)
    print("Excel Sync Result:", res)


# =============================================================================
# Google Drive -> Supabase (fonte unica): usato dal gestionale online e locale
# =============================================================================
def _drive_file_id(url):
    m = re.search(r'(?:/d/|id=)([a-zA-Z0-9_-]{10,})', url or "")
    return m.group(1) if m else None


def download_google_drive_excel(url):
    """Scarica il file .xlsx condiviso con link. Ritorna (bytes, errore)."""
    file_id = _drive_file_id(url)
    if not file_id:
        return None, "Link Google Drive non valido. Incolla il link di condivisione del file."
    ctx = supabase_rest.make_ssl_context()
    headers = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"}
    last_err = None
    for u in (f"https://drive.google.com/uc?export=download&id={file_id}",
              f"https://docs.google.com/spreadsheets/d/{file_id}/export?format=xlsx"):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers=headers), context=ctx, timeout=20) as resp:
                content = resp.read()
            if content.startswith(b"PK\x03\x04"):
                return content, None
            if b"<html" in content[:2000].lower():
                last_err = "Il file non è accessibile: su Google Drive imposta la condivisione su 'Chiunque abbia il link'."
        except Exception as e:
            last_err = str(e)
    return None, last_err or "Impossibile scaricare il file da Google Drive."


def build_excel_expenses(parsed_orders):
    total_shirts = sum(o["qty"] for o in parsed_orders)
    first_date = min((o["date"] for o in parsed_orders if o.get("date")), default=None)
    return [
        {"category_code": "magliette", "description": f"Produzione {total_shirts} T-shirt (da Excel)",
         "amount": round(sum(o["costo_magl"] for o in parsed_orders), 2), "date": first_date,
         "quantity": total_shirts, "unit_cost": 12.0, "notes": "Costo magliette dal foglio Excel"},
        {"category_code": "trasporto", "description": "Spese di spedizione (da Excel)",
         "amount": round(sum(o["costo_sped"] for o in parsed_orders), 2), "date": first_date,
         "notes": "Costi spedizione aggregati dal foglio Excel"},
        {"category_code": "prove", "description": "Altre spese (da Excel)",
         "amount": round(sum(o["altre_spese"] for o in parsed_orders), 2), "date": first_date,
         "notes": "Altre spese dal foglio Excel"},
    ]


def sync_google_drive_to_supabase(url, user_token):
    """Scarica l'Excel da Google Drive e lo sincronizza su Supabase in un'unica transazione."""
    import tempfile
    content, err = download_google_drive_excel(url)
    if err:
        return {"success": False, "message": err}
    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
        tmp.write(content)
        tmp_path = tmp.name
    try:
        parsed_orders, parse_err = parse_excel_orders(tmp_path)
    finally:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
    if parse_err:
        return {"success": False, "message": parse_err}
    return push_parsed_orders_to_supabase(parsed_orders, user_token, {
        "excel_google_drive_url": url,
        "excel_file_name": "Google Drive",
    })


def push_parsed_orders_to_supabase(parsed_orders, user_token, extra_meta=None):
    """Invia gli ordini letti dall'Excel alla RPC sync_excel_orders (aggiorna, non cancella e ricrea)."""
    if not parsed_orders:
        return {"success": False, "message": "Nessun ordine trovato nel foglio Excel."}
    parsed_orders = [dict(o) for o in parsed_orders]
    for o in parsed_orders:
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", str(o.get("date") or "")):
            o["date"] = None

    revenue = round(sum(o["incasso_prev"] for o in parsed_orders), 2)
    meta = {
        **(extra_meta or {}),
        "excel_linked": "1",
        "excel_last_synced": datetime.now(timezone.utc).isoformat(),
        "excel_rows_count": str(len(parsed_orders)),
        "excel_total_shirts": str(sum(o["qty"] for o in parsed_orders)),
        "excel_total_revenue": f"{revenue:.2f}",
    }
    try:
        res = supabase_rest.rpc("sync_excel_orders", {
            "p_orders": parsed_orders,
            "p_expenses": build_excel_expenses(parsed_orders),
            "p_meta": meta,
        }, user_token=user_token)
    except supabase_rest.SupabaseError as e:
        return {"success": False, "message": f"Errore sincronizzazione: {e.args[0]}"}
    res["total_revenue"] = revenue
    return res
