/**
 * Tavolara Wear — Gestionale: sezione Ordini
 * Pagamento e consegna come due campi indipendenti, creazione/modifica/eliminazione,
 * raggruppamento senza duplicati, caricamento con stati chiari.
 * Caricato dopo admin.js (usa state, SB, apiRequest, showToast, escapeHtml, formatEuro…).
 */

// ---------------------------------------------------------------------------
// Modello stati
// ---------------------------------------------------------------------------
const PAY_LABELS = { da_pagare: "Ordine da pagare", pagato: "Ordine pagato" };
const DELIVERY_NAMES = { locker: "Locker InPost", home: "A casa", hand: "A mano" };

function payOf(o) { return o && o.payment_status === "pagato" ? "pagato" : "da_pagare"; }
function fulOf(o) {
  if (o && o.fulfillment_status) return o.fulfillment_status;
  return o && o.status === "Spedito / Consegnato" ? "consegnato" : "in_preparazione"; // database non ancora migrato
}
function fulLabel(value, method) {
  if (value === "in_preparazione") return "In preparazione";
  return method === "hand" ? "Consegnato" : "Spedito / Consegnato";
}
function isHand(o) { return o && o.delivery_method === "hand"; }
function orderNum(o) { return String(o.order_number || o.id || "").replace(/^#/, ""); }

const EMAIL_RX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function validEmail(v) { return EMAIL_RX.test(String(v || "").trim()); }
function validPhone(v) { return String(v || "").replace(/\D/g, "").length >= 6; }

// Segnalazioni "da verificare": dati ambigui del recupero storico e contatti mancanti
function orderFlags(o) {
  const flags = [];
  if (o.review_note) flags.push(o.review_note);
  const missing = [];
  if (!validEmail(o.customer_email)) missing.push("email");
  if (!validPhone(o.customer_phone)) missing.push("telefono");
  if (missing.length) flags.push(`Dati incompleti: manca ${missing.join(" e ")}.`);
  return flags;
}

// ---------------------------------------------------------------------------
// Accesso ai dati: Supabase (RPC admin) oppure server locale
// ---------------------------------------------------------------------------
const OrdersAPI = {
  async list() {
    if (SB()) {
      const res = await window.TavolaraSupabase.getOrders({});
      if (!res) throw new Error("Connessione al database non disponibile. Controlla la rete e riprova.");
      return res.orders || [];
    }
    return (await apiRequest("/api/admin/orders")).orders || [];
  },
  async setState(id, changes) {
    if (SB()) return window.TavolaraSupabase.adminSetOrderState(id, changes);
    return window.TavolaraSupabase._normalizeOrder((await apiRequest(`/api/admin/orders/${id}/state`, "POST", changes)).order);
  },
  async save(order, items, requestId) {
    if (SB()) return window.TavolaraSupabase.adminSaveOrder(order, items, requestId);
    return window.TavolaraSupabase._normalizeOrder((await apiRequest("/api/admin/orders/save", "POST", { order, items, request_id: requestId })).order);
  },
  async remove(id) {
    if (SB()) return window.TavolaraSupabase.adminDeleteOrder(id);
    return apiRequest(`/api/admin/orders/${id}`, "DELETE");
  },
  async setGroup(ids, name) {
    if (SB()) return window.TavolaraSupabase.setOrdersShippingGroup(ids, name);
    return apiRequest("/api/admin/orders/group", "POST", { ids, group: name });
  }
};

// ---------------------------------------------------------------------------
// Caricamento (loading / vuoto / errore distinti) senza risposte "vecchie"
// ---------------------------------------------------------------------------
state.ordersLoad = { status: "idle", error: "" };
state.expandedGroups = state.expandedGroups || new Set();
state.rowHints = new Map();
let ordersLoadSeq = 0;

function sortOrdersForList(list) {
  const keyOf = o => parseInt(String(o.order_number || "").replace(/\D/g, ""), 10) || Number(o.id) || 0;
  return list.sort((a, b) => keyOf(b) - keyOf(a));
}

async function loadOrders() {
  const seq = ++ordersLoadSeq;
  if (!state.orders.length || state.ordersLoad.status === "error") {
    state.ordersLoad = { status: "loading", error: "" };
    renderOrdersTable(state.orders);
  }
  try {
    const list = await OrdersAPI.list();
    if (seq !== ordersLoadSeq) return; // è partita una richiesta più recente
    state.orders = list;
    state.ordersLoad = { status: "ready", error: "" };
  } catch (err) {
    if (seq !== ordersLoadSeq) return;
    console.error("Caricamento ordini:", err);
    state.ordersLoad = { status: "error", error: err.message || "Errore sconosciuto" };
  }
  renderOrdersTable(state.orders);
  updateOrderBadges();
}

function updateOrderBadges() {
  const el = document.getElementById("side-badge-orders");
  if (el) el.textContent = state.orders.filter(o => !isCancelled(o)).length;
}

// Dopo ogni modifica: stesso dato per Ordini, Panoramica e badge, senza cambiare sezione
function applyOrderUpdate(updated, { removedId = null } = {}) {
  if (removedId !== null) state.orders = state.orders.filter(o => String(o.id) !== String(removedId));
  if (updated) {
    const i = state.orders.findIndex(o => String(o.id) === String(updated.id));
    if (i >= 0) state.orders[i] = { ...state.orders[i], ...updated };
    else state.orders.unshift(updated);
  }
  renderOrdersTable(state.orders);
  updateOrderBadges();
  if (typeof renderOverview === "function") renderOverview();
}

// ---------------------------------------------------------------------------
// Filtri
// ---------------------------------------------------------------------------
const ORDER_FILTERS = {
  all: { label: "Tutti", test: () => true },
  "pay:da_pagare": { label: "Da pagare", test: o => payOf(o) === "da_pagare" },
  "pay:pagato": { label: "Pagati", test: o => payOf(o) === "pagato" },
  "ful:in_preparazione": { label: "In preparazione", test: o => fulOf(o) === "in_preparazione" },
  "ful:consegnato": { label: "Consegnati", test: o => fulOf(o) === "consegnato" },
  review: { label: "Da verificare", test: o => orderFlags(o).length > 0 },
  __grouped: { label: "Raggruppati", test: o => Boolean(o.shipping_group) }
};

function resetOrdersFilters() {
  state.ordersStatusFilter = "all";
  state.ordersSearchQuery = "";
  const s = document.getElementById("orders-search");
  if (s) s.value = "";
  document.querySelectorAll("#orders-status-filter .segment-item").forEach(b => b.classList.toggle("active", b.dataset.status === "all"));
}

function orderMatchesSearch(o, q) {
  if (!q) return true;
  return [o.order_number, o.customer_first_name, o.customer_last_name, o.customer_email, o.customer_phone, o.shipping_group]
    .some(v => String(v || "").toLowerCase().includes(q));
}

// ---------------------------------------------------------------------------
// Tabella ordini
// ---------------------------------------------------------------------------
function summarize(list, getter, labels) {
  const vals = list.map(getter);
  const first = vals[0];
  if (vals.every(v => v === first)) return { mixed: false, label: labels(first) };
  return { mixed: true, label: "Misto" };
}

function orderCells(o, { member = false } = {}) {
  const hand = isHand(o);
  const pay = payOf(o), ful = fulOf(o);
  const flags = orderFlags(o);
  const itemsSummaryText = (o.items || []).map(i => `${i.quantity}x ${i.color_name || (i.color === "white" ? "Bianca" : "Blu navy")} (${i.size})`).join(", ") || "T-shirt";
  const customer = orderCustomerName(o);
  const hint = state.rowHints.get(String(o.id));
  const hintHtml = hint ? `<div class="save-hint ${hint.kind}" role="status">${escapeHtml(hint.msg)}</div>` : "";
  const delivery = hand
    ? `<div class="delivery-line">${escapeHtml(DELIVERY_NAMES.hand)}</div>${o.hand_location ? `<div class="delivery-sub" title="${escapeHtml(o.hand_location)}">${escapeHtml(o.hand_location)}</div>` : ""}${o.customer_phone ? `<div class="delivery-sub">${escapeHtml(o.customer_phone)}</div>` : ""}`
    : renderOrderDelivery(o);
  const canLink = o.order_token && pay !== "pagato" && !hand;
  const canShip = pay === "pagato" && !isCancelled(o) && !hand;
  return `
    <td class="fw-bold order-num-cell">#${escapeHtml(orderNum(o))}${o.source === "manuale" ? ' <span class="src-tag">manuale</span>' : ""}</td>
    <td class="nowrap-cell">${formatDate(o.created_at ? o.created_at.substring(0, 10) : "")}</td>
    <td>
      <div style="font-weight: 600;">${escapeHtml(customer)}</div>
      <div style="font-size: 11.5px; color: var(--text-muted);">${escapeHtml(o.customer_email || "")}</div>
      ${flags.length ? `<div class="order-flag" title="${escapeHtml(flags.join(" "))}">⚠ ${escapeHtml(flags[0])}</div>` : ""}
      ${!member && o.shipping_group ? `<button type="button" class="group-badge" data-group="${escapeHtml(o.shipping_group)}">📦 ${escapeHtml(o.shipping_group)}</button>` : ""}
    </td>
    <td><span style="font-size: 12.5px;">${escapeHtml(itemsSummaryText)}</span></td>
    <td class="order-delivery-cell">${delivery}</td>
    <td style="text-align: right;" class="fw-bold nowrap-cell">${formatEuro(o.total_amount)}</td>
    <td class="order-state-cell">
      <div class="state-pair">
        <label class="state-field"><span>Pagamento</span>
          <select class="apple-input order-state-select" data-id="${o.id}" data-field="payment_status" aria-label="Pagamento ordine ${escapeHtml(orderNum(o))}">
            ${Object.entries(PAY_LABELS).map(([v, l]) => `<option value="${v}" ${pay === v ? "selected" : ""}>${l}</option>`).join("")}
          </select>
        </label>
        <label class="state-field"><span>Preparazione e consegna</span>
          <select class="apple-input order-state-select" data-id="${o.id}" data-field="fulfillment_status" aria-label="Consegna ordine ${escapeHtml(orderNum(o))}">
            ${["in_preparazione", "consegnato"].map(v => `<option value="${v}" ${ful === v ? "selected" : ""}>${fulLabel(v, o.delivery_method)}</option>`).join("")}
          </select>
        </label>
      </div>
      <div data-hint-for="${o.id}">${hintHtml}</div>
      ${o.payment_status === "in_attesa" ? '<div class="delivery-sub"><strong>il cliente dice di aver pagato</strong></div>' : ""}
    </td>
    <td class="order-actions-cell">
      <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" data-act="edit" data-id="${o.id}">Modifica</button>
      ${canLink ? `<button type="button" class="apple-btn apple-btn-primary apple-btn-sm btn-send-shipping-link" data-id="${o.id}" title="Manda al cliente il link per indirizzo e pagamento">📨 Invia link</button>` : ""}
      ${canShip ? `<button type="button" class="apple-btn apple-btn-primary apple-btn-sm btn-notify-shipped" data-id="${o.id}" title="Messaggio di spedizione con tracking">🚚 Avvisa</button>` : ""}
      <button type="button" class="apple-btn apple-btn-danger apple-btn-sm" data-act="delete" data-id="${o.id}">Elimina</button>
    </td>`;
}

function renderOrdersTable(orders) {
  const tbody = document.getElementById("orders-table-body");
  if (!tbody) return;

  const grouped = state.ordersStatusFilter === "__grouped";
  const groupsView = document.getElementById("orders-groups-view");
  const tableWrap = document.getElementById("orders-table-wrapper");
  const stateBox = document.getElementById("orders-state-box");
  const banner = document.getElementById("orders-filter-banner");
  if (groupsView) groupsView.hidden = !grouped;
  if (tableWrap) tableWrap.hidden = grouped;

  // Caricamento / errore: mai una pagina vuota senza spiegazione
  const load = state.ordersLoad;
  if (stateBox) {
    if (load.status === "loading" && !orders.length) {
      stateBox.hidden = false;
      stateBox.className = "orders-state-box loading";
      stateBox.innerHTML = `<span class="spinner"></span> Caricamento ordini…`;
    } else if (load.status === "error") {
      stateBox.hidden = false;
      stateBox.className = "orders-state-box error";
      stateBox.innerHTML = `<strong>Non riesco a caricare gli ordini.</strong> ${escapeHtml(load.error)} <button type="button" class="apple-btn apple-btn-primary apple-btn-sm" id="orders-retry">Riprova</button>`;
      stateBox.querySelector("#orders-retry").onclick = () => loadOrders();
    } else {
      stateBox.hidden = true;
    }
  }
  if (grouped) {
    if (banner) banner.hidden = true;
    renderOrderGroups(orders);
    return;
  }

  tbody.innerHTML = "";
  if (load.status === "loading" && !orders.length) { if (banner) banner.hidden = true; return; }
  if (load.status === "error" && !orders.length) { if (banner) banner.hidden = true; return; }

  const q = state.ordersSearchQuery.trim().toLowerCase();
  const filter = ORDER_FILTERS[state.ordersStatusFilter] || ORDER_FILTERS.all;
  const matches = o => filter.test(o) && orderMatchesSearch(o, q);

  // Ogni ordine compare UNA sola volta: da solo, oppure dentro il suo gruppo
  const byGroup = new Map();
  const singles = [];
  orders.forEach(o => {
    if (o.shipping_group) {
      if (!byGroup.has(o.shipping_group)) byGroup.set(o.shipping_group, []);
      byGroup.get(o.shipping_group).push(o);
    } else singles.push(o);
  });
  const rank = o => parseInt(String(o.order_number || "").replace(/\D/g, ""), 10) || Number(o.id) || 0;
  const entries = [];
  singles.filter(matches).forEach(o => entries.push({ type: "order", o, key: rank(o) }));
  byGroup.forEach((members, name) => {
    if (members.some(matches)) entries.push({ type: "group", name, members: members.slice().sort((a, b) => rank(b) - rank(a)), key: Math.max(...members.map(rank)) });
  });
  entries.sort((a, b) => b.key - a.key);

  const filtered = Boolean(q) || state.ordersStatusFilter !== "all";
  if (banner) {
    banner.hidden = !filtered;
    if (filtered) {
      const shown = entries.reduce((n, e) => n + (e.type === "order" ? 1 : e.members.length), 0);
      banner.innerHTML = `Filtro attivo: <strong>${escapeHtml(filter.label)}</strong>${q ? ` · ricerca “${escapeHtml(state.ordersSearchQuery.trim())}”` : ""} — ${shown} di ${orders.length} ordini. <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" id="orders-clear-filters">Mostra tutti</button>`;
      banner.querySelector("#orders-clear-filters").onclick = () => { resetOrdersFilters(); renderOrdersTable(state.orders); };
    }
  }

  if (!entries.length) {
    const msg = orders.length ? "Nessun ordine corrisponde ai filtri attivi." : "Non ci sono ancora ordini. Premi “Nuovo ordine” per inserirne uno.";
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 30px; color: var(--text-muted);">${msg}</td></tr>`;
    return;
  }

  const html = [];
  entries.forEach(e => {
    if (e.type === "order") {
      html.push(`<tr data-order="${e.o.id}">${orderCells(e.o)}</tr>`);
      return;
    }
    const m = e.members.filter(o => !isCancelled(o));
    const open = state.expandedGroups.has(e.name);
    const pay = summarize(m, payOf, v => PAY_LABELS[v]);
    const ful = summarize(m, fulOf, v => fulLabel(v, m[0] && m[0].delivery_method));
    const total = m.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
    const shirts = m.reduce((s, o) => s + orderShirtCount(o), 0);
    const paidN = m.filter(o => payOf(o) === "pagato").length;
    const delN = m.filter(o => fulOf(o) === "consegnato").length;
    html.push(`<tr class="group-row${open ? " open" : ""}" data-group-row="${escapeHtml(e.name)}">
      <td class="fw-bold order-num-cell"><button type="button" class="group-toggle" data-toggle="${escapeHtml(e.name)}" aria-expanded="${open}" title="Apri o chiudi il gruppo">${open ? "▾" : "▸"}</button></td>
      <td class="nowrap-cell">📦</td>
      <td><div style="font-weight: 600;">${escapeHtml(e.name)}</div><div style="font-size: 11.5px; color: var(--text-muted);">Gruppo · ${m.length} ordini</div></td>
      <td><span style="font-size: 12.5px;">${shirts} magliette</span></td>
      <td class="order-delivery-cell"><div class="delivery-sub">spedizione unita</div></td>
      <td style="text-align: right;" class="fw-bold nowrap-cell">${formatEuro(total)}</td>
      <td class="order-state-cell"><div class="state-pair">
        <span class="group-sum ${pay.mixed ? "mixed" : ""}">${pay.mixed ? `Misto (${paidN}/${m.length} pagati)` : escapeHtml(pay.label)}</span>
        <span class="group-sum ${ful.mixed ? "mixed" : ""}">${ful.mixed ? `Misto (${delN}/${m.length} consegnati)` : escapeHtml(ful.label)}</span>
      </div>${pay.mixed || ful.mixed ? '<div class="delivery-sub">Modifica gli stati dal singolo ordine</div>' : ""}</td>
      <td class="order-actions-cell">
        <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" data-toggle="${escapeHtml(e.name)}">${open ? "Chiudi" : "Apri"}</button>
        <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" data-ungroup="${escapeHtml(e.name)}">Sciogli</button>
      </td></tr>`);
    if (open) e.members.forEach(o => html.push(`<tr class="group-member" data-order="${o.id}">${orderCells(o, { member: true })}</tr>`));
  });
  tbody.innerHTML = html.join("");
  bindOrdersTable(tbody);
}

function bindOrdersTable(tbody) {
  const find = id => state.orders.find(x => String(x.id) === String(id));
  tbody.querySelectorAll(".order-state-select").forEach(sel => {
    sel.addEventListener("change", () => changeOrderState(sel));
  });
  tbody.querySelectorAll('[data-act="edit"]').forEach(b => b.onclick = () => openOrderDialog(find(b.dataset.id)));
  tbody.querySelectorAll('[data-act="delete"]').forEach(b => b.onclick = () => openDeleteOrderDialog(find(b.dataset.id)));
  tbody.querySelectorAll(".btn-send-shipping-link").forEach(b => b.onclick = () => { const o = find(b.dataset.id); if (o) openShippingLinkDialog(o); });
  tbody.querySelectorAll(".btn-notify-shipped").forEach(b => b.onclick = () => { const o = find(b.dataset.id); if (o) openShippedMessageDialog([o]); });
  tbody.querySelectorAll("[data-toggle]").forEach(b => b.onclick = () => {
    const n = b.dataset.toggle;
    state.expandedGroups.has(n) ? state.expandedGroups.delete(n) : state.expandedGroups.add(n);
    renderOrdersTable(state.orders);
  });
  tbody.querySelectorAll("[data-ungroup]").forEach(b => b.onclick = async () => {
    const name = b.dataset.ungroup;
    const ids = state.orders.filter(o => o.shipping_group === name).map(o => o.id);
    if (!confirm(`Sciogliere il gruppo "${name}"? Gli ordini restano esattamente come sono: tornano solo righe separate.`)) return;
    if (await saveShippingGroup(ids, null)) showToast(`Gruppo "${name}" sciolto`);
  });
  tbody.querySelectorAll(".group-badge").forEach(b => b.onclick = () => {
    state.expandedGroups.add(b.dataset.group);
    renderOrdersTable(state.orders);
  });
}

// ---------------------------------------------------------------------------
// Cambio di stato: i due menu sono indipendenti e salvano ciascuno per conto proprio
// ---------------------------------------------------------------------------
const stateInFlight = new Set();

function setRowHint(id, kind, msg, ttl = 0) {
  const key = String(id);
  state.rowHints.set(key, { kind, msg });
  const box = document.querySelector(`[data-hint-for="${CSS.escape(key)}"]`);
  if (box) box.innerHTML = `<div class="save-hint ${kind}" role="status">${escapeHtml(msg)}</div>`;
  if (ttl) setTimeout(() => {
    const cur = state.rowHints.get(key);
    if (cur && cur.msg === msg) {
      state.rowHints.delete(key);
      const b = document.querySelector(`[data-hint-for="${CSS.escape(key)}"]`);
      if (b) b.innerHTML = "";
    }
  }, ttl);
}

async function changeOrderState(sel) {
  const id = sel.dataset.id, field = sel.dataset.field, value = sel.value;
  const order = state.orders.find(o => String(o.id) === String(id));
  if (!order) return;
  const prev = field === "payment_status" ? payOf(order) : fulOf(order);
  if (prev === value) return;
  if (stateInFlight.has(id)) { sel.value = prev; showToast("Salvataggio in corso, attendi un attimo.", "error"); return; }

  stateInFlight.add(id);
  const row = sel.closest("tr");
  const selects = row ? row.querySelectorAll(".order-state-select") : [sel];
  selects.forEach(s => (s.disabled = true));
  setRowHint(id, "saving", "Salvataggio…");
  try {
    const updated = await OrdersAPI.setState(id, { [field]: value });
    if (!updated) throw new Error("Nessuna risposta dal database.");
    state.rowHints.delete(String(id));
    applyOrderUpdate(updated);
    setRowHint(id, "ok", "✓ Salvato", 2500);
    const what = field === "payment_status" ? PAY_LABELS[value] : fulLabel(value, order.delivery_method);
    showToast(`Ordine #${orderNum(order)}: ${what}`);
    if (state.currentView === "attivo" && typeof loadIncomes === "function") loadIncomes();
  } catch (err) {
    sel.value = prev; // il database non è cambiato: il menu torna com'era
    setRowHint(id, "error", "Non salvato: " + err.message);
    showToast(`Ordine #${orderNum(order)} non aggiornato: ${err.message}`, "error");
    selects.forEach(s => (s.disabled = false));
  } finally {
    stateInFlight.delete(id);
    document.querySelectorAll(`select.order-state-select[data-id="${CSS.escape(String(id))}"]`).forEach(s => (s.disabled = false));
  }
}

// Usato da Panoramica / messaggi di spedizione
async function setOrderStates(ids, changes) {
  let ok = 0;
  for (const id of ids) {
    try {
      applyOrderUpdate(await OrdersAPI.setState(id, changes));
      ok++;
    } catch (err) {
      showToast(`Ordine ${id} non aggiornato: ${err.message}`, "error");
    }
  }
  return ok;
}

// ---------------------------------------------------------------------------
// Finestre: nuovo / modifica ordine
// ---------------------------------------------------------------------------
function newRequestId() {
  return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : "r" + Date.now() + Math.random().toString(16).slice(2);
}

async function ensureConfig() {
  if (state.config && Object.keys(state.config).length) return state.config;
  try {
    state.config = SB() ? (await window.TavolaraSupabase.getConfig()) || {} : ((await apiRequest("/api/admin/config")).config || {});
  } catch (_) { /* resta vuota: prezzi inseribili a mano */ }
  return state.config || {};
}

function cfgNum(cfg, key, dflt = 0) {
  const v = parseFloat(String(cfg[key] ?? "").replace(",", "."));
  return Number.isFinite(v) ? v : dflt;
}

function itemRowHtml(it = {}) {
  const code = orderColorCode(it);
  const size = it.size ? orderSize(it) : "M";
  return `<div class="oi-row" data-item>
    <select class="apple-input" data-k="color_code" aria-label="Colore"><option value="navy" ${code === "navy" ? "selected" : ""}>Blu navy</option><option value="white" ${code === "white" ? "selected" : ""}>Bianca</option></select>
    <select class="apple-input" data-k="size" aria-label="Taglia">${SIZES_ORDER.map(s => `<option ${s === size ? "selected" : ""}>${s}</option>`).join("")}</select>
    <input class="apple-input" data-k="quantity" type="number" min="1" max="99" step="1" value="${it.quantity || 1}" aria-label="Quantità">
    <input class="apple-input" data-k="unit_price" type="number" min="0" step="0.01" value="${it.unit_price !== undefined && it.unit_price !== null ? Number(it.unit_price) : ""}" placeholder="Prezzo €" aria-label="Prezzo unitario">
    <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" data-act="rm-item" aria-label="Rimuovi articolo">✕</button>
  </div>`;
}

async function openOrderDialog(order = null) {
  const cfg = await ensureConfig();
  const isNew = !order;
  const o = order || { delivery_method: "locker", payment_method: "bonifico", payment_status: "da_pagare", fulfillment_status: "in_preparazione", created_at: new Date().toISOString() };
  const requestId = newRequestId(); // stesso id finché la finestra è aperta: il doppio clic non duplica
  const defaultPrice = cfgNum(cfg, "shirt_price", 0);

  let dlg = document.getElementById("order-dialog");
  if (dlg) dlg.remove();
  dlg = document.createElement("dialog");
  dlg.id = "order-dialog";
  dlg.className = "order-dialog";
  document.body.appendChild(dlg);

  const items = (o.items && o.items.length) ? o.items : [{ quantity: 1, unit_price: defaultPrice || "" }];
  const fieldHtml = (id, label, value, extra = "") => `<div class="of"><label for="${id}">${label}</label><input class="apple-input" id="${id}" value="${escapeHtml(value ?? "")}" ${extra}><div class="field-err" data-err="${id}" aria-live="polite"></div></div>`;
  const legacyNote = !isNew && orderFlags(o).length ? `<div class="order-flag block">⚠ ${escapeHtml(orderFlags(o).join(" "))}</div>` : "";

  dlg.innerHTML = `
    <form id="order-form" novalidate>
      <h3>${isNew ? "Nuovo ordine" : `Ordine #${escapeHtml(orderNum(o))}`}</h3>
      ${isNew ? "" : `<p class="dlg-sub">Identificativo interno stabile: ${escapeHtml(orderNum(o))} · ${o.source === "manuale" ? "inserito a mano" : o.source === "importazione" ? "importato" : "dal sito"}</p>`}
      ${legacyNote}
      <div class="of-grid">
        ${fieldHtml("of-date", "Data", String(o.created_at || "").slice(0, 10), 'type="date"')}
        ${fieldHtml("of-first", "Nome *", o.customer_first_name)}
        ${fieldHtml("of-last", "Cognome *", o.customer_last_name)}
        ${fieldHtml("of-email", "Email *", o.customer_email, 'type="email" inputmode="email" autocomplete="off"')}
        ${fieldHtml("of-phone", "Telefono *", o.customer_phone, 'type="tel" inputmode="tel" autocomplete="off"')}
      </div>

      <h4>Articoli</h4>
      <div id="of-items">${items.map(itemRowHtml).join("")}</div>
      <div class="field-err" data-err="items" aria-live="polite"></div>
      <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" id="of-add-item">+ Aggiungi articolo</button>

      <h4>Consegna</h4>
      <div class="of-grid">
        <div class="of"><label for="of-method">Modalità *</label>
          <select class="apple-input" id="of-method">${Object.entries(DELIVERY_NAMES).map(([v, l]) => `<option value="${v}" ${o.delivery_method === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        ${fieldHtml("of-ship", "Costo spedizione (€)", o.shipping_cost ?? "", 'type="number" min="0" step="0.01"')}
      </div>
      <div id="of-ship-fields" class="of-grid">
        ${fieldHtml("of-locker", "Locker / punto di ritiro", o.locker_name)}
        ${fieldHtml("of-address", "Indirizzo", o.delivery_address)}
        ${fieldHtml("of-zip", "CAP", o.delivery_zip, 'maxlength="5" inputmode="numeric"')}
        ${fieldHtml("of-city", "Città", o.delivery_city)}
        ${fieldHtml("of-prov", "Provincia", o.delivery_province, 'maxlength="2"')}
      </div>
      <div id="of-hand-fields" class="of-grid">
        ${fieldHtml("of-hand-loc", "Luogo della consegna", o.hand_location)}
        ${fieldHtml("of-hand-pref", "Modalità / note per la consegna", o.hand_preferences)}
      </div>

      <h4>Pagamento e stato</h4>
      <div class="of-grid">
        ${fieldHtml("of-disc", "Sconto (€)", o.discount_amount || "", 'type="number" min="0" step="0.01"')}
        ${fieldHtml("of-disc-code", "Codice sconto", o.discount_code)}
        <div class="of"><label for="of-paymethod">Metodo di pagamento</label>
          <select class="apple-input" id="of-paymethod"><option value="bonifico" ${o.payment_method !== "contanti" ? "selected" : ""}>Bonifico</option><option value="contanti" ${o.payment_method === "contanti" ? "selected" : ""}>Contanti</option></select></div>
        <div class="of"><label for="of-paystat">Pagamento</label>
          <select class="apple-input" id="of-paystat">${Object.entries(PAY_LABELS).map(([v, l]) => `<option value="${v}" ${payOf(o) === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="of"><label for="of-fulstat">Preparazione e consegna</label>
          <select class="apple-input" id="of-fulstat"></select></div>
      </div>
      <div class="of"><label for="of-notes">Note interne</label><textarea class="apple-input" id="of-notes" rows="2">${escapeHtml(o.admin_notes || "")}</textarea></div>

      <div class="of-total" aria-live="polite"><span>Totale</span><strong id="of-total">0,00 €</strong></div>
      <div class="field-err form-err" id="of-form-err" role="alert"></div>
      <div class="of-actions">
        <button type="button" class="apple-btn apple-btn-secondary" data-act="cancel">Annulla</button>
        <button type="submit" class="apple-btn apple-btn-primary" id="of-save">${isNew ? "Crea ordine" : "Salva modifiche"}</button>
      </div>
    </form>`;

  const $ = id => dlg.querySelector("#" + id);
  const itemsBox = $("of-items");
  let shipTouched = !isNew && o.shipping_cost !== null && o.shipping_cost !== undefined;

  const readItems = () => [...itemsBox.querySelectorAll("[data-item]")].map(r => {
    const g = k => r.querySelector(`[data-k="${k}"]`).value;
    return { color_code: g("color_code"), size: g("size"), quantity: parseInt(g("quantity"), 10) || 0, unit_price: g("unit_price") === "" ? defaultPrice : parseFloat(g("unit_price")) };
  });

  // Modalità di consegna → campi, obbligatorietà, costo e totale coerenti
  function syncMethod() {
    const m = $("of-method").value;
    const hand = m === "hand";
    $("of-ship-fields").hidden = hand;
    $("of-hand-fields").hidden = !hand;
    const ship = $("of-ship");
    if (hand) { ship.value = "0"; ship.readOnly = true; }
    else {
      ship.readOnly = false;
      if (!shipTouched || ship.value === "") ship.value = cfgNum(cfg, "shipping_" + m, 0).toFixed(2);
    }
    const fs = $("of-fulstat"), cur = fs.value || fulOf(o);
    fs.innerHTML = ["in_preparazione", "consegnato"].map(v => `<option value="${v}" ${v === cur ? "selected" : ""}>${fulLabel(v, m)}</option>`).join("");
    recalc();
  }
  function recalc() {
    const sub = readItems().reduce((s, i) => s + i.quantity * (Number.isFinite(i.unit_price) ? i.unit_price : 0), 0);
    const ship = $("of-method").value === "hand" ? 0 : (parseFloat($("of-ship").value) || 0);
    const disc = Math.min(Math.max(0, parseFloat($("of-disc").value) || 0), sub);
    $("of-total").textContent = formatEuro(Math.max(0, sub + ship - disc));
  }
  const clearErrors = () => dlg.querySelectorAll(".field-err").forEach(e => (e.textContent = ""));
  const showErr = (key, msg) => { const e = dlg.querySelector(`[data-err="${key}"]`); if (e) e.textContent = msg; };

  $("of-method").onchange = syncMethod;
  $("of-ship").oninput = () => { shipTouched = true; recalc(); };
  $("of-disc").oninput = recalc;
  itemsBox.addEventListener("input", recalc);
  itemsBox.addEventListener("click", e => {
    const rm = e.target.closest('[data-act="rm-item"]');
    if (rm && itemsBox.querySelectorAll("[data-item]").length > 1) { rm.closest("[data-item]").remove(); recalc(); }
  });
  $("of-add-item").onclick = () => { itemsBox.insertAdjacentHTML("beforeend", itemRowHtml({ quantity: 1, unit_price: defaultPrice || "" })); recalc(); };
  dlg.querySelector('[data-act="cancel"]').onclick = () => dlg.close();
  dlg.addEventListener("close", () => dlg.remove());
  syncMethod();

  const form = $("order-form");
  const saveBtn = $("of-save");
  form.onsubmit = async ev => {
    ev.preventDefault();
    if (saveBtn.disabled) return; // doppio clic
    clearErrors();
    const method = $("of-method").value;
    const legacy = o.source === "importazione" || String(o.order_number || "").startsWith("EXCEL-");
    const email = $("of-email").value.trim(), phone = $("of-phone").value.trim();
    let bad = null;
    const fail = (key, msg) => { showErr(key, msg); if (!bad) bad = key; };
    if (!$("of-first").value.trim()) fail("of-first", "Inserisci il nome.");
    if (!$("of-last").value.trim()) fail("of-last", "Inserisci il cognome.");
    if (!(legacy && !email && !(o.customer_email || "")) && !validEmail(email)) fail("of-email", email ? "Email non valida." : "L'email è obbligatoria.");
    if (!(legacy && !phone && !(o.customer_phone || "")) && !validPhone(phone)) fail("of-phone", phone ? "Telefono non valido (almeno 6 cifre)." : "Il telefono è obbligatorio.");
    const its = readItems();
    if (!its.length || its.some(i => i.quantity < 1 || !(i.unit_price >= 0))) fail("items", "Controlla quantità e prezzo di ogni articolo.");
    if ($("of-zip").value.trim() && !/^\d{5}$/.test($("of-zip").value.trim())) fail("of-zip", "Il CAP ha 5 cifre.");
    if (method !== "hand" && !(parseFloat($("of-ship").value) >= 0)) fail("of-ship", "Costo di spedizione non valido.");
    if (bad) { const f = dlg.querySelector(`#${bad}`) || dlg.querySelector('[data-item]'); if (f) f.focus(); return; }

    const hand = method === "hand";
    const payload = {
      id: order ? order.id : null,
      created_at: $("of-date").value || null,
      customer_first_name: $("of-first").value.trim(), customer_last_name: $("of-last").value.trim(),
      customer_email: email, customer_phone: phone,
      delivery_method: method,
      shipping_cost: hand ? 0 : parseFloat($("of-ship").value) || 0,
      locker_name: hand ? "" : $("of-locker").value, delivery_address: hand ? "" : $("of-address").value,
      delivery_zip: hand ? "" : $("of-zip").value, delivery_city: hand ? "" : $("of-city").value,
      delivery_province: hand ? "" : $("of-prov").value.toUpperCase(),
      hand_location: hand ? $("of-hand-loc").value : "", hand_preferences: hand ? $("of-hand-pref").value : "",
      discount_amount: parseFloat($("of-disc").value) || 0, discount_code: $("of-disc-code").value,
      payment_method: $("of-paymethod").value, payment_status: $("of-paystat").value, fulfillment_status: $("of-fulstat").value,
      admin_notes: $("of-notes").value
    };
    saveBtn.disabled = true;
    saveBtn.textContent = "Salvataggio…";
    try {
      const saved = await OrdersAPI.save(payload, its, isNew ? requestId : null);
      if (!saved) throw new Error("Nessuna risposta dal database.");
      dlg.close();
      applyOrderUpdate(saved);
      showToast(isNew ? `Ordine #${orderNum(saved)} creato` : `Ordine #${orderNum(saved)} salvato`);
      if (state.currentView === "attivo" && typeof loadIncomes === "function") loadIncomes();
    } catch (err) {
      const msg = err.message || "Errore sconosciuto";
      const map = [[/email/i, "of-email"], [/telefono/i, "of-phone"], [/nome|cognome/i, "of-first"], [/articol|quantit|variante|prezzo/i, "items"]];
      const hit = map.find(([rx]) => rx.test(msg));
      if (hit) showErr(hit[1], msg); else showErr("of-form-err", "Non salvato: " + msg);
      document.getElementById("of-form-err").textContent = "Non salvato: " + msg; // i dati inseriti restano nel modulo
      saveBtn.disabled = false;
      saveBtn.textContent = isNew ? "Crea ordine" : "Salva modifiche";
    }
  };
  dlg.showModal();
  if (isNew) $("of-first").focus();
}

// ---------------------------------------------------------------------------
// Eliminazione con conferma esplicita
// ---------------------------------------------------------------------------
function openDeleteOrderDialog(o) {
  if (!o) return;
  let dlg = document.getElementById("delete-order-dialog");
  if (dlg) dlg.remove();
  dlg = document.createElement("dialog");
  dlg.id = "delete-order-dialog";
  dlg.className = "order-dialog small";
  document.body.appendChild(dlg);
  dlg.innerHTML = `
    <h3>Eliminare questo ordine?</h3>
    <div class="del-card">
      <strong>#${escapeHtml(orderNum(o))}</strong> · ${escapeHtml(orderCustomerName(o))}<br>
      ${escapeHtml(orderItemsShort(o))} · <strong>${formatEuro(o.total_amount)}</strong><br>
      <span class="dlg-sub">${escapeHtml(PAY_LABELS[payOf(o)])} · ${escapeHtml(fulLabel(fulOf(o), o.delivery_method))}${o.shipping_group ? ` · gruppo “${escapeHtml(o.shipping_group)}”` : ""}</span>
    </div>
    <p class="dlg-sub">Vengono eliminati anche l'incasso collegato e l'ordine dal suo gruppo; Panoramica e totali si aggiornano. L'operazione non si può annullare (resta traccia nel registro attività).</p>
    <div class="field-err form-err" id="del-err" role="alert"></div>
    <div class="of-actions">
      <button type="button" class="apple-btn apple-btn-secondary" data-act="cancel">Annulla</button>
      <button type="button" class="apple-btn apple-btn-danger" id="del-confirm">Elimina definitivamente</button>
    </div>`;
  const btn = dlg.querySelector("#del-confirm");
  dlg.querySelector('[data-act="cancel"]').onclick = () => dlg.close();
  dlg.addEventListener("close", () => dlg.remove());
  btn.onclick = async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "Eliminazione…";
    try {
      await OrdersAPI.remove(o.id);
      dlg.close();
      applyOrderUpdate(null, { removedId: o.id });
      showToast(`Ordine #${orderNum(o)} eliminato`);
      if (state.currentView === "attivo" && typeof loadIncomes === "function") loadIncomes();
    } catch (err) {
      dlg.querySelector("#del-err").textContent = "Non eliminato: " + err.message;
      btn.disabled = false;
      btn.textContent = "Elimina definitivamente";
    }
  };
  dlg.showModal();
}

// ---------------------------------------------------------------------------
// Collegamenti dalla pagina (pulsante "Nuovo ordine", link ?order=ID dalle notifiche)
// ---------------------------------------------------------------------------
function initOrdersUi() {
  document.getElementById("btn-new-order")?.addEventListener("click", () => openOrderDialog(null));
}

async function openOrderFromUrl() {
  const id = new URLSearchParams(window.location.search).get("order");
  if (!id) return;
  switchView("orders");
  await loadOrders();
  const o = state.orders.find(x => String(x.id) === String(id));
  if (o) openOrderDialog(o);
  else showToast("Ordine della notifica non trovato (forse eliminato).", "error");
  history.replaceState(null, "", window.location.pathname);
}

// Recupera le notifiche rimaste indietro quando un socio apre il gestionale
async function flushOrderNotifications() {
  try { await apiRequest("/api/admin/notifications/flush", "POST", {}); } catch (_) { /* non bloccante */ }
}
