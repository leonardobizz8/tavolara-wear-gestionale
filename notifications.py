"""
Tavolara Wear — notifiche per i nuovi ordini dal sito.

Come funziona (una sola notifica per ordine):
  1. Quando l'ordine dal sito viene SALVATO, il database mette una riga in
     `order_notifications` (stato "pending"). Import, ordini manuali, modifiche
     e raggruppamenti non creano mai quella riga.
  2. Subito dopo il salvataggio, il server chiama notify_new_order(token):
     "reclama" in modo atomico la riga (pending -> sending). Se due richieste
     arrivano insieme, una sola ottiene il payload, l'altra riceve None.
  3. Il server invia email (SMTP) e/o push sul telefono (ntfy.sh) e segna la
     riga "sent" oppure "failed" (con retry automatico, max 5 tentativi).
  4. Un errore di invio NON blocca mai il salvataggio dell'ordine: succede dopo.
  5. flush_pending() recupera le notifiche rimaste indietro (cliente che ha
     chiuso la pagina, invio fallito): lo chiama il gestionale quando un socio
     lo apre.

Configurazione (variabili d'ambiente o .env). Senza nessun canale configurato
le notifiche restano "pending" e partono appena configuri:
  NOTIFY_EMAIL_TO       destinatari, separati da virgola
  SMTP_HOST, SMTP_PORT (587), SMTP_USER, SMTP_PASSWORD, NOTIFY_EMAIL_FROM
  NTFY_TOPIC            argomento ntfy.sh (push sul telefono con l'app ntfy)
  NTFY_SERVER           default https://ntfy.sh ; NTFY_TOKEN facoltativo
  PUBLIC_BASE_URL       es. https://gestionale.tavolarawear.it (per il link)
"""

import json
import os
import smtplib
import ssl
import urllib.request
from datetime import datetime, timezone, timedelta
from email.message import EmailMessage

_ROOT = os.path.dirname(os.path.abspath(__file__))
_TIMEOUT = 8
_ENV_CACHE = None

_DELIVERY = {"locker": "Locker InPost", "home": "A domicilio", "hand": "A mano"}
_PAYMENT = {"bonifico": "Bonifico", "contanti": "Contanti"}


def _env_file():
    global _ENV_CACHE
    if _ENV_CACHE is None:
        _ENV_CACHE = {}
        path = os.path.join(_ROOT, ".env")
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if line and not line.startswith("#") and "=" in line:
                            k, v = line.split("=", 1)
                            _ENV_CACHE[k.strip()] = v.strip().strip('"').strip("'")
            except OSError:
                pass
    return _ENV_CACHE


def env(name, default=""):
    return os.environ.get(name) or _env_file().get(name) or default


def settings():
    to = [x.strip() for x in env("NOTIFY_EMAIL_TO").split(",") if x.strip()]
    smtp_ok = bool(to and env("SMTP_HOST") and env("SMTP_USER") and env("SMTP_PASSWORD"))
    ntfy_ok = bool(env("NTFY_TOPIC"))
    return {"email_to": to, "email": smtp_ok, "ntfy": ntfy_ok, "configured": smtp_ok or ntfy_ok}


def is_configured():
    return settings()["configured"]


# ----------------------------------------------------------------------------
# Testo
# ----------------------------------------------------------------------------
def _euro(v):
    try:
        return f"{float(v):.2f}".replace(".", ",") + " €"
    except (TypeError, ValueError):
        return "—"


def build_message(p, base_url=""):
    base = (env("PUBLIC_BASE_URL") or base_url or "").rstrip("/")
    link = f"{base}/admin?order={p.get('order_id')}" if base else ""
    items = ", ".join(f"{i.get('quantity')}× {i.get('color')} {i.get('size')}" for i in (p.get("items") or [])) or "—"
    subject = f"Nuovo ordine {p.get('order_number')} — {p.get('customer')} — {_euro(p.get('total_amount'))}"
    lines = [
        f"Nuovo ordine dal sito: {p.get('order_number')}",
        f"Cliente: {p.get('customer')}",
        f"Email: {p.get('email') or '—'}  ·  Telefono: {p.get('phone') or '—'}",
        f"Articoli: {items}",
        f"Consegna: {_DELIVERY.get(p.get('delivery_method'), p.get('delivery_method') or '—')}",
        f"Pagamento: {_PAYMENT.get(p.get('payment_method'), p.get('payment_method') or '—')}",
        f"Totale: {_euro(p.get('total_amount'))}",
    ]
    if link:
        lines.append(f"Dettaglio: {link}")
    return subject, "\n".join(lines), link


