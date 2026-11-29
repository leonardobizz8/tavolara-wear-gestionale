"""
Tavolara Wear — ricerca dei locker InPost più vicini all'indirizzo del cliente.

1. L'indirizzo (via, civico, CAP, città) viene trasformato in coordinate con
   OpenStreetMap Nominatim (gratuito, max ~1 richiesta al secondo).
2. Con le coordinate si interroga l'API pubblica dei punti InPost Italia e si
   restituiscono i locker ordinati per distanza.

Se l'indirizzo non si trova, si ripiega su CAP + città e poi sui locker del CAP.
"""

import json
import threading
import time
import urllib.parse
import urllib.request

from supabase_rest import make_ssl_context

_SSL_CTX = make_ssl_context()
_TIMEOUT = 8
_UA = "TavolaraWearOrdini/1.0 (modulo ordini)"
_NOMINATIM = "https://nominatim.openstreetmap.org/search"
_POINTS = "https://api-it-points.easypack24.net/v1/points"
_FIELDS = "name,type,location,location_description,address_details,distance,opening_hours"

_cache = {}           # chiave indirizzo -> (scadenza, risultato)
_CACHE_TTL = 3600
_lock = threading.Lock()
_last_geo = [0.0]     # rispetta il limite di Nominatim (1 richiesta/secondo)


class InPostError(Exception):
    pass


def _get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": _UA, "Accept": "application/json",
                                               "Accept-Language": "it"})
    with urllib.request.urlopen(req, timeout=_TIMEOUT, context=_SSL_CTX) as r:
        return json.loads(r.read().decode("utf-8"))


def _geocode(params):
    with _lock:
        wait = 1.05 - (time.time() - _last_geo[0])
        if wait > 0:
            time.sleep(wait)
        _last_geo[0] = time.time()
    q = dict(params, format="json", limit="1", countrycodes="it")
    res = _get_json(_NOMINATIM + "?" + urllib.parse.urlencode(q))
    if res:
        return float(res[0]["lat"]), float(res[0]["lon"])
    return None


def _clean(s, n=120):
    return " ".join(str(s or "").split())[:n]


def _point(p):
    a = p.get("address_details") or {}
    loc = p.get("location") or {}
    num = (a.get("building_number") or "").strip()
    street = " ".join(x for x in [(a.get("street") or "").strip(), num] if x)
    return {
        "code": p.get("name") or "",
        "description": (p.get("location_description") or "").strip(),
        "street": street,
        "zip": a.get("post_code") or "",
        "city": a.get("city") or "",
        "province": a.get("province") or "",
        "distance": p.get("distance"),
        "lat": loc.get("latitude"),
        "lng": loc.get("longitude"),
        "hours": p.get("opening_hours") or "",
    }


def find_lockers(street, civic, zip_code, city, limit=8):
    street, civic, city = _clean(street), _clean(civic, 15), _clean(city, 80)
    zip_code = "".join(c for c in str(zip_code or "") if c.isdigit())[:5]
    if len(zip_code) != 5:
        raise InPostError("Inserisci un CAP di 5 cifre.")
    key = "|".join([street.lower(), civic.lower(), zip_code, city.lower()])
    now = time.time()
    hit = _cache.get(key)
    if hit and hit[0] > now:
        return hit[1]

    coords, precise = None, False
    try:
        if street:
            coords = _geocode({"street": f"{civic} {street}".strip(), "postalcode": zip_code, "city": city})
            precise = coords is not None
        if not coords:
            coords = _geocode({"postalcode": zip_code, "city": city} if city else {"postalcode": zip_code})
    except Exception:
        coords = None  # Nominatim non raggiungibile: si cercano i locker del CAP

    q = {"type": "parcel_locker", "per_page": str(limit), "fields": _FIELDS}
    if coords:
        q["relative_point"] = f"{coords[0]:.6f},{coords[1]:.6f}"
        q["max_distance"] = "30000"
    else:
        q["post_code"] = zip_code
    try:
        data = _get_json(_POINTS + "?" + urllib.parse.urlencode(q))
    except Exception:
        raise InPostError("Il servizio InPost non risponde, riprova tra poco.")

    items = [_point(p) for p in (data.get("items") or []) if p.get("name")]
    result = {"lockers": items, "precise": precise, "origin": coords}
    if items:
        _cache[key] = (now + _CACHE_TTL, result)
    return result
