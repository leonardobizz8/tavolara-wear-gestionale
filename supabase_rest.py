"""
Tavolara Wear — accesso server-side a Supabase (unica fonte dei dati).

Il server Python non tiene più una copia "sua" degli ordini quando Supabase è
configurato: inoltra le richieste pubbliche alle RPC del database e verifica
gli admin tramite il token di Supabase Auth.
"""

import json
import os
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request

_ROOT = os.path.dirname(os.path.abspath(__file__))
def make_ssl_context():
    """Contesto SSL con verifica attiva (usa i certificati di certifi se il sistema non li ha)."""
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


_SSL_CTX = make_ssl_context()
_TIMEOUT = 10

# Cache verifiche token admin: {token: (expires_at, user_dict)}
_ADMIN_CACHE = {}
_ADMIN_CACHE_TTL = 60


def read_env():
    """Legge SUPABASE_URL / SUPABASE_ANON_KEY da variabili d'ambiente o da .env (solo chiave anon)."""
    url = os.environ.get("SUPABASE_URL", "")
    anon = os.environ.get("SUPABASE_ANON_KEY", "")
    if not (url and anon):
        env_file = os.path.join(_ROOT, ".env")
        if os.path.isfile(env_file):
            try:
                with open(env_file, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line or line.startswith("#") or "=" not in line:
                            continue
                        k, v = line.split("=", 1)
                        k, v = k.strip(), v.strip().strip('"').strip("'")
                        if k == "SUPABASE_URL" and not url:
                            url = v
                        elif k == "SUPABASE_ANON_KEY" and not anon and "service_role" not in v.lower():
                            anon = v
            except OSError as e:
                print("[Supabase] Errore lettura .env:", e)
    return {
        "supabase_url": url.rstrip("/"),
        "supabase_anon_key": anon,
        "is_configured": bool(url and anon),
    }


def is_configured():
    return read_env()["is_configured"]


class SupabaseError(Exception):
    def __init__(self, message, status=500, code=None):
        super().__init__(message)
        self.status = status
        self.code = code


def _request(method, path, body=None, user_token=None, extra_headers=None):
    cfg = read_env()
    if not cfg["is_configured"]:
        raise SupabaseError("Supabase non configurato", status=503)
    headers = {
        "apikey": cfg["supabase_anon_key"],
        "Authorization": f"Bearer {user_token or cfg['supabase_anon_key']}",
        "Content-Type": "application/json",
    }
    if extra_headers:
        headers.update(extra_headers)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(cfg["supabase_url"] + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, context=_SSL_CTX, timeout=_TIMEOUT) as r:
            raw = r.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode("utf-8"))
        except Exception:
            payload = {}
        msg = payload.get("message") or payload.get("msg") or payload.get("error_description") or str(e)
        raise SupabaseError(msg, status=e.code, code=payload.get("code"))
    except urllib.error.URLError as e:
        raise SupabaseError(f"Supabase non raggiungibile: {e.reason}", status=502)


def rpc(name, params, user_token=None):
    return _request("POST", f"/rest/v1/rpc/{name}", params, user_token=user_token)


def select(table, query, user_token=None):
    return _request("GET", f"/rest/v1/{table}?{query}", user_token=user_token)


# -----------------------------------------------------------------------------
# Endpoint pubblici del modulo clienti
# -----------------------------------------------------------------------------
def public_config():
    rows = select("config", "select=key,value") or []
    cfg = {r["key"]: r["value"] for r in rows}

    def num(key, default=None):
        try:
            return float(cfg[key]) if cfg.get(key) not in (None, "") else default
        except ValueError:
            return default

    shirt = num("shirt_price")
    return {
        "shirt_price": shirt,
        "shipping_locker": num("shipping_locker"),
        "shipping_home": num("shipping_home"),
        "shipping_hand": num("shipping_hand", 0.0),
        "is_configured": bool(shirt and shirt > 0),
        "has_bank_info": bool(cfg.get("bank_iban") and cfg.get("bank_holder")),
        "brand_name": "Tavolara Wear",
        "brand_instagram": cfg.get("brand_instagram", "@tavolara.wear"),
        "brand_site": cfg.get("brand_site", "https://tavolarawear.it/"),
        "brand_email": cfg.get("brand_email", "info@tavolarawear.it"),
        "brand_phone": cfg.get("brand_phone", ""),
    }


def public_variants():
    rows = select("product_variants", "select=id,color,color_code,size,is_available,stock_qty&order=color_code.desc,id.asc") or []
    return [{
        "id": v["id"],
        "product": "T-shirt Tavolara Wear",
        "color": v["color_code"],
        "color_name": "Blu navy" if v["color"] == "Blu" else v["color"],
        "size": v["size"],
        "is_available": v["is_available"],
        "stock_qty": v["stock_qty"],
    } for v in rows]


def create_order(payload):
    """Converte il payload del modulo nel formato della RPC create_tavolara_order."""
    d = payload.get("delivery_details") or {}
    customer = {
        "first_name": (payload.get("customer_first_name") or "").strip(),
        "last_name": (payload.get("customer_last_name") or "").strip(),
        "email": (payload.get("customer_email") or "").strip().lower(),
        "phone": (payload.get("customer_phone") or "").strip(),
        "delivery_address": d.get("address", ""),
        "delivery_zip": d.get("zip", ""),
        "delivery_city": d.get("city", ""),
        "delivery_province": d.get("province", ""),
    }
    order = {
        "delivery_method": payload.get("delivery_method"),
        "locker_name": d.get("locker_name", ""),
        "delivery_address": d.get("address", ""),
        "delivery_zip": d.get("zip", ""),
        "delivery_city": d.get("city", ""),
        "delivery_province": d.get("province", ""),
        "delivery_notes": d.get("notes", ""),
        "hand_location": d.get("hand_location", ""),
        "hand_preferences": d.get("hand_preferences", ""),
        "discount_code": payload.get("discount_code"),
    }
    items = [{
        "color_code": "white" if payload.get("color") == "white" else "navy",
        "size": payload.get("size"),
        "quantity": int(payload.get("quantity") or 1),
    }]
    return rpc("create_tavolara_order", {"p_customer": customer, "p_order": order, "p_items": items})


# -----------------------------------------------------------------------------
# Verifica admin (token di Supabase Auth)
# -----------------------------------------------------------------------------
def verify_admin_token(token):
    """Ritorna i dati utente se il token appartiene a un admin/socio, altrimenti None."""
    if not token or token.count(".") != 2:
        return None
    now = time.time()
    hit = _ADMIN_CACHE.get(token)
    if hit and hit[0] > now:
        return hit[1]
    try:
        user = _request("GET", "/auth/v1/user", user_token=token)
        if not user or not user.get("id"):
            return None
        ok = rpc("is_admin", {}, user_token=token)
        if ok is not True:
            return None
    except SupabaseError:
        return None
    info = {"id": user["id"], "email": user.get("email")}
    _ADMIN_CACHE[token] = (now + _ADMIN_CACHE_TTL, info)
    if len(_ADMIN_CACHE) > 200:
        for k in [k for k, v in _ADMIN_CACHE.items() if v[0] <= now]:
            _ADMIN_CACHE.pop(k, None)
    return info