# ----------------------------------------------------------------------------
# Canali
# ----------------------------------------------------------------------------
def _send_email(subject, body):
    cfg = settings()
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = env("NOTIFY_EMAIL_FROM") or env("SMTP_USER")
    msg["To"] = ", ".join(cfg["email_to"])
    msg.set_content(body)
    host, port = env("SMTP_HOST"), int(env("SMTP_PORT", "587") or 587)
    ctx = ssl.create_default_context()
    security = (env("SMTP_SECURITY") or ("ssl" if port == 465 else "starttls")).lower()
    if security == "none":  # solo prove locali
        with smtplib.SMTP(host, port, timeout=_TIMEOUT) as s:
            if env("SMTP_USER") and env("SMTP_PASSWORD") and env("SMTP_PASSWORD") != "-":
                s.login(env("SMTP_USER"), env("SMTP_PASSWORD"))
            s.send_message(msg)
    elif security == "ssl":
        with smtplib.SMTP_SSL(host, port, timeout=_TIMEOUT, context=ctx) as s:
            s.login(env("SMTP_USER"), env("SMTP_PASSWORD"))
            s.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=_TIMEOUT) as s:
            s.starttls(context=ctx)
            s.login(env("SMTP_USER"), env("SMTP_PASSWORD"))
            s.send_message(msg)


