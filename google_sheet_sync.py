"""
Tavolara Wear — scrittura automatica nel foglio Google degli ordini.

Il foglio ha un piccolo Apps Script pubblicato come "App web"
(vedi google_apps_script/TavolaraOrdini.gs). Quando un cliente compila il modulo
spedizione, il server manda a quello script indirizzo e pagamento scelto e lo
script li scrive nelle righe di quel cliente.

Variabili d'ambiente (Vercel o .env locale):
  GOOGLE_SHEET_WEBHOOK_URL     URL dell'App web (https://script.google.com/macros/s/.../exec)
  GOOGLE_SHEET_WEBHOOK_SECRET  stessa parola segreta impostata nello script
"""

import json
import os
import re
import urllib.error
import urllib.request

import supabase_rest

_ROOT = os.path.dirname(os.path.abspath(__file__))
_KEYS = ("GOOGLE_SHEET_WEBHOOK_URL", "GOOGLE_SHEET_WEBHOOK_SECRET")


def read_env():
    vals = {k: os.environ.get(k, "") for k in _KEYS}
    if not all(vals.values()):
        env_file = os.path.join(_ROOT, ".env")
        if os.path.isfile(env_file):
            try:
                with open(env_file, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line or line.startswith("#") or "=" not in line:
                            continue
                        k, v = line.split("=", 1)
                        k = k.strip()
                        if k in vals and not vals[k]:
                            vals[k] = v.strip().strip('"').strip("'")
            except OSError:
                pass
    return vals


def is_configured():
    vals = read_env()
    return bool(vals["GOOGLE_SHEET_WEBHOOK_URL"].startswith("https://script.google.com/") and vals["GOOGLE_SHEET_WEBHOOK_SECRET"])


_METHOD_LABEL = {"home": "Casa", "locker": "Locker / punto di ritiro", "hand": "A mano"}
_PAY_LABEL = {"bonifico": "Bonifico", "contanti": "Contanti"}


def build_payload(summary, submitted):
    """Trasforma la risposta di submit_customer_shipping nelle celle da scrivere."""
    nums = []
    for o in summary.get("orders") or []:
        if o.get("payment_status") == "pagato":
            continue
        m = re.match(r"^EXCEL-0*(\d+)$", str(o.get("order_number") or ""))
        if m:
            nums.append(int(m.group(1)))

    d = summary.get("delivery") or {}
    method = d.get("method") or ""
    ship = sum(float(o.get("shipping_cost") or 0) for o in summary.get("orders") or [])
    tipo = _METHOD_LABEL.get(method, method)
    if ship > 0:
        tipo += f" (+{ship:.2f} €)".replace(".", ",")
    if method == "locker" and d.get("locker_name"):
        tipo += f" — {d['locker_name']}"

    pay = _PAY_LABEL.get(summary.get("payment_method") or "", "")
    if submitted.get("paid_claim"):
        pay += " — il cliente dice di aver pagato"

    customer = summary.get("customer") or {}
    return {
        "rows": nums,
        "values": {
            "Telefono": customer.get("phone") or "",
            "Indirizzo e n. civico": d.get("address") or "",
            "CAP": d.get("zip") or "",
            "Città": d.get("city") or "",
            "Provincia": d.get("province") or "",
            "Paese": "Italia" if method in ("home", "locker") else "",
            "Tipo spedizione": tipo,
            "Pagamento scelto": pay,
            "Note cliente": d.get("notes") or "",
        },
    }


def push(summary, submitted):
    """Invia al foglio. Ritorna (ok, messaggio). Non solleva mai eccezioni."""
    if not is_configured():
        return False, "Foglio Google non collegato"
    payload = build_payload(summary, submitted)
    if not payload["rows"]:
        return False, "Nessuna riga Excel da aggiornare"
    vals = read_env()
    payload["secret"] = vals["GOOGLE_SHEET_WEBHOOK_SECRET"]
    req = urllib.request.Request(
        vals["GOOGLE_SHEET_WEBHOOK_URL"],
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, context=supabase_rest.make_ssl_context(), timeout=15) as r:
            raw = r.read().decode("utf-8", "replace")
        res = json.loads(raw) if raw.strip().startswith("{") else {}
        if res.get("ok"):
            return True, f"Aggiornate {res.get('updated', 0)} righe nel foglio"
        return False, res.get("error") or "Risposta non valida dal foglio Google"
    except (urllib.error.URLError, OSError, ValueError) as e:
        return False, f"Foglio Google non raggiungibile: {e}"
