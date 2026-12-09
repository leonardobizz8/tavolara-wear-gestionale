"""
Tavolara Wear — gestione ordini nel database locale (SQLite).

Rispecchia le stesse regole delle RPC Supabase (supabase/migrations/
20261208_ordini_pagamento_consegna.sql): serve per lo sviluppo locale senza
Supabase. In produzione l'unica fonte dei dati resta Supabase.
"""

import re
import secrets
from datetime import datetime, timezone

from database import get_db

PAYMENTS = ("da_pagare", "pagato")
FULFILLMENTS = ("in_preparazione", "consegnato")
METHODS = ("locker", "home", "hand")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class OrderError(Exception):
    def __init__(self, message, status=400, field=None):
        super().__init__(message)
        self.status = status
        self.field = field


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def legacy_status(payment, fulfillment, current=""):
    if current == "Annullato":
        return "Annullato"
    if fulfillment == "consegnato":
        return "Spedito / Consegnato"
    return "Ordine pagato" if payment == "pagato" else "Ordine da pagare"


# ---------------------------------------------------------------------------
# Schema e recupero dati storici
# ---------------------------------------------------------------------------
def migrate(conn):
    """Aggiunge le colonne nuove e recupera i dati storici senza presumere nulla."""
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(orders)")}
    adds = {
        "fulfillment_status": "TEXT NOT NULL DEFAULT 'in_preparazione'",
        "review_note": "TEXT", "admin_notes": "TEXT", "source": "TEXT",
        "client_request_id": "TEXT", "shipping_group": "TEXT",
    }
    fresh = "fulfillment_status" not in cols
    for name, ddl in adds.items():
        if name not in cols:
            conn.execute(f"ALTER TABLE orders ADD COLUMN {name} {ddl}")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS orders_client_request_id_uq ON orders(client_request_id) WHERE client_request_id IS NOT NULL")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS order_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
            order_number TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT, claimed_at TEXT, sent_at TEXT,
            created_at TEXT NOT NULL
        )""")
    conn.execute("""UPDATE orders SET source = CASE WHEN order_number LIKE 'EXCEL-%' THEN 'importazione'
                    WHEN order_number LIKE 'MAN-%' THEN 'manuale' ELSE 'sito' END WHERE source IS NULL""")
    if fresh:
        conn.execute("UPDATE orders SET fulfillment_status='consegnato' WHERE status='Spedito / Consegnato'")
        conn.execute("""UPDATE orders SET payment_status='pagato' WHERE payment_status<>'pagato' AND status<>'Annullato'
                        AND (status='Ordine pagato' OR EXISTS (SELECT 1 FROM incomes i WHERE i.order_id=orders.id AND i.status='Incassata'))""")
        conn.execute("""UPDATE orders SET review_note = 'Ordine ' ||
                        CASE WHEN status='Spedito / Consegnato' THEN 'spedito/consegnato' ELSE 'in preparazione' END ||
                        ' ma senza pagamento registrato: verifica se è stato pagato.'
                        WHERE status IN ('In preparazione','Spedito / Consegnato') AND payment_status<>'pagato' AND review_note IS NULL""")


# ---------------------------------------------------------------------------
# Lettura
# ---------------------------------------------------------------------------
def order_json(conn, order_id):
    o = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not o:
        return None
    d = dict(o)
    d.pop("client_ip", None)
    d["items"] = [dict(i) for i in conn.execute("SELECT * FROM order_items WHERE order_id = ? ORDER BY id", (order_id,))]
    return d


# ---------------------------------------------------------------------------
# Incasso collegato: UNA riga per ordine, aggiornata (mai duplicata)
# ---------------------------------------------------------------------------
def sync_income(conn, order_id):
    o = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not o or o["status"] == "Annullato":
        return
    status = "Incassata" if o["payment_status"] == "pagato" else "In attesa"
    method = "Contanti" if o["payment_method"] == "contanti" else "Bonifico bancario"
    desc = f"Ordine #{o['order_number']} — {o['customer_first_name']} {o['customer_last_name']}"
    row = conn.execute("SELECT id FROM incomes WHERE order_id = ? ORDER BY id LIMIT 1", (order_id,)).fetchone()
    total = float(o["total_amount"] or 0)
    if total <= 0:
        if row:
            conn.execute("DELETE FROM incomes WHERE id = ?", (row["id"],))
        return
    now = now_iso()
    if row:
        conn.execute("UPDATE incomes SET amount=?, status=?, payment_method=?, description=?, updated_at=? WHERE id=?",
                     (total, status, method, desc, now, row["id"]))
    else:
        conn.execute("""INSERT INTO incomes (description, amount, date, payment_method, order_reference, order_id, status, notes, created_at, updated_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?)""",
                     (desc, total, str(o["created_at"])[:10], method, o["order_number"], order_id, status,
                      f"Collegato all'ordine. Consegna: {o['delivery_method']}", now, now))


# ---------------------------------------------------------------------------
# Scritture
# ---------------------------------------------------------------------------
def set_state(order_id, payment=None, fulfillment=None):
    if payment is not None and payment not in PAYMENTS:
        raise OrderError("Stato di pagamento non valido")
    if fulfillment is not None and fulfillment not in FULFILLMENTS:
        raise OrderError("Stato di consegna non valido")
    conn = get_db()
    try:
        with conn:
            o = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
            if not o:
                raise OrderError("Ordine non trovato", 404)
            pay = payment or o["payment_status"]
            ful = fulfillment or o["fulfillment_status"]
            conn.execute(
                "UPDATE orders SET payment_status=?, fulfillment_status=?, status=?, review_note=CASE WHEN ? THEN NULL ELSE review_note END, updated_at=? WHERE id=?",
                (pay, ful, legacy_status(pay, ful, o["status"]), 1 if payment is not None else 0, now_iso(), order_id))
            sync_income(conn, order_id)
        return order_json(conn, order_id)
    finally:
        conn.close()


def _num(v, default=0.0):
    try:
        return float(str(v).replace(",", ".")) if v not in (None, "") else default
    except ValueError:
        raise OrderError("Importo non valido")


def save_order(data, items, request_id=None):
    """Crea (senza id) o modifica (con id) un ordine. Totale ricalcolato qui."""
    conn = get_db()
    try:
        with conn:
            oid = data.get("id")
            old = None
            if not oid and request_id:
                ex = conn.execute("SELECT id FROM orders WHERE client_request_id = ?", (request_id,)).fetchone()
                if ex:
                    return order_json(conn, ex["id"])
            if oid:
                old = conn.execute("SELECT * FROM orders WHERE id = ?", (oid,)).fetchone()
                if not old:
                    raise OrderError("Ordine non trovato", 404)
            legacy = bool(old and (old["source"] == "importazione" or str(old["order_number"]).startswith("EXCEL-")))

            first = (data.get("customer_first_name") or "").strip()
            last = (data.get("customer_last_name") or "").strip()
            email = (data.get("customer_email") or "").strip().lower()
            phone = (data.get("customer_phone") or "").strip()
            method = data.get("delivery_method") or ""
            pay = data.get("payment_method") or "bonifico"
            paystat = data.get("payment_status") or "da_pagare"
            fulstat = data.get("fulfillment_status") or "in_preparazione"
            if not first or not last:
                raise OrderError("Nome e cognome sono obbligatori", field="customer_name")
            if not (legacy and not email and not (old["customer_email"] or "")) and not EMAIL_RE.match(email):
                raise OrderError("Email obbligatoria e non valida", field="customer_email")
            if not (legacy and not phone and not (old["customer_phone"] or "")) and len(re.sub(r"\D", "", phone)) < 6:
                raise OrderError("Telefono obbligatorio e non valido", field="customer_phone")
            if method not in METHODS:
                raise OrderError("Scegli la modalità di consegna", field="delivery_method")
            if pay not in ("bonifico", "contanti"):
                raise OrderError("Metodo di pagamento non valido", field="payment_method")
            if paystat not in PAYMENTS or fulstat not in FULFILLMENTS:
                raise OrderError("Stato non valido")
            if not isinstance(items, list) or not items:
                raise OrderError("Aggiungi almeno un articolo", field="items")

            cfg = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM config")}
            shirt = _num(cfg.get("shirt_price"), 0.0)
            norm_items, subtotal = [], 0.0
            for it in items:
                qty = int(it.get("quantity") or 0)
                if qty < 1 or qty > 99:
                    raise OrderError("Quantità non valida", field="items")
                code = "white" if it.get("color_code") == "white" else "navy"
                size = str(it.get("size") or "").upper()
                size = "XXXL" if size == "3XL" else size
                var = conn.execute("SELECT * FROM variants WHERE color=? AND size=?", (code, size)).fetchone()
                if not var:
                    raise OrderError(f"Variante non esistente: {code} {size}", field="items")
                price = _num(it.get("unit_price"), shirt)
                if price < 0:
                    raise OrderError("Prezzo non valido", field="items")
                norm_items.append((code, var["color_name"], size, qty, price))
                subtotal += qty * price

            if method == "hand":
                ship = 0.0
            else:
                ship = _num(data.get("shipping_cost"), _num(cfg.get("shipping_" + method), 0.0))
                if ship < 0:
                    raise OrderError("Costo di spedizione non valido", field="shipping_cost")
            disc = min(max(0.0, _num(data.get("discount_amount"), 0.0)), subtotal)
            total = round(max(0.0, subtotal + ship - disc), 2)
            created = data.get("created_at") or (old["created_at"] if old else now_iso())
            if len(str(created)) == 10:
                created = str(created) + "T12:00:00+00:00"

            def nz(k):
                v = (data.get(k) or "").strip() if isinstance(data.get(k), str) else data.get(k)
                return v or None

            fields = dict(
                customer_first_name=first, customer_last_name=last, customer_email=email, customer_phone=phone,
                delivery_method=method, locker_name=nz("locker_name"), delivery_address=nz("delivery_address"),
                delivery_zip=nz("delivery_zip"), delivery_city=nz("delivery_city"), delivery_province=nz("delivery_province"),
                delivery_notes=nz("delivery_notes"), hand_location=nz("hand_location"), hand_preferences=nz("hand_preferences"),
                shipping_cost=ship, discount_code=(nz("discount_code") or "").upper() or None, discount_amount=disc,
                total_amount=total, payment_method=pay, payment_status=paystat, fulfillment_status=fulstat,
                admin_notes=nz("admin_notes"), created_at=created, updated_at=now_iso())
            if oid:
                review = None if (paystat != old["payment_status"] or fulstat != old["fulfillment_status"]) else old["review_note"]
                fields.update(shirt_price=shirt if shirt > 0 else old["shirt_price"], review_note=review,
                              status=legacy_status(paystat, fulstat, old["status"]))
                sets = ", ".join(f"{k}=?" for k in fields)
                conn.execute(f"UPDATE orders SET {sets} WHERE id=?", (*fields.values(), oid))
                conn.execute("DELETE FROM order_items WHERE order_id=?", (oid,))
            else:
                while True:
                    num = f"MAN-{datetime.now().strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"
                    if not conn.execute("SELECT 1 FROM orders WHERE order_number=?", (num,)).fetchone():
                        break
                fields.update(order_number=num, order_token=secrets.token_hex(24), shirt_price=shirt, source="manuale",
                              client_request_id=request_id, status=legacy_status(paystat, fulstat),
                              wire_causale=f"TAVOLARA WEAR - {first.upper()} {last.upper()} - {num}",
                              privacy_timestamp=now_iso())
                cols = ", ".join(fields)
                cur = conn.execute(f"INSERT INTO orders ({cols}) VALUES ({', '.join('?' * len(fields))})", tuple(fields.values()))
                oid = cur.lastrowid
            for code, cname, size, qty, price in norm_items:
                conn.execute("""INSERT INTO order_items (order_id, product_name, color, color_name, size, quantity, unit_price, total_price)
                                VALUES (?,?,?,?,?,?,?,?)""",
                             (oid, "T-shirt Tavolara Wear", code, cname, size, qty, price, round(price * qty, 2)))
            sync_income(conn, oid)
        return order_json(conn, oid)
    except Exception as e:
        if "UNIQUE" in str(e) and "client_request_id" in str(e):  # doppio invio simultaneo
            ex = conn.execute("SELECT id FROM orders WHERE client_request_id = ?", (request_id,)).fetchone()
            if ex:
                return order_json(conn, ex["id"])
        raise
    finally:
        conn.close()


def delete_order(order_id):
    conn = get_db()
    try:
        with conn:
            o = conn.execute("SELECT order_number FROM orders WHERE id=?", (order_id,)).fetchone()
            if not o:
                raise OrderError("Ordine non trovato", 404)
            conn.execute("DELETE FROM incomes WHERE order_id=?", (order_id,))
            conn.execute("DELETE FROM orders WHERE id=?", (order_id,))
        return {"success": True, "id": order_id, "order_number": o["order_number"]}
    finally:
        conn.close()


def set_group(order_ids, name):
    name = (name or "").strip() or None
    conn = get_db()
    try:
        with conn:
            for oid in order_ids:
                conn.execute("UPDATE orders SET shipping_group=?, updated_at=? WHERE id=?", (name, now_iso(), int(oid)))
        return {"success": True}
    finally:
        conn.close()


def enqueue_notification(conn, order_id, order_number):
    """Solo ordini dal sito, creati ora."""
    conn.execute("INSERT OR IGNORE INTO order_notifications (order_id, order_number, created_at) VALUES (?,?,?)",
                 (order_id, order_number, now_iso()))