def _send_ntfy(subject, body, link):
    server = (env("NTFY_SERVER") or "https://ntfy.sh").rstrip("/")
    payload = {"topic": env("NTFY_TOPIC"), "title": subject, "message": body, "tags": ["shopping_cart"], "priority": 4}
    if link:
        payload["click"] = link
    headers = {"Content-Type": "application/json"}
    if env("NTFY_TOKEN"):
        headers["Authorization"] = "Bearer " + env("NTFY_TOKEN")
    req = urllib.request.Request(server, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
    ctx = ssl.create_default_context()
    try:
        import certifi
        ctx = ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        pass
    with urllib.request.urlopen(req, timeout=_TIMEOUT, context=ctx) as r:
        r.read()


def deliver(payload, base_url=""):
    """Invia sui canali configurati. Ritorna (ok, errore). ok se almeno un canale ha funzionato."""
    cfg = settings()
    subject, body, link = build_message(payload, base_url)
    errors, sent = [], 0
    if cfg["email"]:
        try:
            _send_email(subject, body)
            sent += 1
        except Exception as e:  # rete, credenziali, ecc.
            errors.append(f"email: {e}")
    if cfg["ntfy"]:
        try:
            _send_ntfy(subject, body, link)
            sent += 1
        except Exception as e:
            errors.append(f"push: {e}")
    return sent > 0, "; ".join(errors)


# ----------------------------------------------------------------------------
# Archivi della coda (Supabase in produzione, SQLite in locale)
# ----------------------------------------------------------------------------
class SupabaseStore:
    def __init__(self, user_token=None):
        import supabase_rest as sb
        self.sb = sb
        self.user_token = user_token

    def claim(self, token):
        return self.sb.rpc("claim_order_notification", {"p_token": token})

    def finish(self, token, ok, err=None):
        return self.sb.rpc("finish_order_notification", {"p_token": token, "p_ok": ok, "p_error": err})

    def claim_pending(self):
        return self.sb.rpc("admin_claim_pending_notifications", {"p_limit": 10}, user_token=self.user_token) or []


class SqliteStore:
    def __init__(self, user_token=None):
        pass

    @staticmethod
    def _db():
        from database import get_db
        return get_db()

    @staticmethod
    def _payload(conn, order_id, notification_id):
        o = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        if not o:
            return None
        items = conn.execute("SELECT color_name, size, quantity FROM order_items WHERE order_id = ? ORDER BY id", (order_id,)).fetchall()
        return {
            "notification_id": notification_id, "order_id": o["id"], "order_number": o["order_number"],
            "order_token": o["order_token"], "created_at": o["created_at"],
            "customer": f"{o['customer_first_name']} {o['customer_last_name']}".strip(),
            "email": o["customer_email"], "phone": o["customer_phone"],
            "delivery_method": o["delivery_method"], "payment_method": o["payment_method"],
            "total_amount": o["total_amount"], "shipping_cost": o["shipping_cost"],
            "items": [{"color": i["color_name"], "size": i["size"], "quantity": i["quantity"]} for i in items],
        }

    def claim(self, token):
        conn = self._db()
        now = datetime.now(timezone.utc)
        with conn:
            cur = conn.execute(
                """UPDATE order_notifications SET status='sending', claimed_at=?, attempts=attempts+1
                   WHERE order_id=(SELECT id FROM orders WHERE order_token=?)
                     AND (status='pending'
                          OR (status='sending' AND claimed_at < ?)
                          OR (status='failed' AND attempts<5 AND claimed_at < ?))""",
                (now.isoformat(), token, (now - timedelta(minutes=5)).isoformat(), (now - timedelta(minutes=2)).isoformat()))
            won = cur.rowcount == 1  # il primo che arriva vince, gli altri ricevono None
            row = conn.execute("SELECT n.id, n.order_id FROM order_notifications n JOIN orders o ON o.id=n.order_id WHERE o.order_token=?", (token,)).fetchone() if won else None
        p = self._payload(conn, row["order_id"], row["id"]) if won else None
        conn.close()
        return p

    def finish(self, token, ok, err=None):
        conn = self._db()
        with conn:
            conn.execute(
                """UPDATE order_notifications SET status=?, sent_at=CASE WHEN ? THEN ? ELSE sent_at END, last_error=?
                   WHERE order_id=(SELECT id FROM orders WHERE order_token=?) AND status='sending'""",
                ("sent" if ok else "failed", 1 if ok else 0, datetime.now(timezone.utc).isoformat(),
                 None if ok else (err or "errore")[:500], token))
        conn.close()
        return True

    def claim_pending(self):
        conn = self._db()
        now = datetime.now(timezone.utc)
        rows = conn.execute(
            """SELECT o.order_token FROM order_notifications n JOIN orders o ON o.id=n.order_id
               WHERE (n.status='pending' AND n.created_at < ?)
                  OR (n.status='sending' AND n.claimed_at < ?)
                  OR (n.status='failed' AND n.attempts<5 AND n.claimed_at < ?)
               ORDER BY n.id LIMIT 10""",
            ((now - timedelta(minutes=1)).isoformat(), (now - timedelta(minutes=5)).isoformat(), (now - timedelta(minutes=2)).isoformat())).fetchall()
        conn.close()
        return [t for t in (self.claim(r["order_token"]) for r in rows) if t]


def make_store(user_token=None):
    import supabase_rest as sb
    return SupabaseStore(user_token) if sb.is_configured() else SqliteStore(user_token)


# ----------------------------------------------------------------------------
# API usata dal server
# ----------------------------------------------------------------------------
def _process(store, payload, base_url):
    token = payload.get("order_token")
    try:
        ok, err = deliver(payload, base_url)
    except Exception as e:  # nessun errore deve salire al chiamante
        ok, err = False, str(e)
    try:
        store.finish(token, ok, err)
    except Exception as e:
        print("[Notifiche] impossibile aggiornare lo stato:", e)
    if not ok:
        print("[Notifiche] invio fallito per", payload.get("order_number"), "-", err)
    return ok


def notify_new_order(token, base_url="", store=None):
    """Da chiamare DOPO il salvataggio. Mai solleva eccezioni. Ritorna lo stato come testo."""
    try:
        if not token:
            return "skipped"
        if not is_configured():
            return "not_configured"  # resta "pending": partirà quando configuri
        store = store or make_store()
        payload = store.claim(token)
        if not payload:
            return "skipped"  # già inviata o in corso da un'altra richiesta
        return "sent" if _process(store, payload, base_url) else "failed"
    except Exception as e:
        print("[Notifiche] errore:", e)
        return "failed"


def flush_pending(user_token=None, base_url=""):
    """Recupera le notifiche rimaste indietro. Ritorna {"sent": n, "failed": n, "configured": bool}."""
    out = {"sent": 0, "failed": 0, "configured": is_configured()}
    if not out["configured"]:
        return out
    try:
        store = make_store(user_token)
        for payload in store.claim_pending():
            out["sent" if _process(store, payload, base_url) else "failed"] += 1
    except Exception as e:
        print("[Notifiche] recupero fallito:", e)
        out["error"] = str(e)
    return out
