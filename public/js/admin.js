/**
 * TAVOLARA WEAR — GESTIONALE FINANZIARIO & DASHBOARD
 * Core Engine & Interactive UI (Apple Glass Design)
 */

// ---------------------------------------------------------------------------
// 1. STATE MANAGEMENT
// ---------------------------------------------------------------------------
const state = {
  token: localStorage.getItem("tavolara_admin_token") || "",
  authenticated: false,
  currentView: "overview",
  
  // Date filter
  period: "all",
  customStartDate: "",
  customEndDate: "",
  
  // Data caches
  overviewData: null,
  incomes: [],
  incomesSummary: {},
  incomeStatusFilter: "all",
  incomeSearchQuery: "",
  
  expenses: [],
  expensesSummary: {},
  expenseCategoryTab: "all",
  expenseSearchQuery: "",
  
  insightsData: null,
  insightsColorFilter: "all",
  insightsSizeFilter: "all",
  
  orders: [],
  ordersStatusFilter: "all",
  ordersSearchQuery: "",
  
  variants: [],
  config: {},
  sociRatio: 50,
  sociData: null,
  sociOrdersSearch: "",
  sociOrdersStatus: "all"
};

// Supabase è l'unica fonte dei dati quando è configurato (sempre in produzione).
// Il backend /api/admin/* serve solo per lo sviluppo locale senza Supabase e per Excel.
const SB = () => Boolean(window.TavolaraSupabase && window.TavolaraSupabase.isConfigured());

// Grafici leggibili sul tema scuro
if (window.Chart) {
  Chart.defaults.color = "#AAB3BF";
  Chart.defaults.borderColor = "rgba(255,255,255,0.10)";
  Chart.defaults.font.family = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif';
}

// Global chart references
const charts = {
  cashflow: null,
  balance: null,
  expensesCat: null,
  sales: null,
  expensesTrend: null,
  insightsColor: null,
  insightsSize: null,
  sociDonut: null,
  sociTimeline: null
};

// ---------------------------------------------------------------------------
// CLAUDE EDITORIAL CHART.JS CONFIGURATION
// ---------------------------------------------------------------------------
if (window.Chart) {
  Chart.defaults.font.family = '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  Chart.defaults.font.size = 11.5;
  Chart.defaults.color = '#AAB3BF';
  Chart.defaults.borderColor = 'rgba(255,255,255,0.10)';
  
  if (Chart.defaults.plugins) {
    if (Chart.defaults.plugins.legend) {
      Chart.defaults.plugins.legend.labels.usePointStyle = true;
      Chart.defaults.plugins.legend.labels.boxWidth = 7;
      Chart.defaults.plugins.legend.labels.padding = 16;
      Chart.defaults.plugins.legend.labels.font = { size: 11.5, weight: '500' };
      Chart.defaults.plugins.legend.labels.color = '#AAB3BF';
    }
    if (Chart.defaults.plugins.tooltip) {
      Chart.defaults.plugins.tooltip.backgroundColor = '#F7F8FA';
      Chart.defaults.plugins.tooltip.titleColor = '#FFFFFF';
      Chart.defaults.plugins.tooltip.bodyColor = 'rgba(255,255,255,0.10)';
      Chart.defaults.plugins.tooltip.titleFont = { size: 12, weight: '600' };
      Chart.defaults.plugins.tooltip.bodyFont = { size: 12, weight: '400' };
      Chart.defaults.plugins.tooltip.padding = 10;
      Chart.defaults.plugins.tooltip.cornerRadius = 6;
      Chart.defaults.plugins.tooltip.boxPadding = 5;
      Chart.defaults.plugins.tooltip.usePointStyle = true;
      Chart.defaults.plugins.tooltip.borderWidth = 1;
      Chart.defaults.plugins.tooltip.borderColor = 'rgba(255, 255, 255, 0.1)';
    }
  }
}

// ---------------------------------------------------------------------------
// 2. UTILITY & FORMATTING HELPERS
// ---------------------------------------------------------------------------
function formatEuro(amount) {
  // 1.573 € oppure 1.537,50 € (l'italiano di Intl non mette il punto sotto le 10.000)
  const n = Number(amount);
  if (amount === undefined || amount === null || isNaN(n)) return "0 €";
  const neg = n < 0;
  const [int, dec] = Math.abs(n).toFixed(2).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "−" : ""}${grouped}${dec === "00" ? "" : "," + dec} €`;
}

function formatDate(dateStr) {
  if (!dateStr) return "—";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString("it-IT", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric"
    });
  } catch (e) {
    return dateStr;
  }
}

/**
 * Normalizes any date string (ISO, YYYY-MM-DD, DD/MM/YYYY, or timestamp) to a numeric Unix epoch millisecond timestamp for strict descending sorting.
 */
function normalizeDateToTimestamp(val) {
  if (!val) return 0;
  if (typeof val === "number") return val;
  const str = String(val).trim();
  if (!str) return 0;

  // Handle Italian formats like DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  const itMatch = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})(.*)$/);
  if (itMatch) {
    const day = itMatch[1].padStart(2, "0");
    const month = itMatch[2].padStart(2, "0");
    const year = itMatch[3];
    const rest = (itMatch[4] || "").trim();
    const timePart = rest.includes(":") ? (rest.startsWith("T") ? rest : "T" + rest) : "T00:00:00";
    const t = new Date(`${year}-${month}-${day}${timePart}`).getTime();
    if (!isNaN(t)) return t;
  }

  // Handle ISO or standard formats (e.g. 2026-11-15 21:51:01 or 2026-11-15T21:51:01)
  const cleanIso = str.includes(" ") ? str.replace(" ", "T") : str;
  const t = new Date(cleanIso).getTime();
  if (!isNaN(t)) return t;

  return 0;
}

/**
 * Sorts incomes array so new orders and recent transactions arrive at the top:
 * 1. Date DESC (today / latest date on top)
 * 2. created_at timestamp DESC
 * 3. id DESC
 * 4. extracted numeric reference DESC
 */
function sortIncomesByDateDesc(incomes) {
  return (incomes || []).slice().sort((a, b) => {
    const timeA = normalizeDateToTimestamp(a.date || a.created_at);
    const timeB = normalizeDateToTimestamp(b.date || b.created_at);
    if (timeB !== timeA) return timeB - timeA;

    const createA = normalizeDateToTimestamp(a.created_at);
    const createB = normalizeDateToTimestamp(b.created_at);
    if (createB !== createA) return createB - createA;

    const idA = Number(a.id) || 0;
    const idB = Number(b.id) || 0;
    if (idB !== idA) return idB - idA;

    const refA = parseInt(String(a.order_reference || a.reference || a.description || "").replace(/\D/g, ""), 10) || 0;
    const refB = parseInt(String(b.order_reference || b.reference || b.description || "").replace(/\D/g, ""), 10) || 0;
    return refB - refA;
  });
}

/**
 * Sorts orders array so new orders arrive at the top:
 * 1. Date / created_at DESC (today / latest date on top)
 * 2. id DESC
 * 3. extracted order number DESC
 */
function sortOrdersByDateDesc(orders) {
  return (orders || []).slice().sort((a, b) => {
    const timeA = normalizeDateToTimestamp(a.created_at || a.date);
    const timeB = normalizeDateToTimestamp(b.created_at || b.date);
    if (timeB !== timeA) return timeB - timeA;

    const idA = Number(a.id) || 0;
    const idB = Number(b.id) || 0;
    if (idB !== idA) return idB - idA;

    const numA = parseInt(String(a.order_number || "").replace(/\D/g, ""), 10) || 0;
    const numB = parseInt(String(b.order_number || "").replace(/\D/g, ""), 10) || 0;
    return numB - numA;
  });
}

function showToast(message, type = "success") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  
  const toast = document.createElement("div");
  toast.className = `apple-toast ${type}`;
  toast.innerHTML = `
    <span>${type === "success" ? "✓" : "⚠️"}</span>
    <span>${message}</span>
  `;
  container.appendChild(toast);
  
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transition = "opacity 0.3s ease";
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// ---------------------------------------------------------------------------
// 3. API COMMUNICATION LAYER
// ---------------------------------------------------------------------------
async function apiRequest(path, method = "GET", data = null) {
  const headers = {
    "Content-Type": "application/json"
  };
  if (SB()) {
    // Token sempre fresco di Supabase Auth (si rinnova da solo)
    state.token = (await window.TavolaraSupabase.getAccessToken()) || "";
  }
  if (state.token) {
    headers["Authorization"] = `Bearer ${state.token}`;
  }

  const options = {
    method,
    headers
  };
  if (data && (method === "POST" || method === "PUT" || method === "PATCH")) {
    options.body = JSON.stringify(data);
  }

  try {
    const res = await fetch(path, options);
    if (res.status === 401) {
      handleUnauthorized();
      throw new Error("Sessione scaduta o non autorizzata.");
    }
    const json = await res.json();
    if (!res.ok || json.error) {
      throw new Error(json.message || `Errore HTTP ${res.status}`);
    }
    return json;
  } catch (err) {
    console.error(`API Error on ${method} ${path}:`, err);
    throw err;
  }
}

function handleUnauthorized() {
  state.authenticated = false;
  state.token = "";
  localStorage.removeItem("tavolara_admin_token");
  document.getElementById("login-overlay").style.display = "flex";
  document.getElementById("admin-app").style.display = "none";
}

// ---------------------------------------------------------------------------
// 4. AUTHENTICATION (PERMANENT APP SESSION)
// ---------------------------------------------------------------------------
function showApp() {
  state.authenticated = true;
  document.getElementById("login-overlay").style.display = "none";
  document.getElementById("admin-app").style.display = "flex";
  renderCurrentUser();
}

function renderCurrentUser() {
  const el = document.getElementById("current-user-label");
  const name = state.currentUser ? (state.currentUser.full_name || state.currentUser.email) : "";
  if (el) el.textContent = name;
  const ini = document.getElementById("current-user-initials");
  if (ini && name) ini.textContent = initials(name);
}

async function checkAuth() {
  if (window.TavolaraSupabase) await window.TavolaraSupabase.init();

  // Produzione: sessione personale di Supabase Auth (si rinnova da sola)
  if (SB()) {
    localStorage.removeItem("tavolara_admin_token"); // vecchio token permanente, non più valido
    const admin = await window.TavolaraSupabase.getCurrentAdmin().catch(() => null);
    if (!admin) {
      handleUnauthorized();
      return;
    }
    state.currentUser = admin;
    showApp();
    loadInitialData();
    window.TavolaraSupabase.client.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") handleUnauthorized();
    });
    return;
  }

  // Sviluppo locale senza Supabase: sessione con scadenza dal server
  const savedToken = localStorage.getItem("tavolara_admin_token");
  if (!savedToken) {
    handleUnauthorized();
    return;
  }
  state.token = savedToken;
  try {
    await apiRequest("/api/admin/me");
    showApp();
    loadInitialData();
  } catch (err) {
    handleUnauthorized();
  }
}

async function login(email, password) {
  const errBox = document.getElementById("login-error");
  errBox.style.display = "none";
  try {
    if (SB()) {
      if (!email) throw new Error("Inserisci la tua email.");
      await window.TavolaraSupabase.adminLogin(password, email);
      const admin = await window.TavolaraSupabase.getCurrentAdmin();
      if (!admin) {
        await window.TavolaraSupabase.adminLogout();
        throw new Error("Questo account non è abilitato al gestionale.");
      }
      state.currentUser = admin;
    } else {
      const res = await apiRequest("/api/admin/login", "POST", { password });
      state.token = res.token;
      localStorage.setItem("tavolara_admin_token", res.token);
    }
    showApp();
    showToast("Accesso eseguito con successo");
    loadInitialData();
  } catch (err) {
    const msg = err.message === "Invalid login credentials" ? "Email o password non corrette." : (err.message || "Accesso non riuscito.");
    errBox.textContent = msg;
    errBox.style.display = "block";
  }
}

async function logout() {
  if (SB()) {
    await window.TavolaraSupabase.adminLogout();
  } else {
    try { await apiRequest("/api/admin/logout", "POST"); } catch (e) {}
  }
  state.currentUser = null;
  handleUnauthorized();
  showToast("Disconnessione effettuata");
}

// ---------------------------------------------------------------------------
// 5. VIEW & TAB NAVIGATION & MOBILE DRAWER
// ---------------------------------------------------------------------------
function openMobileSidebar() {
  const sb = document.getElementById("sidebar");
  const bd = document.getElementById("sidebar-backdrop");
  if (sb) sb.classList.add("open");
  if (bd) {
    bd.style.display = "block";
    requestAnimationFrame(() => bd.classList.add("active"));
  }
}

function closeMobileSidebar() {
  const sb = document.getElementById("sidebar");
  const bd = document.getElementById("sidebar-backdrop");
  if (sb) sb.classList.remove("open");
  if (bd) {
    bd.classList.remove("active");
    setTimeout(() => {
      if (!bd.classList.contains("active")) {
        bd.style.display = "none";
      }
    }, 250);
  }
}

function toggleMobileSidebar() {
  const sb = document.getElementById("sidebar");
  if (sb?.classList.contains("open")) {
    closeMobileSidebar();
  } else {
    openMobileSidebar();
  }
}

function switchView(viewName) {
  state.currentView = viewName;

  // Update sidebar links
  document.querySelectorAll(".sidebar-link").forEach(link => {
    if (link.dataset.view === viewName) {
      link.classList.add("active");
    } else {
      link.classList.remove("active");
    }
  });

  // Update mobile bottom nav buttons
  document.querySelectorAll(".mobile-nav-btn[data-view]").forEach(btn => {
    if (btn.dataset.view === viewName) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
  });

  // Auto-close mobile drawer
  closeMobileSidebar();

  // Update view sections
  document.querySelectorAll(".view-section").forEach(sec => {
    sec.classList.remove("active");
  });
  const activeSec = document.getElementById(`view-${viewName}`);
  if (activeSec) activeSec.classList.add("active");

  // Update top header titles
  const titles = {
    overview: { title: "Panoramica", sub: "" },
    soci: { title: "Soci", sub: "" },
    attivo: { title: "Incassi", sub: "" },
    passivo: { title: "Spese", sub: "" },
    insights: { title: "Taglie e colori", sub: "" },
    orders: { title: "Ordini", sub: "" },
    config: { title: "Impostazioni", sub: "" }
  };
  const t = titles[viewName] || titles.overview;
  document.getElementById("page-title").textContent = t.title;
  const pageSub = document.getElementById("page-subtitle");
  if (pageSub) pageSub.textContent = "";

  // Refresh data for the newly selected view
  refreshCurrentView();
}

function refreshCurrentView() {
  switch (state.currentView) {
    case "overview":
      loadOverview();
      break;
    case "soci":
      loadSociProfit();
      break;
    case "attivo":
      loadIncomes();
      break;
    case "passivo":
      loadExpenses();
      break;
    case "insights":
      loadInsights();
      break;
    case "orders":
      loadOrders();
      break;
    case "config":
      loadConfig();
      break;
  }
}

function setTimePeriod(period, customStart = null, customEnd = null) {
  state.period = period;
  state.customStartDate = customStart || "";
  state.customEndDate = customEnd || "";

  document.querySelectorAll("#time-filter-control .segment-item").forEach(btn => {
    if (btn.dataset.period === period) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
  });

  const customBox = document.getElementById("custom-date-box");
  if (period === "custom") {
    customBox.classList.add("visible");
  } else {
    customBox.classList.remove("visible");
    refreshCurrentView();
  }
}

function computeDateRange(period, customStart = null, customEnd = null) {
  let startDate = null;
  let endDate = null;
  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);

  if (period === "today") {
    startDate = todayStr;
    endDate = todayStr;
  } else if (period === "week") {
    const d = new Date(today);
    d.setDate(d.getDate() - 6);
    startDate = d.toISOString().slice(0, 10);
    endDate = todayStr;
  } else if (period === "month") {
    startDate = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-01";
    endDate = todayStr;
  } else if (period === "quarter") {
    const qMonth = Math.floor(today.getMonth() / 3) * 3 + 1;
    startDate = today.getFullYear() + "-" + String(qMonth).padStart(2, "0") + "-01";
    endDate = todayStr;
  } else if (period === "year") {
    startDate = today.getFullYear() + "-01-01";
    endDate = todayStr;
  } else if (period === "custom") {
    startDate = customStart || null;
    endDate = customEnd || null;
  }
  return { startDate, endDate };
}

// ---------------------------------------------------------------------------
// 6. OVERVIEW SECTION (DASHBOARD PRINCIPALE)
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// PANORAMICA (Ardesia): soldi, ordini da gestire, taglie, attività
// ---------------------------------------------------------------------------
const ORDER_DONE_STATUSES = ["Spedito / Consegnato", "Annullato"];
const SIZES_ORDER = ["S", "M", "L", "XL", "XXL", "3XL"];
state.selectedTodo = new Set();
state.newOrderIds = new Set();

function isPaid(o) { return o.payment_status === "pagato"; }
function isCancelled(o) { return o.status === "Annullato"; }
function needsShipping(o) { return isPaid(o) && !ORDER_DONE_STATUSES.includes(o.status); }
function orderItems(o) { return o.items || o.order_items || []; }
function orderColorCode(i) { return (i.color_code === "white" || String(i.color || "").toLowerCase().startsWith("bianc")) ? "white" : "navy"; }
function orderSize(i) { let s = String(i.size || "M").toUpperCase(); if (s === "XXXL") s = "3XL"; if (s === "2XL") s = "XXL"; return s; }
function initials(name) {
  return String(name || "?").trim().split(/\s+/).slice(0, 2).map(w => w[0] || "").join("").toUpperCase() || "?";
}
function daysAgoLabel(dateStr) {
  const d = new Date(dateStr);
  if (isNaN(d)) return "";
  const diff = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (diff <= 0) {
    const mins = Math.floor((Date.now() - d.getTime()) / 60000);
    if (mins < 2) return "adesso";
    if (mins < 60) return `${mins} min fa`;
    return "oggi";
  }
  if (diff === 1) return "ieri";
  return `${diff} giorni`;
}
function itemsSummary(o) {
  const items = orderItems(o);
  if (!items.length) return "";
  const qty = items.reduce((n, i) => n + (parseInt(i.quantity, 10) || 0), 0);
  const colors = [...new Set(items.map(i => orderColorCode(i) === "white" ? "Bianca" : "Blu"))].join(" · ");
  const sizes = [...new Set(items.map(orderSize))].join("·");
  const where = o.delivery_method === "locker" ? " · locker" : (o.delivery_method === "home" ? " · a casa" : " · a mano");
  return `${qty} × ${colors} ${sizes}${where}`;
}
function inPeriod(dateStr) {
  const { startDate, endDate } = computeDateRange(state.period, state.customStartDate, state.customEndDate);
  const d = String(dateStr || "").slice(0, 10);
  if (startDate && d < startDate) return false;
  if (endDate && d > endDate) return false;
  return true;
}

async function loadOverview() {
  try {
    let orders = [], expenses = [];
    if (SB()) {
      const [o, e] = await Promise.all([
        window.TavolaraSupabase.getOrders(),
        window.TavolaraSupabase.getExpenses({})
      ]);
      orders = o?.orders || [];
      expenses = e?.expenses || [];
    } else {
      orders = (await apiRequest("/api/admin/orders"))?.orders || [];
      expenses = (await apiRequest("/api/admin/expenses?period=all"))?.expenses || [];
    }
    state.orders = orders;
    const active = orders.filter(o => !isCancelled(o) && inPeriod(o.created_at));
    const exp = expenses.filter(e => inPeriod(e.date));

    const total = active.reduce((s, o) => s + (parseFloat(o.total_amount) || 0), 0);
    const paidOrders = active.filter(isPaid);
    const paid = paidOrders.reduce((s, o) => s + (parseFloat(o.total_amount) || 0), 0);
    const due = total - paid;
    const dueCount = active.length - paidOrders.length;
    const toShip = active.filter(needsShipping);
    const costs = exp.reduce((s, e) => s + (parseFloat(e.amount) || 0), 0);
    const profit = total - costs;
    const ratio = (state.sociRatio || 50) / 100;
    const today = new Date().toISOString().slice(0, 10);
    const paidToday = paidOrders.filter(o => String(o.updated_at || "").slice(0, 10) === today).length;

    const set = (id, v) => { const el = document.getElementById(id); if (el) el.innerHTML = v; };
    set("ov2-due", formatEuro(due));
    set("ov2-due-hint", `${dueCount} ${dueCount === 1 ? "bonifico" : "bonifici"} in attesa · costi <b>${formatEuro(costs)}</b>`);
    const pg = document.getElementById("ov2-progress");
    if (pg) pg.style.width = total > 0 ? `${Math.max(paid > 0 ? 2 : 0, Math.round(paid / total * 100))}%` : "0";
    set("ov2-paid", formatEuro(paid));
    set("ov2-paid-hint", paidOrders.length ? `${paidOrders.length} ${paidOrders.length === 1 ? "ordine pagato" : "ordini pagati"}${paidToday ? ` · ${paidToday} oggi` : ""}` : "Nessun bonifico arrivato");
    set("ov2-ship", String(toShip.length));
    set("ov2-ship-hint", toShip.length === 1 ? "ordine pagato che aspetta" : "ordini pagati che aspettano");
    set("ov2-profit", formatEuro(profit));
    set("ov2-profit-hint", `${formatEuro(profit * ratio)} a testa`);

    const sb = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    sb("side-badge-orders", orders.filter(o => !isCancelled(o)).length);
    sb("side-badge-expenses", expenses.length);
    sb("side-badge-incomes", paidOrders.length);

    renderTodoList(active);
    renderOverviewMatrix(active);
    loadActivityFeed();
  } catch (err) {
    showToast("Errore caricamento Panoramica: " + err.message, "error");
  }
}

// Nell'Excel ogni maglietta è una riga: raggruppo le righe della stessa persona
// (stesso nome, telefono e giorno) in un unico ordine da gestire.
function groupTodo(orders) {
  const groups = new Map();
  orders.forEach(o => {
    const excel = String(o.order_number || "").startsWith("EXCEL-");
    const key = excel
      ? ["x", (o.customer_first_name || "").toLowerCase(), (o.customer_last_name || "").toLowerCase(), o.customer_phone || "", String(o.created_at).slice(0, 10), isPaid(o)].join("|")
      : `o|${o.id}`;
    if (!groups.has(key)) groups.set(key, { ...o, ids: [], items: [], total_amount: 0 });
    const g = groups.get(key);
    g.ids.push(String(o.id));
    g.items.push(...orderItems(o));
    g.total_amount = (parseFloat(g.total_amount) || 0) + (parseFloat(o.total_amount) || 0);
  });
  return [...groups.values()];
}

function renderTodoList(active) {
  const body = document.getElementById("ov2-todo");
  if (!body) return;
  const todo = groupTodo(active.filter(o => !isPaid(o) || needsShipping(o)))
    .sort((a, b) => {
      const na = state.newOrderIds.has(String(a.id)) ? 1 : 0, nb = state.newOrderIds.has(String(b.id)) ? 1 : 0;
      if (na !== nb) return nb - na;
      return new Date(b.created_at) - new Date(a.created_at);
    });
  const shown = todo.slice(0, 8);
  if (!shown.length) {
    body.innerHTML = `<tr><td class="ov-empty">Tutto in ordine: nessun pagamento da aspettare e niente da spedire.</td></tr>`;
    updateBulkBar();
    return;
  }
  body.innerHTML = shown.map(o => {
    const id = o.ids.join(",");
    const isNew = o.ids.some(x => state.newOrderIds.has(x));
    const fromSite = String(o.order_number || "").startsWith("TW-");
    const name = `${o.customer_first_name || ""} ${String(o.customer_last_name || "").slice(0, 1)}${o.customer_last_name ? "." : ""}`.trim() || "Cliente";
    const pill = isPaid(o) ? `<span class="pill good">Pagato · da spedire</span>` : `<span class="pill warn">Attesa bonifico</span>`;
    const checked = o.ids.every(x => state.selectedTodo.has(x)) ? "checked" : "";
    const box = isPaid(o) ? "" : `<input type="checkbox" class="ov2-check" data-id="${id}" ${checked} aria-label="Seleziona ${escapeHtml(name)}">`;
    return `<tr class="${isNew ? "is-new" : ""}" data-id="${id}" data-ids="${id}">
      <td class="ov-check">${box}</td>
      <td><div class="ov-who"><span class="ov-ava">${escapeHtml(initials(name))}</span><div style="min-width:0">
        <div class="ov-name">${escapeHtml(name)}${fromSite ? ' <span class="ov-sub" style="display:inline">· dal sito</span>' : ""}${isNew ? '<span class="ov-new-tag">Nuovo</span>' : ""}</div>
        <div class="ov-sub">${escapeHtml(itemsSummary(o))}</div></div></div></td>
      <td class="ov-num">${formatEuro(o.total_amount)}</td>
      <td>${pill}</td>
      <td class="ov-when">${escapeHtml(daysAgoLabel(o.created_at))}</td>
    </tr>`;
  }).join("") + (todo.length > shown.length ? `<tr><td colspan="5"><a class="ov-more" data-goto="orders">Altri ${todo.length - shown.length} ordini da gestire</a></td></tr>` : "");

  body.querySelectorAll(".ov2-check").forEach(cb => cb.addEventListener("change", () => {
    cb.dataset.id.split(",").forEach(x => cb.checked ? state.selectedTodo.add(x) : state.selectedTodo.delete(x));
    updateBulkBar();
  }));
  body.querySelectorAll("[data-goto]").forEach(a => a.addEventListener("click", () => switchView(a.dataset.goto)));
  updateBulkBar();
}

function updateBulkBar() {
  const n = document.querySelectorAll("#ov2-todo .ov2-check:checked").length;
  const lbl = document.getElementById("ov2-selected");
  const btn = document.getElementById("ov2-mark-paid");
  if (lbl) { lbl.hidden = n === 0; lbl.textContent = `${n} ${n === 1 ? "selezionato" : "selezionati"}`; }
  if (btn) btn.hidden = n === 0;
}

async function markSelectedPaid() {
  const ids = [...state.selectedTodo];
  if (!ids.length) return;
  const btn = document.getElementById("ov2-mark-paid");
  if (btn) { btn.disabled = true; btn.textContent = "Salvo…"; }
  let ok = 0;
  for (const id of ids) {
    try {
      if (SB()) await window.TavolaraSupabase.updateOrderStatus(id, "Ordine pagato");
      else await apiRequest(`/api/admin/orders/${id}/status`, "PATCH", { status: "Ordine pagato" });
      ok++;
    } catch (err) {
      showToast(`Ordine ${id} non aggiornato: ${err.message}`, "error");
    }
  }
  state.selectedTodo.clear();
  if (btn) { btn.disabled = false; btn.textContent = "Segna pagati"; }
  if (ok) showToast(ok === 1 ? "Ordine segnato come pagato" : `${ok} ordini segnati come pagati`);
  loadOverview();
}

function renderOverviewMatrix(active) {
  const box = document.getElementById("ov2-matrix");
  if (!box) return;
  const m = { navy: {}, white: {} };
  SIZES_ORDER.forEach(sz => { m.navy[sz] = 0; m.white[sz] = 0; });
  active.forEach(o => orderItems(o).forEach(i => {
    const c = orderColorCode(i), sz = orderSize(i);
    if (m[c][sz] === undefined) m[c][sz] = 0;
    m[c][sz] += parseInt(i.quantity, 10) || 0;
  }));
  const all = [...Object.values(m.navy), ...Object.values(m.white)];
  const max = Math.max(1, ...all);
  const heat = (v) => {
    if (!v) return `background: rgba(255,255,255,0.05); color: var(--text-3)`;
    const t = v / max;
    if (t > 0.85) return `background: rgba(125,180,255,0.85); color: #0E1A2E`;
    if (t > 0.55) return `background: rgba(125,180,255,0.45); color: #fff`;
    if (t > 0.3) return `background: rgba(255,255,255,0.20); color: #fff`;
    return `background: rgba(255,255,255,0.12); color: #fff`;
  };
  let html = `<div></div>${SIZES_ORDER.map(s => `<div class="ov-mh">${s}</div>`).join("")}<div class="ov-mh">Tot</div>`;
  [["navy", "Blu"], ["white", "Bianca"]].forEach(([c, label]) => {
    html += `<div class="ov-ml">${label}</div>`;
    SIZES_ORDER.forEach(sz => { html += `<div class="ov-mc" style="${heat(m[c][sz])}">${m[c][sz]}</div>`; });
    html += `<div class="ov-mt">${SIZES_ORDER.reduce((s, sz) => s + m[c][sz], 0)}</div>`;
  });
  const colTot = SIZES_ORDER.map(sz => m.navy[sz] + m.white[sz]);
  const grand = colTot.reduce((a, b) => a + b, 0);
  html += `<div class="ov-ml">Tot</div>${colTot.map(v => `<div class="ov-mt">${v}</div>`).join("")}<div class="ov-mt b">${grand}</div>`;
  box.innerHTML = html;

  let best = null;
  [["navy", "Blu"], ["white", "Bianca"]].forEach(([c, label]) => SIZES_ORDER.forEach(sz => {
    if (!best || m[c][sz] > best.v) best = { v: m[c][sz], label: `${label} ${sz}` };
  }));
  const zero = SIZES_ORDER.filter((sz, i) => colTot[i] === 0);
  const note = document.getElementById("ov2-matrix-note");
  if (note) note.innerHTML = grand
    ? `Più venduta: <b>${best.label}</b> (${best.v}).${zero.length ? ` Nessuna ${zero.join(", ")}.` : ""}`
    : "Ancora nessuna maglietta venduta in questo periodo.";
}

const ACTOR_NAMES = { "modulo clienti": "Modulo sito" };
function actorName(email) {
  if (!email) return "Sistema";
  if (ACTOR_NAMES[email]) return ACTOR_NAMES[email];
  if (state.currentUser && email === state.currentUser.email) return state.currentUser.full_name || "Tu";
  if (email === "admin@tavolarawear.it") return "Account condiviso";
  return email.split("@")[0];
}
function describeActivity(a) {
  const ch = a.changes || {};
  if (a.entity === "orders") {
    if (a.action === "insert") return { verb: "nuovo ordine", what: a.summary };
    if (a.action === "delete") return { verb: "ha tolto l'ordine", what: a.summary };
    if (ch.status) {
      const to = ch.status.a;
      if (to === "Spedito / Consegnato") return { verb: "ha spedito", what: a.summary };
      if (to === "Ordine pagato" || (ch.payment_status && ch.payment_status.a === "pagato")) return { verb: "ha segnato pagato", what: a.summary };
      if (to === "Annullato") return { verb: "ha annullato", what: a.summary };
      return { verb: `ha messo "${to}"`, what: a.summary };
    }
    if (ch.payment_status && ch.payment_status.a === "pagato") return { verb: "ha segnato pagato", what: a.summary };
    return null;
  }
  if (a.entity === "expenses" && a.action === "insert") return { verb: "ha registrato una spesa", what: a.summary };
  if (a.entity === "product_variants" && ch.is_available) return { verb: ch.is_available.a ? "ha riattivato una taglia" : "ha disattivato una taglia", what: a.summary };
  return null;
}

async function loadActivityFeed() {
  const box = document.getElementById("ov2-activity");
  if (!box || !SB()) { if (box) box.innerHTML = `<div class="ov-empty">Disponibile con il database online.</div>`; return; }
  try {
    const rows = await window.TavolaraSupabase.getActivityLog(400);
    const items = [];
    let excelBatch = null;
    for (const r of rows) {
      const d = describeActivity(r);
      if (!d) continue;
      // Le sincronizzazioni Excel creano tante righe insieme: le raggruppo
      const fromExcel = String(r.summary || "").startsWith("EXCEL-") && r.action === "insert";
      if (fromExcel) {
        if (excelBatch && Math.abs(new Date(excelBatch.created_at) - new Date(r.created_at)) < 60000) { excelBatch.count++; continue; }
        excelBatch = { ...r, count: 1, excel: true };
        items.push(excelBatch);
        continue;
      }
      items.push({ ...r, d });
      if (items.length >= 6) break;
    }
    if (!items.length) { box.innerHTML = `<div class="ov-empty">Qui vedrai chi ha segnato pagamenti, spedizioni e nuovi ordini.</div>`; return; }
    box.innerHTML = items.slice(0, 5).map(r => {
      const who = r.excel ? "Excel Drive" : actorName(r.actor_email);
      const verb = r.excel ? `ha aggiunto ${r.count} ${r.count === 1 ? "ordine" : "ordini"}` : r.d.verb;
      const what = r.excel ? "sincronizzazione" : (r.d.what || "");
      return `<div class="ov-act"><span class="ov-ava">${escapeHtml(initials(who))}</span>
        <div style="min-width:0"><div><b>${escapeHtml(who)}</b> ${escapeHtml(verb)}</div><div class="ov-sub">${escapeHtml(what)}</div></div>
        <span class="ov-when">${escapeHtml(daysAgoLabel(r.created_at))}</span></div>`;
    }).join("");
  } catch (err) {
    box.innerHTML = `<div class="ov-empty">Attività non disponibili: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------------------------------------------------------------------------
// NOTIFICHE NUOVI ORDINI
// ---------------------------------------------------------------------------
function setupNotifyBanner() {
  const banner = document.getElementById("notify-banner");
  if (!banner || !("Notification" in window)) return;
  banner.hidden = Notification.permission !== "default";
  document.getElementById("btn-enable-notify")?.addEventListener("click", async () => {
    const res = await Notification.requestPermission();
    banner.hidden = true;
    showToast(res === "granted" ? "Notifiche attive su questo dispositivo" : "Notifiche non attivate: puoi abilitarle dalle impostazioni del browser", res === "granted" ? "success" : "error");
  });
}

function notifyNewOrder(o) {
  if (!o) return;
  state.newOrderIds.add(String(o.id));
  const name = `${o.customer_first_name || ""} ${o.customer_last_name || ""}`.trim() || "Nuovo cliente";
  const fromSite = String(o.order_number || "").startsWith("TW-");
  const title = fromSite ? "Nuovo ordine dal sito" : "Nuovo ordine";
  const text = `${name} · ${formatEuro(o.total_amount)}`;

  if ("Notification" in window && Notification.permission === "granted") {
    try {
      const n = new Notification(title, { body: text, icon: "/assets/brand/tavolara-logo-original.png", tag: `order-${o.id}` });
      n.onclick = () => { window.focus(); switchView("overview"); n.close(); };
    } catch (e) { /* alcuni browser richiedono il service worker */ }
  }
  const el = document.createElement("div");
  el.className = "ov-notify";
  el.innerHTML = `<img src="/assets/brand/tavolara-logo-original.png" alt=""><div><b>${escapeHtml(title)}</b><p>${escapeHtml(text)}</p></div><span>adesso</span>`;
  el.addEventListener("click", () => { switchView("overview"); el.remove(); });
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => { el.classList.remove("show"); setTimeout(() => el.remove(), 300); }, 7000);

  // Dopo il ricaricamento della lista, la riga nuova lampeggia
  setTimeout(() => [...document.querySelectorAll("#ov2-todo tr[data-ids]")].find(tr => tr.dataset.ids.split(",").includes(String(o.id)))?.classList.add("flash"), 900);
}

function renderSociOverviewWidget(ovRes) {
  const k = ovRes?.kpis || {};
  const totalIncomes = k.total_incomes ?? 0;
  const totalExpenses = k.total_expenses ?? 0;
  const currentBal = k.current_balance ?? (totalIncomes - totalExpenses);
  const grossProfit = k.gross_profit ?? currentBal;
  const palaRatio = (state.sociRatio || 50) / 100;
  const leoRatio = 1 - palaRatio;

  const profitToSplit = grossProfit || currentBal;
  const palaProfit = Math.round(profitToSplit * palaRatio * 100) / 100;
  const leoProfit = Math.round(profitToSplit * leoRatio * 100) / 100;

  const elTot = document.getElementById("ov-soci-total-profit");
  if (elTot) elTot.textContent = formatEuro(profitToSplit);

  const elPala = document.getElementById("ov-soci-pala-profit");
  if (elPala) elPala.textContent = formatEuro(palaProfit);

  const elLeo = document.getElementById("ov-soci-leo-profit");
  if (elLeo) elLeo.textContent = formatEuro(leoProfit);

  const elPalaSub = document.getElementById("ov-soci-pala-sub");
  if (elPalaSub) elPalaSub.textContent = `Quota ${Math.round(palaRatio * 100)}% · Maturato`;

  const elLeoSub = document.getElementById("ov-soci-leo-sub");
  if (elLeoSub) elLeoSub.textContent = `Quota ${Math.round(leoRatio * 100)}% · Maturato`;

  const elRatioPill = document.getElementById("ov-soci-ratio-pill");
  if (elRatioPill) elRatioPill.textContent = `Quote ${Math.round(palaRatio * 100)} / ${Math.round(leoRatio * 100)}`;
}

function renderOverviewCharts(chartsData) {
  if (!window.Chart) return;
  if (!chartsData) chartsData = {};

  const cashflowTimeline = Array.isArray(chartsData.cashflow_timeline) ? chartsData.cashflow_timeline : [];
  const balanceTimeline = Array.isArray(chartsData.balance_timeline) ? chartsData.balance_timeline : [];
  const catData = chartsData.expenses_by_category || { labels: ["Trasporto", "Imballaggio", "Prove", "Magliette"], values: [0, 0, 0, 0] };
  const salesTimeline = Array.isArray(chartsData.sales_timeline) ? chartsData.sales_timeline : [];

  // Chart 1: Cashflow Timeline (Incomes vs Expenses)
  const ctxCashflow = document.getElementById("chart-cashflow")?.getContext("2d");
  if (ctxCashflow) {
    if (charts.cashflow) charts.cashflow.destroy();

    const labels = cashflowTimeline.map(d => formatDate(d.date));
    const incomesData = cashflowTimeline.map(d => d.incomes);
    const expensesData = cashflowTimeline.map(d => d.expenses);

    charts.cashflow = new Chart(ctxCashflow, {
      type: "bar",
      data: {
        labels: labels.length ? labels : ["Nessun dato"],
        datasets: [
          {
            label: "Entrate (€)",
            data: incomesData.length ? incomesData : [0],
            backgroundColor: "#5BE3A3",
            borderRadius: 4,
            maxBarThickness: 28
          },
          {
            label: "Uscite (€)",
            data: expensesData.length ? expensesData : [0],
            backgroundColor: "#FF8F85",
            borderRadius: 4,
            maxBarThickness: 28
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "top", labels: { boxWidth: 8, font: { size: 11.5 } } },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${formatEuro(ctx.raw)}`
            }
          }
        },
        scales: {
          x: { grid: { display: false } },
          y: {
            grid: { color: "rgba(255,255,255,0.10)" },
            ticks: { callback: v => "€ " + v }
          }
        }
      }
    });
  }

  // Chart 2: Net Balance Timeline
  const ctxBalance = document.getElementById("chart-balance")?.getContext("2d");
  if (ctxBalance) {
    if (charts.balance) charts.balance.destroy();

    const labels = balanceTimeline.map(d => formatDate(d.date));
    const balanceData = balanceTimeline.map(d => d.balance);

    const grad = ctxBalance.createLinearGradient(0, 0, 0, 240);
    grad.addColorStop(0, "rgba(125, 180, 255, 0.22)");
    grad.addColorStop(1, "rgba(125, 180, 255, 0.0)");

    charts.balance = new Chart(ctxBalance, {
      type: "line",
      data: {
        labels: labels.length ? labels : ["Nessun dato"],
        datasets: [{
          label: "Saldo Netto (€)",
          data: balanceData.length ? balanceData : [0],
          borderColor: "#7DB4FF",
          backgroundColor: grad,
          borderWidth: 2,
          tension: 0.35,
          fill: true,
          pointRadius: 3.5,
          pointHoverRadius: 5.5,
          pointBackgroundColor: "#7DB4FF"
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `Saldo: ${formatEuro(ctx.raw)}`
            }
          }
        },
        scales: {
          x: { grid: { display: false } },
          y: {
            grid: { color: "rgba(255,255,255,0.10)" },
            ticks: { callback: v => "€ " + v }
          }
        }
      }
    });
  }

  // Chart 3: Expenses by Category (Donut)
  const ctxCat = document.getElementById("chart-expenses-cat")?.getContext("2d");
  if (ctxCat) {
    if (charts.expensesCat) charts.expensesCat.destroy();

    const values = Array.isArray(catData.values) ? catData.values : [0, 0, 0, 0];
    const labels = Array.isArray(catData.labels) ? catData.labels : ["Trasporto", "Imballaggio", "Prove", "Magliette"];
    const hasValues = values.some(v => v > 0);
    const claudePalette = ["#7DB4FF", "#F7C56A", "#C6AEFF", "#7DB4FF"];

    charts.expensesCat = new Chart(ctxCat, {
      type: "doughnut",
      data: {
        labels: labels,
        datasets: [{
          data: hasValues ? values : [1, 1, 1, 1],
          backgroundColor: hasValues ? claudePalette : ["rgba(255,255,255,0.10)", "rgba(255,255,255,0.10)", "rgba(255,255,255,0.10)", "rgba(255,255,255,0.10)"],
          borderWidth: 2,
          borderColor: "rgba(16,24,38,0.9)"
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "72%",
        plugins: {
          legend: { position: "right", labels: { boxWidth: 8, font: { size: 11.5 } } },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                if (!hasValues) return "Nessuna spesa registrata";
                return `${ctx.label}: ${formatEuro(ctx.raw)}`;
              }
            }
          }
        }
      }
    });
  }

  // Chart 4: Sales Timeline
  const ctxSales = document.getElementById("chart-sales")?.getContext("2d");
  if (ctxSales) {
    if (charts.sales) charts.sales.destroy();

    const labels = salesTimeline.map(d => formatDate(d.date));
    const shirtsData = salesTimeline.map(d => d.shirts);
    const revData = salesTimeline.map(d => d.revenue);

    charts.sales = new Chart(ctxSales, {
      type: "line",
      data: {
        labels: labels.length ? labels : ["Nessun dato"],
        datasets: [
          {
            type: "bar",
            label: "Magliette Vendute",
            data: shirtsData.length ? shirtsData : [0],
            backgroundColor: "#7DB4FF",
            borderRadius: 4,
            maxBarThickness: 24,
            yAxisID: "y"
          },
          {
            type: "line",
            label: "Fatturato (€)",
            data: revData.length ? revData : [0],
            borderColor: "#7DB4FF",
            borderWidth: 2,
            tension: 0.3,
            fill: false,
            pointBackgroundColor: "#7DB4FF",
            yAxisID: "y1"
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "top", labels: { boxWidth: 8 } }
        },
        scales: {
          x: { grid: { display: false } },
          y: {
            type: "linear",
            display: true,
            position: "left",
            grid: { display: false },
            ticks: { precision: 0 }
          },
          y1: {
            type: "linear",
            display: true,
            position: "right",
            grid: { color: "rgba(255,255,255,0.10)" },
            ticks: { callback: v => "€ " + v }
          }
        }
      }
    });
  }
}

// ---------------------------------------------------------------------------
// 7. ATTIVO (ENTRATE) SECTION
// ---------------------------------------------------------------------------
async function loadIncomes() {
  try {
    let res = null;
    const { startDate: sDate, endDate: eDate } = computeDateRange(state.period, state.customStartDate, state.customEndDate);

    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        res = await window.TavolaraSupabase.getIncomes({
          status: state.incomeStatusFilter,
          search: state.incomeSearchQuery,
          startDate: sDate,
          endDate: eDate
        });
      } catch (sbErr) {
        throw sbErr;
      }
    }

    if (!res) {
      let url = `/api/admin/incomes?period=${state.period}&status=${state.incomeStatusFilter}&search=${encodeURIComponent(state.incomeSearchQuery)}`;
      if (sDate && eDate) {
        url += `&start_date=${sDate}&end_date=${eDate}`;
      }
      res = await apiRequest(url);
    }
    state.incomes = sortIncomesByDateDesc(res.incomes || []);
    state.incomesSummary = res.summary;

    // Render Summary Cards
    const incSumTotal = document.getElementById("inc-sum-total");
    if (incSumTotal) incSumTotal.textContent = formatEuro(res.summary?.total || 0);
    const incSumCount = document.getElementById("inc-sum-count");
    if (incSumCount) incSumCount.textContent = `${res.count ?? state.incomes.length} movimenti registrati`;
    const incSumCollected = document.getElementById("inc-sum-collected");
    if (incSumCollected) incSumCollected.textContent = formatEuro(res.summary?.collected || 0);
    const incSumPending = document.getElementById("inc-sum-pending");
    if (incSumPending) incSumPending.textContent = formatEuro(res.summary?.pending || 0);
    const incSumConfirmed = document.getElementById("inc-sum-confirmed");
    if (incSumConfirmed) incSumConfirmed.textContent = formatEuro(res.summary?.confirmed || 0);

    // Update sidebar badge
    const sideBadgeIncomes = document.getElementById("side-badge-incomes");
    if (sideBadgeIncomes) sideBadgeIncomes.textContent = res.count ?? state.incomes.length;

    // Render Table sorted with newest orders on top
    renderIncomesTable(state.incomes);
  } catch (err) {
    showToast("Errore caricamento entrate: " + err.message, "error");
  }
}

function renderIncomesTable(incomes) {
  const tbody = document.getElementById("incomes-table-body");
  if (!tbody) return;
  tbody.innerHTML = "";

  const sortedIncomes = sortIncomesByDateDesc(incomes || []);

  if (sortedIncomes.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8">
          <div class="empty-table-state">
            <div class="empty-icon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>
            </div>
            <strong>Nessuna entrata trovata</strong>
            <p style="font-size: 13px; max-width: 320px;">Registra manualmente una nuova entrata con il pulsante in alto o sincronizza gli ordini confermati.</p>
          </div>
        </td>
      </tr>
    `;
    return;
  }

  sortedIncomes.forEach(inc => {
    const tr = document.createElement("tr");

    // Check if this row is newly arrived to highlight it
    const rawRef = inc.order_reference || inc.reference || "";
    let displayRef = rawRef;
    if (!displayRef) {
      const match = (inc.description || "").match(/Ordine\s*#(\d+)/i);
      if (match) {
        displayRef = `EXCEL-${String(match[1]).padStart(3, "0")}`;
      }
    }
    const cleanRef = displayRef ? displayRef.replace(/^#/, "") : "";
    const isNew = (window._lastIncomingOrderId && String(inc.id) === String(window._lastIncomingOrderId)) ||
                  (window._lastIncomingOrderNumber && cleanRef && cleanRef === String(window._lastIncomingOrderNumber).replace(/^#/, ""));
    if (isNew) tr.classList.add("highlight-new-row");

    // Status select inline
    const isInc = inc.status === "Incassata";
    const isConf = inc.status === "Confermata";
    const statusBg = isInc ? "rgba(5, 150, 105, 0.12)" : (isConf ? "rgba(30, 58, 138, 0.12)" : "rgba(217, 119, 6, 0.12)");
    const statusColor = isInc ? "#059669" : (isConf ? "#7DB4FF" : "#d97706");

    const refBadge = cleanRef ? `<span class="kpi-badge" style="background: rgba(2, 132, 199, 0.1); color: #0284c7; font-weight: 700;">#${escapeHtml(cleanRef)}</span>` : "—";

    tr.innerHTML = `
      <td>${formatDate(inc.date)}</td>
      <td class="fw-bold">${escapeHtml(inc.description)}</td>
      <td>${refBadge}</td>
      <td><span style="font-size: 12.5px;">${escapeHtml(inc.payment_method)}</span></td>
      <td>
        <select class="income-status-select" data-id="${inc.id}" style="font-size: 11px; padding: 2px 6px; border-radius: 6px; font-weight: 600; cursor: pointer; border: 1px solid var(--border-dark); background: ${statusBg}; color: ${statusColor};">
          <option value="Incassata" ${isInc ? "selected" : ""}>● Incassata (Effettivo)</option>
          <option value="In attesa" ${(!isInc && !isConf) ? "selected" : ""}>● In attesa</option>
          <option value="Confermata" ${isConf ? "selected" : ""}>● Confermata</option>
        </select>
      </td>
      <td style="text-align: right;" class="fw-bold" style="color: var(--emerald);">${formatEuro(inc.amount)}</td>
      <td style="font-size: 12px; color: var(--text-muted); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(inc.notes || '')}">
        ${escapeHtml(inc.notes || "—")}
      </td>
      <td style="text-align: center;">
        <button type="button" class="table-btn-icon btn-edit-income" data-id="${inc.id}" title="Modifica">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
        <button type="button" class="table-btn-icon delete btn-delete-income" data-id="${inc.id}" title="Elimina">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // Attach status change events
  tbody.querySelectorAll(".income-status-select").forEach(sel => {
    sel.addEventListener("change", async () => {
      const newStatus = sel.value;
      const incId = sel.dataset.id;
      try {
        if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
          await window.TavolaraSupabase.updateIncome(incId, { status: newStatus });
        }
        else await apiRequest(`/api/admin/incomes/${incId}`, "PUT", { status: newStatus });
        showToast(`Stato movimento #${incId} aggiornato a '${newStatus}'`);
        await refreshBothOrdersAndIncomes();
      } catch (err) {
        showToast("Errore aggiornamento: " + err.message, "error");
      }
    });
  });

  // Attach table events
  tbody.querySelectorAll(".btn-edit-income").forEach(btn => {
    btn.addEventListener("click", () => openIncomeModal(parseInt(btn.dataset.id)));
  });
  tbody.querySelectorAll(".btn-delete-income").forEach(btn => {
    btn.addEventListener("click", () => deleteIncome(parseInt(btn.dataset.id)));
  });
}

function openIncomeModal(incomeId = null) {
  const modal = document.getElementById("modal-income");
  const form = document.getElementById("form-income");
  form.reset();

  const titleEl = document.getElementById("modal-income-title");
  const idInput = document.getElementById("income-id");

  if (incomeId) {
    titleEl.textContent = `Modifica Entrata #${incomeId}`;
    const inc = state.incomes.find(i => i.id === incomeId);
    if (inc) {
      idInput.value = inc.id;
      document.getElementById("inc-desc").value = inc.description;
      document.getElementById("inc-amount").value = inc.amount;
      document.getElementById("inc-date").value = inc.date;
      document.getElementById("inc-method").value = inc.payment_method;
      document.getElementById("inc-status").value = inc.status;
      document.getElementById("inc-ref").value = inc.order_reference || "";
      document.getElementById("inc-notes").value = inc.notes || "";
    }
  } else {
    titleEl.textContent = "Nuova Entrata Economica";
    idInput.value = "";
    document.getElementById("inc-date").value = new Date().toISOString().substring(0, 10);
    document.getElementById("inc-status").value = "Incassata";
  }

  modal.classList.add("active");
}

async function saveIncome(e) {
  e.preventDefault();
  const idInput = document.getElementById("income-id").value;
  const isEdit = !!idInput;

  const payload = {
    description: document.getElementById("inc-desc").value.trim(),
    amount: parseFloat(document.getElementById("inc-amount").value),
    date: document.getElementById("inc-date").value,
    payment_method: document.getElementById("inc-method").value,
    status: document.getElementById("inc-status").value,
    order_reference: document.getElementById("inc-ref").value.trim(),
    notes: document.getElementById("inc-notes").value.trim()
  };

  try {
    let savedInSb = false;
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        if (isEdit) {
          await window.TavolaraSupabase.updateIncome(idInput, payload);
        } else {
          await window.TavolaraSupabase.createIncome(payload);
        }
        savedInSb = true;
      } catch (sbErr) {
        throw sbErr;
      }
    }

    if (!savedInSb) {
      if (isEdit) {
        await apiRequest(`/api/admin/incomes/${idInput}`, "PUT", payload);
      } else {
        await apiRequest("/api/admin/incomes", "POST", payload);
      }
    }

    showToast(isEdit ? `Entrata #${idInput} aggiornata con successo` : "Nuova entrata registrata con successo");
    document.getElementById("modal-income").classList.remove("active");
    loadIncomes();
    loadOverview(); // update global KPI
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function deleteIncome(id) {
  if (!confirm(`Sei sicuro di voler eliminare l'entrata #${id}?`)) return;
  try {
    let deletedInSb = false;
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        await window.TavolaraSupabase.deleteIncome(id);
        deletedInSb = true;
      } catch (sbErr) {
        throw sbErr;
      }
    }
    if (!deletedInSb) {
      await apiRequest(`/api/admin/incomes/${id}`, "DELETE");
    }
    showToast(`Entrata #${id} eliminata`);
    loadIncomes();
    loadOverview();
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function openSyncOrdersModal() {
  const modal = document.getElementById("modal-sync-orders");
  const tbody = document.getElementById("sync-orders-tbody");
  tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 20px;">Caricamento ordini in corso...</td></tr>`;
  modal.classList.add("active");

  try {
    let orders = [];
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        const sbRes = await window.TavolaraSupabase.getOrders();
        orders = sbRes?.orders || [];
      } catch (e) {
        throw e;
      }
    }
    if (!SB()) {
      const res = await apiRequest("/api/admin/orders");
      orders = res.orders || [];
    }

    // Also get current incomes to see live sync status
    let incomesList = [];
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        const sbInc = await window.TavolaraSupabase.getIncomes({ status: "all" });
        incomesList = sbInc?.incomes || [];
      } catch (e) {}
    }
    if (!SB()) {
      const resInc = await apiRequest("/api/admin/incomes?period=all&status=all").catch(() => null);
      incomesList = resInc?.incomes || [];
    }

    const incMap = {};
    (incomesList || []).forEach(inc => {
      if (inc.order_id) incMap[inc.order_id] = inc;
      const ref = inc.reference || inc.order_reference;
      if (ref) {
        const cleanRef = ref.replace(/^#/, "");
        incMap[ref] = inc;
        incMap[cleanRef] = inc;
        incMap[`#${cleanRef}`] = inc;
      }
      const m = (inc.description || "").match(/Ordine\s*#(\d+)/i);
      if (m) {
        const tag = `EXCEL-${String(m[1]).padStart(3, "0")}`;
        incMap[tag] = inc;
        incMap[m[1]] = inc;
      }
    });

    // Filter non-cancelled orders & sort descending (59, 58 down to 1)
    const syncable = orders.filter(o => o.status !== "Annullato");
    syncable.sort((a, b) => {
      const numA = parseInt((a.order_number || "").replace(/\D/g, ""), 10) || (a.id || 0);
      const numB = parseInt((b.order_number || "").replace(/\D/g, ""), 10) || (b.id || 0);
      return numB - numA;
    });

    const countInfo = document.getElementById("sync-modal-count-info");
    if (countInfo) {
      const totalAmount = syncable.reduce((s, o) => s + parseFloat(o.total_amount || 0), 0);
      const incassatiCount = syncable.filter(o => {
        const cleanNum = (o.order_number || "").replace(/^#/, "");
        const inc = incMap[o.id] || incMap[o.order_number] || incMap[cleanNum] || incMap[`#${cleanNum}`];
        return inc && inc.status === "Incassata";
      }).length;
      countInfo.textContent = `${syncable.length} ordini (${formatEuro(totalAmount)}) · ${incassatiCount} già incassati`;
    }

    if (syncable.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 20px; color: var(--text-muted);">Nessun ordine pronto per la sincronizzazione.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    syncable.forEach(ord => {
      const tr = document.createElement("tr");
      const cleanOrdNum = (ord.order_number || "").replace(/^#/, "");
      const linkedInc = incMap[ord.id] || incMap[ord.order_number] || incMap[cleanOrdNum] || incMap[`#${cleanOrdNum}`];
      const attivoStatus = linkedInc ? linkedInc.status : "Non registrato";
      const isIncassata = attivoStatus === "Incassata";
      const isConfermata = attivoStatus === "Confermata";

      let attivoBadgeClass = "in-attesa";
      if (isIncassata) attivoBadgeClass = "incassata";
      else if (isConfermata) attivoBadgeClass = "confermata";

      tr.innerHTML = `
        <td class="fw-bold">#${escapeHtml(ord.order_number)}</td>
        <td>${escapeHtml(ord.customer_first_name)} ${escapeHtml(ord.customer_last_name)}</td>
        <td class="fw-bold">${formatEuro(ord.total_amount)}</td>
        <td><span class="status-pill confermata" style="font-size: 11px;">${escapeHtml(ord.status || 'Ricevuto')}</span></td>
        <td><span class="status-pill ${attivoBadgeClass}" style="font-size: 11px;">${escapeHtml(attivoStatus)}</span></td>
        <td style="text-align: right; white-space: nowrap;">
          ${isIncassata ? `
            <span style="display: inline-flex; align-items: center; gap: 4px; color: #059669; font-weight: 700; font-size: 11.5px; margin-right: 6px;">
              ✓ Incassato
            </span>
            <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm btn-quick-set-status" data-order-id="${ord.id}" data-status="In attesa" title="Imposta come In attesa">
              ⏳ In attesa
            </button>
          ` : `
            <button type="button" class="apple-btn apple-btn-emerald apple-btn-sm btn-quick-set-status" data-order-id="${ord.id}" data-status="Incassata" title="Registra come effettivamente incassato nell'Attivo">
              ⚡ Incassa
            </button>
            <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm btn-quick-set-status" data-order-id="${ord.id}" data-status="Confermata" title="Segna come confermato" style="margin-left: 4px;">
              ✓ Conferma
            </button>
          `}
        </td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll(".btn-quick-set-status").forEach(btn => {
      btn.addEventListener("click", async () => {
        const orderId = btn.dataset.orderId;
        const targetSt = btn.dataset.status;
        try {
          btn.disabled = true;
          btn.textContent = "...";
          if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
            await window.TavolaraSupabase.syncOrderToIncome(orderId, targetSt);
          }
          else await apiRequest(`/api/admin/incomes/sync-order/${orderId}`, "POST", { status: targetSt });
          showToast(`Ordine #${orderId} impostato su '${targetSt}' nell'Attivo!`);
          await loadIncomes();
          await loadOverview();
          await loadOrders();
          openSyncOrdersModal();
        } catch (err) {
          showToast("Errore: " + err.message, "error");
          btn.disabled = false;
        }
      });
    });

  } catch (err) {
    showToast("Errore caricamento ordini: " + err.message, "error");
  }
}

async function executeBulkOrdersSync(targetStatus = "Incassata") {
  try {
    showToast(`Sincronizzazione in corso...`);
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      await window.TavolaraSupabase.syncAllOrdersToIncomes(targetStatus);
    }
    else await apiRequest("/api/admin/incomes/sync-all", "POST", { status: targetStatus });
    showToast(`✓ Tutti gli ordini registrati come '${targetStatus}' nell'Attivo!`, "success");
    await loadIncomes();
    await loadOverview();
    await loadSociProfit();
    await loadOrders();
    const modal = document.getElementById("modal-sync-orders");
    if (modal && modal.classList.contains("active")) {
      openSyncOrdersModal();
    }
  } catch (err) {
    showToast("Errore sincronizzazione: " + err.message, "error");
  }
}

// ---------------------------------------------------------------------------
// 8. PASSIVO (USCITE & SPESE - 4 CATEGORIE)
// ---------------------------------------------------------------------------
async function loadExpenses() {
  try {
    let res = null;
    const { startDate: sDate, endDate: eDate } = computeDateRange(state.period, state.customStartDate, state.customEndDate);

    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        res = await window.TavolaraSupabase.getExpenses({
          category: state.expenseCategoryTab,
          search: state.expenseSearchQuery,
          startDate: sDate,
          endDate: eDate
        });
      } catch (sbErr) {
        throw sbErr;
      }
    }

    if (!res) {
      let url = `/api/admin/expenses?category=${state.expenseCategoryTab}&period=${state.period}&search=${encodeURIComponent(state.expenseSearchQuery)}`;
      if (sDate && eDate) {
        url += `&start_date=${sDate}&end_date=${eDate}`;
      }
      res = await apiRequest(url);
    }

    state.expenses = Array.isArray(res?.expenses) ? res.expenses : [];
    state.expensesSummary = res?.summary || {
      total_amount: 0,
      by_category: { trasporto: 0, imballaggio: 0, prove: 0, magliette: 0 },
      category_metrics: { total_shipments: 0, total_packaging_items: 0, total_shirts_purchased: 0, avg_unit_cost: 0 }
    };

    renderExpensesMetrics(state.expensesSummary);
    renderExpensesTable(state.expenses);
    renderExpensesTrendChart(state.expenses);
  } catch (err) {
    showToast("Errore caricamento uscite: " + err.message, "error");
  }
}

function renderExpensesMetrics(summary) {
  if (!summary) summary = {};
  const cat = state.expenseCategoryTab;
  const byCat = summary.by_category || { trasporto: 0, imballaggio: 0, prove: 0, magliette: 0 };
  const catMetrics = summary.category_metrics || { total_shipments: 0, total_packaging_items: 0, total_shirts_purchased: 0, avg_unit_cost: 0 };
  const totalAmount = summary.total_amount ?? summary.total ?? 0;

  const totalVal = document.getElementById("exp-metric-total");
  const totalCount = document.getElementById("exp-metric-count");

  if (totalVal) totalVal.textContent = formatEuro(totalAmount);
  if (totalCount) totalCount.textContent = `${state.expenses.length} uscite registrate`;

  const kpi2Lbl = document.getElementById("exp-metric-kpi2-label");
  const kpi2Val = document.getElementById("exp-metric-kpi2-val");
  const kpi2Sub = document.getElementById("exp-metric-kpi2-sub");

  const kpi3Lbl = document.getElementById("exp-metric-kpi3-label");
  const kpi3Val = document.getElementById("exp-metric-kpi3-val");
  const kpi3Sub = document.getElementById("exp-metric-kpi3-sub");

  const kpi4Lbl = document.getElementById("exp-metric-kpi4-label");
  const kpi4Val = document.getElementById("exp-metric-kpi4-val");
  const kpi4Sub = document.getElementById("exp-metric-kpi4-sub");

  if (!kpi2Lbl) return;

  if (cat === "trasporto") {
    kpi2Lbl.textContent = "Spedizioni Totali";
    kpi2Val.textContent = catMetrics.total_shipments || 0;
    kpi2Sub.textContent = "Colli / spedizioni effettuate";

    const avgTrans = catMetrics.total_shipments > 0 ? (byCat.trasporto / catMetrics.total_shipments) : 0;
    kpi3Lbl.textContent = "Costo Medio Spedizione";
    kpi3Val.textContent = formatEuro(avgTrans);
    kpi3Sub.textContent = "Per singola spedizione";

    kpi4Lbl.textContent = "Incidenza Categoria";
    kpi4Val.textContent = "100%";
    kpi4Sub.textContent = "Filtro attivo Trasporto";

  } else if (cat === "imballaggio") {
    kpi2Lbl.textContent = "Articoli Acquistati";
    kpi2Val.textContent = catMetrics.total_packaging_items || 0;
    kpi2Sub.textContent = "Scatole, buste ed etichette";

    const avgPack = catMetrics.total_packaging_items > 0 ? (byCat.imballaggio / catMetrics.total_packaging_items) : 0;
    kpi3Lbl.textContent = "Costo Medio Articolo";
    kpi3Val.textContent = formatEuro(avgPack);
    kpi3Sub.textContent = "Per singolo pezzo";

    kpi4Lbl.textContent = "Incidenza Categoria";
    kpi4Val.textContent = "100%";
    kpi4Sub.textContent = "Filtro attivo Imballaggio";

  } else if (cat === "prove") {
    kpi2Lbl.textContent = "Prove Registrate";
    kpi2Val.textContent = state.expenses.length;
    kpi2Sub.textContent = "Campionature e test serigrafia";

    kpi3Lbl.textContent = "Totale Speso Prove";
    kpi3Val.textContent = formatEuro(byCat.prove || 0);
    kpi3Sub.textContent = "Sviluppo prototipale";

    kpi4Lbl.textContent = "Incidenza Categoria";
    kpi4Val.textContent = "100%";
    kpi4Sub.textContent = "Filtro attivo Prove";

  } else if (cat === "magliette") {
    kpi2Lbl.textContent = "Magliette Acquistate";
    kpi2Val.textContent = catMetrics.total_shirts_purchased || 0;
    kpi2Sub.textContent = "Capi complessivi in magazzino";

    kpi3Lbl.textContent = "Costo Unitario Medio";
    kpi3Val.textContent = formatEuro(catMetrics.avg_unit_cost || 0);
    kpi3Sub.textContent = "Costo medio acquisto t-shirt";

    kpi4Lbl.textContent = "Totale Fornitura Capi";
    kpi4Val.textContent = formatEuro(byCat.magliette || 0);
    kpi4Sub.textContent = "Inclusi costi extra lavorazione";

  } else {
    // All categories overview
    kpi2Lbl.textContent = "Spese di Trasporto";
    kpi2Val.textContent = formatEuro(byCat.trasporto || 0);
    kpi2Sub.textContent = `${catMetrics.total_shipments || 0} spedizioni registrate`;

    kpi3Lbl.textContent = "Spese di Imballaggio";
    kpi3Val.textContent = formatEuro(byCat.imballaggio || 0);
    kpi3Sub.textContent = `${catMetrics.total_packaging_items || 0} packaging acquistati`;

    kpi4Lbl.textContent = "Magliette & Prove";
    kpi4Val.textContent = formatEuro((byCat.magliette || 0) + (byCat.prove || 0));
    kpi4Sub.textContent = "Produzione, prototipi e stock";
  }
}

function renderExpensesTrendChart(expenses) {
  const ctx = document.getElementById("chart-expenses-trend")?.getContext("2d");
  if (!ctx || !window.Chart) return;
  if (charts.expensesTrend) charts.expensesTrend.destroy();

  // Group by date
  const dateMap = {};
  (expenses || []).forEach(e => {
    dateMap[e.date] = (dateMap[e.date] || 0) + (parseFloat(e.amount) || 0);
  });
  const sortedDates = Object.keys(dateMap).sort();

  const labels = sortedDates.map(d => formatDate(d));
  const values = sortedDates.map(d => dateMap[d]);

  const grad = ctx.createLinearGradient(0, 0, 0, 200);
  grad.addColorStop(0, "rgba(255, 143, 133, 0.2)");
  grad.addColorStop(1, "rgba(255, 143, 133, 0.0)");

  charts.expensesTrend = new Chart(ctx, {
    type: "line",
    data: {
      labels: labels.length ? labels : ["Nessuna spesa nel periodo"],
      datasets: [{
        label: "Spesa (€)",
        data: values.length ? values : [0],
        borderColor: "#FF8F85",
        backgroundColor: grad,
        borderWidth: 2,
        tension: 0.35,
        fill: true,
        pointRadius: 3.5,
        pointBackgroundColor: "#FF8F85"
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `Spesa: ${formatEuro(ctx.raw)}`
          }
        }
      },
      scales: {
        x: { grid: { display: false } },
        y: {
          grid: { color: "rgba(255,255,255,0.10)" },
          ticks: { callback: v => "€ " + v }
        }
      }
    }
  });
}

function renderExpensesTable(expenses) {
  const tbody = document.getElementById("expenses-table-body");
  const mobileContainer = document.getElementById("expenses-mobile-cards");
  const counterEl = document.getElementById("expenses-table-counter");

  const list = Array.isArray(expenses) ? expenses : [];
  if (counterEl) {
    counterEl.textContent = `Mostrando ${list.length} uscite`;
  }

  if (tbody) tbody.innerHTML = "";
  if (mobileContainer) mobileContainer.innerHTML = "";

  if (list.length === 0) {
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7">
            <div class="empty-table-state">
              <div class="empty-icon">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="17" y1="7" x2="7" y2="17"/><polyline points="17 17 7 17 7 7"/></svg>
              </div>
              <strong>Nessuna spesa trovata</strong>
              <p style="font-size: 13px; max-width: 320px;">Registra una nuova spesa per Trasporto, Imballaggio, Prove o Magliette.</p>
            </div>
          </td>
        </tr>
      `;
    }
    if (mobileContainer) {
      mobileContainer.innerHTML = `
        <div class="empty-mobile-state">
          <div class="empty-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="17" y1="7" x2="7" y2="17"/><polyline points="17 17 7 17 7 7"/></svg>
          </div>
          <strong>Nessuna spesa trovata</strong>
          <p>Tocca "+ Registra Spesa" in alto per aggiungere la prima spesa.</p>
        </div>
      `;
    }
    return;
  }

  list.forEach(exp => {
    // 1. Build category details
    let detailsHtml = "";
    let detailsText = "";
    let iconEmoji = "💸";

    if (exp.category === "trasporto") {
      iconEmoji = "🚚";
      detailsHtml = `
        <span><strong>${escapeHtml(exp.carrier || "Corriere")}</strong></span>
        <span style="font-size: 11.5px; color: var(--text-muted);"> • ${exp.shipment_count || 1} sped. (${escapeHtml(exp.shipment_type || "singola")})</span>
      `;
      detailsText = `${exp.carrier || "Corriere"} • ${exp.shipment_count || 1} sped. (${exp.shipment_type || "singola"})`;
    } else if (exp.category === "imballaggio") {
      iconEmoji = "📦";
      detailsHtml = `
        <span><strong>${escapeHtml(exp.material_type || "Packaging")}</strong></span>
        ${exp.quantity ? `<span style="font-size: 11.5px; color: var(--text-muted);"> • Q.tà: ${exp.quantity}</span>` : ""}
        ${exp.unit_cost ? `<span style="font-size: 11.5px; color: var(--text-muted);"> (@ ${formatEuro(exp.unit_cost)})</span>` : ""}
      `;
      detailsText = `${exp.material_type || "Packaging"}${exp.quantity ? ` • Q.tà: ${exp.quantity}` : ""}${exp.unit_cost ? ` (@ ${formatEuro(exp.unit_cost)})` : ""}`;
    } else if (exp.category === "prove") {
      iconEmoji = "🧪";
      detailsHtml = `
        <span><strong>${escapeHtml(exp.proof_type || "Test prototipo")}</strong></span>
      `;
      detailsText = `${exp.proof_type || "Test prototipo"}`;
    } else if (exp.category === "magliette") {
      iconEmoji = "👕";
      detailsHtml = `
        <span><strong>${escapeHtml(exp.supplier || "Fornitore")}</strong></span>
        ${exp.quantity ? `<span style="font-size: 11.5px; color: var(--text-muted);"> • ${exp.quantity} magliette</span>` : ""}
        ${exp.unit_cost ? `<span style="font-size: 11.5px; color: var(--text-muted);"> (@ ${formatEuro(exp.unit_cost)})</span>` : ""}
        ${exp.extra_production_costs ? `<span style="font-size: 11.5px; color: var(--brand-ice);"> [+${formatEuro(exp.extra_production_costs)} extra]</span>` : ""}
      `;
      detailsText = `${exp.supplier || "Fornitore"}${exp.quantity ? ` • ${exp.quantity} capi` : ""}${exp.unit_cost ? ` (@ ${formatEuro(exp.unit_cost)})` : ""}`;
    }

    // A) Desktop Table Row
    if (tbody) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${formatDate(exp.date)}</td>
        <td><span class="category-chip ${exp.category}">${iconEmoji} ${escapeHtml(exp.category)}</span></td>
        <td class="fw-bold">${escapeHtml(exp.description)}</td>
        <td>${detailsHtml || "—"}</td>
        <td style="text-align: right;" class="fw-bold" style="color: var(--rose);">${formatEuro(exp.amount)}</td>
        <td style="font-size: 12px; color: var(--text-muted); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(exp.notes || '')}">
          ${escapeHtml(exp.notes || "—")}
        </td>
        <td style="text-align: center;">
          <button type="button" class="table-btn-icon btn-edit-expense" data-id="${exp.id}" title="Modifica">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button type="button" class="table-btn-icon delete btn-delete-expense" data-id="${exp.id}" title="Elimina">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    }

    // B) Mobile Card View
    if (mobileContainer) {
      const card = document.createElement("div");
      card.className = "mobile-record-card";
      card.innerHTML = `
        <div class="mobile-record-header">
          <span class="category-chip ${exp.category}">${iconEmoji} ${escapeHtml(exp.category)}</span>
          <span class="mobile-record-date">${formatDate(exp.date)}</span>
        </div>
        <div class="mobile-record-body">
          <div class="mobile-record-desc">${escapeHtml(exp.description)}</div>
          <div class="mobile-record-amount rose-val">${formatEuro(exp.amount)}</div>
        </div>
        ${detailsText ? `<div class="mobile-record-meta">${escapeHtml(detailsText)}</div>` : ""}
        ${exp.notes ? `<div class="mobile-record-notes">“${escapeHtml(exp.notes)}”</div>` : ""}
        <div class="mobile-record-actions">
          <button type="button" class="mobile-action-btn edit-btn btn-edit-expense" data-id="${exp.id}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            <span>Modifica</span>
          </button>
          <button type="button" class="mobile-action-btn delete-btn btn-delete-expense" data-id="${exp.id}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            <span>Elimina</span>
          </button>
        </div>
      `;
      mobileContainer.appendChild(card);
    }
  });

  // Attach Event Listeners on both views
  document.querySelectorAll(".btn-edit-expense").forEach(btn => {
    btn.onclick = () => openExpenseModal(parseInt(btn.dataset.id));
  });
  document.querySelectorAll(".btn-delete-expense").forEach(btn => {
    btn.onclick = () => deleteExpense(parseInt(btn.dataset.id));
  });
}

function updateExpenseModalFields(category) {
  const categories = ["trasporto", "imballaggio", "prove", "magliette"];
  categories.forEach(cat => {
    const el = document.getElementById(`exp-fields-${cat}`);
    if (el) {
      el.style.display = (cat === category) ? "block" : "none";
    }
  });

  // Calculate amount dynamically
  calcExpenseModalAmount();
}

function calcExpenseModalAmount() {
  const cat = document.getElementById("exp-cat").value;
  const amountInput = document.getElementById("exp-amount");

  if (cat === "magliette") {
    const qty = parseInt(document.getElementById("exp-shirt-qty").value) || 0;
    const unit = parseFloat(document.getElementById("exp-shirt-unit").value) || 0;
    const extra = parseFloat(document.getElementById("exp-shirt-extra").value) || 0;
    if (qty > 0 && unit > 0) {
      amountInput.value = (qty * unit + extra).toFixed(2);
    }
  } else if (cat === "imballaggio") {
    const qty = parseInt(document.getElementById("exp-pack-qty").value) || 0;
    const unit = parseFloat(document.getElementById("exp-pack-unit").value) || 0;
    if (qty > 0 && unit > 0) {
      amountInput.value = (qty * unit).toFixed(2);
    }
  }
}

function openExpenseModal(expenseId = null, preselectedCat = null) {
  const modal = document.getElementById("modal-expense");
  const form = document.getElementById("form-expense");
  form.reset();

  const titleEl = document.getElementById("modal-expense-title");
  const idInput = document.getElementById("expense-id");
  const catSelect = document.getElementById("exp-cat");

  if (expenseId) {
    titleEl.textContent = `Modifica Spesa #${expenseId}`;
    const exp = state.expenses.find(e => e.id === expenseId);
    if (exp) {
      idInput.value = exp.id;
      catSelect.value = exp.category;
      document.getElementById("exp-desc").value = exp.description;
      document.getElementById("exp-amount").value = exp.amount;
      document.getElementById("exp-date").value = exp.date;
      document.getElementById("exp-notes").value = exp.notes || "";

      // Specific fields
      if (exp.category === "trasporto") {
        document.getElementById("exp-trans-carrier").value = exp.carrier || "";
        document.getElementById("exp-trans-count").value = exp.shipment_count || 1;
        document.getElementById("exp-trans-type").value = exp.shipment_type || "singola";
      } else if (exp.category === "imballaggio") {
        document.getElementById("exp-pack-material").value = exp.material_type || "Scatole";
        document.getElementById("exp-pack-qty").value = exp.quantity || "";
        document.getElementById("exp-pack-unit").value = exp.unit_cost || "";
      } else if (exp.category === "prove") {
        document.getElementById("exp-proof-type").value = exp.proof_type || "Campioni e prototipi";
      } else if (exp.category === "magliette") {
        document.getElementById("exp-shirt-supplier").value = exp.supplier || "";
        document.getElementById("exp-shirt-qty").value = exp.quantity || "";
        document.getElementById("exp-shirt-unit").value = exp.unit_cost || "";
        document.getElementById("exp-shirt-extra").value = exp.extra_production_costs || "0.00";
      }
    }
  } else {
    titleEl.textContent = "Registra Nuova Spesa";
    idInput.value = "";
    document.getElementById("exp-date").value = new Date().toISOString().substring(0, 10);
    
    // Auto-select category based on active tab or arg
    const chosenCat = preselectedCat || (state.expenseCategoryTab !== "all" ? state.expenseCategoryTab : "trasporto");
    catSelect.value = chosenCat;
  }

  updateExpenseModalFields(catSelect.value);
  modal.classList.add("active");
}

async function saveExpense(e) {
  e.preventDefault();
  const idInput = document.getElementById("expense-id").value;
  const isEdit = !!idInput;

  const cat = document.getElementById("exp-cat").value;
  const payload = {
    category: cat,
    description: document.getElementById("exp-desc").value.trim(),
    amount: parseFloat(document.getElementById("exp-amount").value),
    date: document.getElementById("exp-date").value,
    notes: document.getElementById("exp-notes").value.trim()
  };

  // Add category specific fields
  if (cat === "trasporto") {
    payload.carrier = document.getElementById("exp-trans-carrier").value.trim();
    payload.shipment_count = parseInt(document.getElementById("exp-trans-count").value) || 1;
    payload.shipment_type = document.getElementById("exp-trans-type").value;
  } else if (cat === "imballaggio") {
    payload.material_type = document.getElementById("exp-pack-material").value;
    payload.quantity = parseInt(document.getElementById("exp-pack-qty").value) || 0;
    payload.unit_cost = parseFloat(document.getElementById("exp-pack-unit").value) || 0;
  } else if (cat === "prove") {
    payload.proof_type = document.getElementById("exp-proof-type").value;
  } else if (cat === "magliette") {
    payload.supplier = document.getElementById("exp-shirt-supplier").value.trim();
    payload.quantity = parseInt(document.getElementById("exp-shirt-qty").value) || 0;
    payload.unit_cost = parseFloat(document.getElementById("exp-shirt-unit").value) || 0;
    payload.extra_production_costs = parseFloat(document.getElementById("exp-shirt-extra").value) || 0;
  }

  try {
    let savedInSb = false;
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        if (isEdit) {
          await window.TavolaraSupabase.updateExpense(idInput, payload);
        } else {
          await window.TavolaraSupabase.createExpense(payload);
        }
        savedInSb = true;
      } catch (sbErr) {
        throw sbErr;
      }
    }

    if (!savedInSb) {
      if (isEdit) {
        await apiRequest(`/api/admin/expenses/${idInput}`, "PUT", payload);
      } else {
        await apiRequest("/api/admin/expenses", "POST", payload);
      }
    }

    showToast(isEdit ? `Spesa #${idInput} aggiornata con successo` : "Nuova spesa registrata con successo");
    document.getElementById("modal-expense").classList.remove("active");
    loadExpenses();
    loadOverview();
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function deleteExpense(id) {
  if (!confirm(`Sei sicuro di voler eliminare la spesa #${id}?`)) return;
  try {
    let deletedInSb = false;
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        await window.TavolaraSupabase.deleteExpense(id);
        deletedInSb = true;
      } catch (sbErr) {
        throw sbErr;
      }
    }
    if (!deletedInSb) {
      await apiRequest(`/api/admin/expenses/${id}`, "DELETE");
    }
    showToast(`Spesa #${id} eliminata`);
    loadExpenses();
    loadOverview();
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ---------------------------------------------------------------------------
// 9. INSIGHTS & ANALYTICS SECTION
// ---------------------------------------------------------------------------
async function loadInsights() {
  try {
    let url = `/api/admin/insights?period=${state.period}`;
    if (state.insightsColorFilter !== "all") {
      url += `&color=${state.insightsColorFilter}`;
    }
    if (state.insightsSizeFilter !== "all") {
      url += `&size=${state.insightsSizeFilter}`;
    }
    if (state.period === "custom" && state.customStartDate && state.customEndDate) {
      url += `&start_date=${state.customStartDate}&end_date=${state.customEndDate}`;
    }

    let res;
    if (SB()) {
      const { startDate, endDate } = computeDateRange(state.period, state.customStartDate, state.customEndDate);
      res = await window.TavolaraSupabase.getInsightsData({
        startDate, endDate, color: state.insightsColorFilter, size: state.insightsSizeFilter
      });
    } else {
      res = await apiRequest(url);
    }
    state.insightsData = res;

    // 1. Color Stats
    renderColorStats(res.color_stats);

    // 2. Size Stats & Matrix Table
    renderSizeStats(res.size_stats);

    // 3. Commercial Stats
    renderCommercialStats(res.commercial_stats);

    // 4. Economic Stats
    renderEconomicStats(res.economic_stats);

  } catch (err) {
    showToast("Errore caricamento Insights: " + err.message, "error");
  }
}

function renderColorStats(colorStats) {
  document.getElementById("ins-navy-count").textContent = `${colorStats.navy_sold} capi`;
  document.getElementById("ins-navy-pct").textContent = `${colorStats.navy_percentage.toFixed(1)}%`;
  document.getElementById("ins-navy-bar").style.width = `${colorStats.navy_percentage}%`;

  document.getElementById("ins-white-count").textContent = `${colorStats.white_sold} capi`;
  document.getElementById("ins-white-pct").textContent = `${colorStats.white_percentage.toFixed(1)}%`;
  document.getElementById("ins-white-bar").style.width = `${colorStats.white_percentage}%`;

  // Donut chart
  const ctx = document.getElementById("chart-insights-color")?.getContext("2d");
  if (ctx && window.Chart) {
    if (charts.insightsColor) charts.insightsColor.destroy();

    const hasData = colorStats.total_shirts > 0;
    charts.insightsColor = new Chart(ctx, {
      type: "doughnut",
      data: {
        labels: colorStats.chart.labels,
        datasets: [{
          data: hasData ? colorStats.chart.values : [1, 1],
          backgroundColor: hasData ? ["#7DB4FF", "rgba(255,255,255,0.55)"] : ["rgba(255,255,255,0.07)", "rgba(255,255,255,0.07)"],
          borderWidth: 2,
          borderColor: "rgba(16,24,38,0.9)"
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "72%",
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 8, font: { size: 11.5 } } },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                if (!hasData) return "Nessuna vendita";
                return `${ctx.label}: ${ctx.raw} magliette`;
              }
            }
          }
        }
      }
    });
  }
}

function renderSizeStats(sizeStats) {
  // Best / Least Seller
  const bestEl = document.getElementById("ins-best-seller");
  const bestSub = document.getElementById("ins-best-seller-sub");
  if (sizeStats.best_seller) {
    bestEl.textContent = `Taglia ${sizeStats.best_seller.size}`;
    bestSub.textContent = `${sizeStats.best_seller.total} vendute (${sizeStats.best_seller.percentage.toFixed(1)}%)`;
  } else {
    bestEl.textContent = "—";
    bestSub.textContent = "Nessuna vendita";
  }

  const leastEl = document.getElementById("ins-least-seller");
  const leastSub = document.getElementById("ins-least-seller-sub");
  if (sizeStats.least_seller) {
    leastEl.textContent = `Taglia ${sizeStats.least_seller.size}`;
    leastSub.textContent = `${sizeStats.least_seller.total} vendute (${sizeStats.least_seller.percentage.toFixed(1)}%)`;
  } else {
    leastEl.textContent = "—";
    leastSub.textContent = "Nessuna vendita";
  }

  // Cross Matrix Table
  const tbody = document.getElementById("cross-matrix-tbody");
  if (tbody) {
    tbody.innerHTML = "";
    const matrix = sizeStats.cross_matrix;

    matrix.rows.forEach(r => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="fw-bold" style="color: var(--text-main); font-size: 15px;">${r.size}</td>
        <td><span style="font-weight: 600; color: #7DB4FF;">${r.navy}</span></td>
        <td><span style="font-weight: 600; color: #AAB3BF;">${r.white}</span></td>
        <td class="fw-bold" style="font-size: 14.5px;">${r.total}</td>
        <td>
          <div style="display: flex; align-items: center; justify-content: center; gap: 8px;">
            <div style="width: 70px; height: 6px; background: var(--border-main); border-radius: 3px; overflow: hidden;">
              <div style="width: ${r.percentage}%; height: 100%; background: #F7F8FA; border-radius: 3px;"></div>
            </div>
            <span style="font-size: 12px; font-weight: 600; color: var(--text-secondary);">${r.percentage.toFixed(1)}%</span>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    // Total Row
    const tot = matrix.total_row;
    const trTot = document.createElement("tr");
    trTot.className = "total-row";
    trTot.innerHTML = `
      <td>${tot.size}</td>
      <td style="color: #7DB4FF;">${tot.navy}</td>
      <td style="color: #AAB3BF;">${tot.white}</td>
      <td style="font-size: 16px;">${tot.total}</td>
      <td>100.0%</td>
    `;
    tbody.appendChild(trTot);
  }

  // Size Bar Chart
  const ctx = document.getElementById("chart-insights-size")?.getContext("2d");
  if (ctx && window.Chart) {
    if (charts.insightsSize) charts.insightsSize.destroy();

    const labels = sizeStats.cross_matrix.rows.map(r => r.size);
    const navyData = sizeStats.cross_matrix.rows.map(r => r.navy);
    const whiteData = sizeStats.cross_matrix.rows.map(r => r.white);

    charts.insightsSize = new Chart(ctx, {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            label: "Blu navy",
            data: navyData,
            backgroundColor: "#7DB4FF",
            borderRadius: 3
          },
          {
            label: "Bianca",
            data: whiteData,
            backgroundColor: "rgba(255,255,255,0.35)",
            borderRadius: 3
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "top", labels: { boxWidth: 8, font: { size: 11.5 } } }
        },
        scales: {
          x: { stacked: true, grid: { display: false } },
          y: {
            stacked: true,
            grid: { color: "rgba(255,255,255,0.10)" },
            ticks: { precision: 0 }
          }
        }
      }
    });
  }
}

function renderCommercialStats(comm) {
  document.getElementById("ins-comm-orders").textContent = comm.total_orders;
  document.getElementById("ins-comm-customers").textContent = comm.unique_customers;
  document.getElementById("ins-comm-shirts").textContent = comm.total_shirts_sold;
  document.getElementById("ins-comm-avg-qty").textContent = comm.avg_qty_per_order.toFixed(2);
  document.getElementById("ins-comm-aov").textContent = formatEuro(comm.avg_order_value);
  document.getElementById("ins-comm-revenue").textContent = formatEuro(comm.total_revenue);
}

function renderEconomicStats(econ) {
  document.getElementById("ins-econ-prod-cost").textContent = formatEuro(econ.production_cost);
  document.getElementById("ins-econ-trans-cost").textContent = formatEuro(econ.transport_cost);
  document.getElementById("ins-econ-pack-cost").textContent = formatEuro(econ.packaging_cost);
  document.getElementById("ins-econ-proof-cost").textContent = formatEuro(econ.proof_cost);

  document.getElementById("ins-econ-avg-cost").textContent = formatEuro(econ.avg_shirt_cost);
  document.getElementById("ins-econ-avg-rev").textContent = formatEuro(econ.avg_shirt_revenue);

  document.getElementById("ins-econ-gross-margin").textContent = formatEuro(econ.gross_margin_amount);
  document.getElementById("ins-econ-gross-margin-pct").textContent = `${econ.gross_margin_percentage.toFixed(1)}% sul fatturato`;

  const netEl = document.getElementById("ins-econ-net-profit");
  netEl.textContent = formatEuro(econ.estimated_profit);
  netEl.className = "kpi-value " + (econ.estimated_profit >= 0 ? "emerald-val" : "rose-val");
  document.getElementById("ins-econ-net-profit-pct").textContent = `${econ.profit_margin_percentage.toFixed(1)}% netto finale`;
}

// ---------------------------------------------------------------------------
// 9B. SOCI PROFIT VIEW (RIPARTIZIONE UTILI: PALA & LEO)
// ---------------------------------------------------------------------------
async function loadSociProfit() {
  try {
    const palaRatio = (state.sociRatio || 50) / 100;
    const leoRatio = 1 - palaRatio;

    let res = null;
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        res = await window.TavolaraSupabase.getPartnersProfit(state.period, state.customStartDate, state.customEndDate, palaRatio, leoRatio);
      } catch (sbErr) {
        throw sbErr;
      }
    }

    if (!res) {
      let url = `/api/admin/financial/partners?period=${state.period}&pala_ratio=${palaRatio}&leo_ratio=${leoRatio}`;
      if (state.period === "custom" && state.customStartDate && state.customEndDate) {
        url += `&start_date=${state.customStartDate}&end_date=${state.customEndDate}`;
      }
      res = await apiRequest(url);
    }

    state.sociData = res;

    // 1. Update Hero KPIs
    const k = res?.kpis || {};
    const totalProfit = k.total_profit ?? 0;
    const palaNet = k.pala?.total_profit ?? Math.round(totalProfit * palaRatio * 100) / 100;
    const leoNet = k.leo?.total_profit ?? Math.round(totalProfit * leoRatio * 100) / 100;

    const elTotalProfit = document.getElementById("soci-kpi-total-profit");
    if (elTotalProfit) {
      elTotalProfit.textContent = formatEuro(totalProfit);
      elTotalProfit.className = "kpi-value " + (totalProfit >= 0 ? "emerald-val" : "rose-val");
    }

    const elTotalDetail = document.getElementById("soci-kpi-total-detail");
    if (elTotalDetail) {
      elTotalDetail.textContent = `Fatturato: ${formatEuro(k.total_revenue || 0)} · Costi: ${formatEuro(k.total_costs || 0)}`;
    }

    const elTotalMargin = document.getElementById("soci-kpi-total-margin");
    if (elTotalMargin) {
      elTotalMargin.textContent = `Margine: ${Number(k.margin_percentage || 0).toFixed(1)}%`;
    }

    const elPalaProfit = document.getElementById("soci-kpi-pala-profit");
    if (elPalaProfit) elPalaProfit.textContent = formatEuro(palaNet);

    const elLeoProfit = document.getElementById("soci-kpi-leo-profit");
    if (elLeoProfit) elLeoProfit.textContent = formatEuro(leoNet);

    const elPalaSub = document.getElementById("soci-kpi-pala-sub");
    if (elPalaSub) {
      elPalaSub.textContent = `Incassato: ${formatEuro(k.pala?.collected_profit || 0)} · In attesa: ${formatEuro(k.pala?.pending_profit || 0)}`;
    }

    const elLeoSub = document.getElementById("soci-kpi-leo-sub");
    if (elLeoSub) {
      elLeoSub.textContent = `Incassato: ${formatEuro(k.leo?.collected_profit || 0)} · In attesa: ${formatEuro(k.leo?.pending_profit || 0)}`;
    }

    // Ratio badges
    const badgePalaRatio = document.getElementById("soci-badge-pala-ratio");
    if (badgePalaRatio) badgePalaRatio.textContent = `Quota ${Math.round(palaRatio * 100)}%`;

    const badgeLeoRatio = document.getElementById("soci-badge-leo-ratio");
    if (badgeLeoRatio) badgeLeoRatio.textContent = `Quota ${Math.round(leoRatio * 100)}%`;

    const indicator = document.getElementById("soci-ratio-indicator");
    if (indicator) indicator.textContent = `Quote ${Math.round(palaRatio * 100)}% Pala / ${Math.round(leoRatio * 100)}% Leo`;

    // 2. Update Pala Master Card
    const elPalaHero = document.getElementById("pala-hero-profit");
    if (elPalaHero) elPalaHero.textContent = formatEuro(palaNet);

    const elPalaColl = document.getElementById("pala-stat-collected");
    if (elPalaColl) elPalaColl.textContent = formatEuro(k.pala?.collected_profit || 0);

    const elPalaPend = document.getElementById("pala-stat-pending");
    if (elPalaPend) elPalaPend.textContent = formatEuro(k.pala?.pending_profit || 0);

    const elPalaShirts = document.getElementById("pala-stat-shirts");
    if (elPalaShirts) elPalaShirts.textContent = `${k.pala?.attributed_shirts || 0} capi`;

    const elPalaAvg = document.getElementById("pala-stat-avg");
    if (elPalaAvg) elPalaAvg.textContent = `${formatEuro(k.pala?.avg_profit_per_shirt || 0)} / capo`;

    const palaCardBadge = document.getElementById("pala-card-badge");
    if (palaCardBadge) palaCardBadge.textContent = `Quota ${Math.round(palaRatio * 100)}.0%`;

    const palaPctCollected = palaNet > 0 ? Math.min(100, Math.round(((k.pala?.collected_profit || 0) / palaNet) * 100)) : 0;
    const palaProgBar = document.getElementById("pala-progress-bar");
    if (palaProgBar) palaProgBar.style.width = `${palaPctCollected}%`;

    const palaProgColl = document.getElementById("pala-progress-collected-text");
    if (palaProgColl) palaProgColl.textContent = `Incassato: ${formatEuro(k.pala?.collected_profit || 0)} (${palaPctCollected}%)`;

    const palaProgPend = document.getElementById("pala-progress-pending-text");
    if (palaProgPend) palaProgPend.textContent = `In attesa: ${formatEuro(k.pala?.pending_profit || 0)}`;

    const palaExcelRef = document.getElementById("pala-excel-ref");
    if (palaExcelRef) palaExcelRef.textContent = formatEuro(res?.excel_reference?.pala_profit ?? 362.0);

    // 3. Update Leo Master Card
    const elLeoHero = document.getElementById("leo-hero-profit");
    if (elLeoHero) elLeoHero.textContent = formatEuro(leoNet);

    const elLeoColl = document.getElementById("leo-stat-collected");
    if (elLeoColl) elLeoColl.textContent = formatEuro(k.leo?.collected_profit || 0);

    const elLeoPend = document.getElementById("leo-stat-pending");
    if (elLeoPend) elLeoPend.textContent = formatEuro(k.leo?.pending_profit || 0);

    const elLeoShirts = document.getElementById("leo-stat-shirts");
    if (elLeoShirts) elLeoShirts.textContent = `${k.leo?.attributed_shirts || 0} capi`;

    const elLeoAvg = document.getElementById("leo-stat-avg");
    if (elLeoAvg) elLeoAvg.textContent = `${formatEuro(k.leo?.avg_profit_per_shirt || 0)} / capo`;

    const leoCardBadge = document.getElementById("leo-card-badge");
    if (leoCardBadge) leoCardBadge.textContent = `Quota ${Math.round(leoRatio * 100)}.0%`;

    const leoPctCollected = leoNet > 0 ? Math.min(100, Math.round(((k.leo?.collected_profit || 0) / leoNet) * 100)) : 0;
    const leoProgBar = document.getElementById("leo-progress-bar");
    if (leoProgBar) leoProgBar.style.width = `${leoPctCollected}%`;

    const leoProgColl = document.getElementById("leo-progress-collected-text");
    if (leoProgColl) leoProgColl.textContent = `Incassato: ${formatEuro(k.leo?.collected_profit || 0)} (${leoPctCollected}%)`;

    const leoProgPend = document.getElementById("leo-progress-pending-text");
    if (leoProgPend) leoProgPend.textContent = `In attesa: ${formatEuro(k.leo?.pending_profit || 0)}`;

    const leoExcelRef = document.getElementById("leo-excel-ref");
    if (leoExcelRef) leoExcelRef.textContent = formatEuro(res?.excel_reference?.leo_profit ?? 362.0);

    // 4. Render Charts
    renderSociCharts(res?.charts || {}, palaNet, leoNet, palaRatio, leoRatio);

    // 5. Render Orders Table
    renderSociOrdersTable(res?.orders || []);

    // 6. Recalculate Simulator with current ratio
    recalcSociSimulator();

  } catch (err) {
    showToast("Errore caricamento Utile Soci: " + err.message, "error");
  }
}

function renderSociCharts(chartsData, palaNet, leoNet, palaRatio, leoRatio) {
  if (!window.Chart) return;

  // Chart 1: Donut Distribution
  const ctxDonut = document.getElementById("chart-soci-donut");
  if (ctxDonut) {
    if (charts.sociDonut) charts.sociDonut.destroy();

    const pPala = Math.round(palaRatio * 100);
    const pLeo = Math.round(leoRatio * 100);

    charts.sociDonut = new Chart(ctxDonut, {
      type: "doughnut",
      data: {
        labels: [`Utile Andrea (Pala) ${pPala}%`, `Utile Leonardo (Leo) ${pLeo}%`],
        datasets: [{
          data: [palaNet > 0 ? palaNet : 50, leoNet > 0 ? leoNet : 50],
          backgroundColor: ["#7DB4FF", "#7DB4FF"],
          hoverBackgroundColor: ["#7DB4FF", "#A9CDFF"],
          borderWidth: 2,
          borderColor: "rgba(16,24,38,0.9)"
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "68%",
        plugins: {
          legend: {
            position: "bottom",
            labels: {
              usePointStyle: true,
              padding: 16,
              font: { size: 12, weight: "600" }
            }
          },
          tooltip: {
            callbacks: {
              label: (item) => ` ${item.label}: ${formatEuro(item.raw)}`
            }
          }
        }
      }
    });
  }

  // Chart 2: Timeline Evolution
  const ctxTimeline = document.getElementById("chart-soci-timeline");
  if (ctxTimeline) {
    if (charts.sociTimeline) charts.sociTimeline.destroy();

    const timeline = Array.isArray(chartsData?.timeline) ? chartsData.timeline : [];
    const labels = timeline.map(t => formatDate(t.date));
    const dataPala = timeline.map(t => t.cum_pala ?? t.pala_profit);
    const dataLeo = timeline.map(t => t.cum_leo ?? t.leo_profit);

    charts.sociTimeline = new Chart(ctxTimeline, {
      type: "bar",
      data: {
        labels: labels.length > 0 ? labels : ["Oggi"],
        datasets: [
          {
            label: "Quota Pala (Cumulativa)",
            data: dataPala.length > 0 ? dataPala : [palaNet],
            backgroundColor: "#7DB4FF",
            borderRadius: 6
          },
          {
            label: "Quota Leo (Cumulativa)",
            data: dataLeo.length > 0 ? dataLeo : [leoNet],
            backgroundColor: "#7DB4FF",
            borderRadius: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { grid: { display: false } },
          y: {
            grid: { color: "rgba(0,0,0,0.05)" },
            ticks: {
              callback: (val) => `${val} €`
            }
          }
        },
        plugins: {
          legend: {
            position: "bottom",
            labels: {
              usePointStyle: true,
              padding: 14
            }
          },
          tooltip: {
            callbacks: {
              label: (item) => ` ${item.dataset.label}: ${formatEuro(item.raw)}`
            }
          }
        }
      }
    });
  }
}

function renderSociOrdersTable(orders) {
  const tbody = document.getElementById("soci-orders-tbody");
  if (!tbody) return;

  const q = (state.sociOrdersSearch || "").toLowerCase().trim();
  const stFilter = state.sociOrdersStatus || "all";

  let filtered = (orders || []).filter(o => {
    if (q) {
      const matchCustomer = (o.customer_name || "").toLowerCase().includes(q);
      const matchOrder = (o.order_number || "").toLowerCase().includes(q);
      if (!matchCustomer && !matchOrder) return false;
    }
    if (stFilter === "paid" && !o.is_paid) return false;
    if (stFilter === "pending" && o.is_paid) return false;
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" style="text-align: center; padding: 32px; color: var(--text-muted);">
          Nessun ordine trovato per i filtri selezionati.
        </td>
      </tr>
    `;
    const countLabel = document.getElementById("soci-orders-count-label");
    if (countLabel) countLabel.textContent = "0 ordini";
    return;
  }

  let sumProfit = 0;
  let sumPala = 0;
  let sumLeo = 0;

  const rowsHtml = filtered.map(o => {
    sumProfit += o.profit || 0;
    sumPala += o.pala_share || 0;
    sumLeo += o.leo_share || 0;

    const statusBadge = o.is_paid
      ? `<span class="status-pill incassata">Incassato</span>`
      : `<span class="status-pill confermata">In attesa</span>`;

    return `
      <tr>
        <td><strong>${escapeHtml(o.order_number)}</strong></td>
        <td>${formatDate(o.date)}</td>
        <td>${escapeHtml(o.customer_name)}</td>
        <td><strong>${o.shirts_qty}</strong> capo</td>
        <td>${formatEuro(o.revenue)}</td>
        <td>${formatEuro(o.costs)}</td>
        <td><strong class="emerald-val">${formatEuro(o.profit)}</strong></td>
        <td><strong style="color: #F7F8FA;">${formatEuro(o.pala_share)}</strong></td>
        <td><strong style="color: #F7F8FA;">${formatEuro(o.leo_share)}</strong></td>
        <td>${statusBadge}</td>
      </tr>
    `;
  }).join("");

  tbody.innerHTML = rowsHtml;

  const countLabel = document.getElementById("soci-orders-count-label");
  if (countLabel) countLabel.textContent = `${filtered.length} ordini visualizzati`;

  const totalSumLabel = document.getElementById("soci-orders-total-sum");
  if (totalSumLabel) {
    totalSumLabel.innerHTML = `Totale Utile Registro: <strong>${formatEuro(sumProfit)}</strong> (Pala: <strong style="color: #F7F8FA;">${formatEuro(sumPala)}</strong> | Leo: <strong style="color: #F7F8FA;">${formatEuro(sumLeo)}</strong>)`;
  }
}

function initSociSimulator() {
  const simShirts = document.getElementById("sim-shirts-slider");
  const simPrice = document.getElementById("sim-price-slider");
  const simCost = document.getElementById("sim-cost-slider");
  const simExtra = document.getElementById("sim-extra-slider");

  if (!simShirts) return;

  const update = () => recalcSociSimulator();

  simShirts.addEventListener("input", update);
  simPrice.addEventListener("input", update);
  simCost.addEventListener("input", update);
  simExtra.addEventListener("input", update);

  document.querySelectorAll(".soci-preset-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".soci-preset-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");

      const preset = btn.dataset.preset;
      if (preset === "base") {
        simShirts.value = 65;
        simPrice.value = 25;
        simCost.value = 12;
        simExtra.value = 0;
      } else if (preset === "scale") {
        simShirts.value = 100;
        simPrice.value = 25;
        simCost.value = 11;
        simExtra.value = 0;
      } else if (preset === "summer") {
        simShirts.value = 250;
        simPrice.value = 30;
        simCost.value = 10.5;
        simExtra.value = 50;
      }
      recalcSociSimulator();
    });
  });

  recalcSociSimulator();
}

function recalcSociSimulator() {
  const simShirts = document.getElementById("sim-shirts-slider");
  const simPrice = document.getElementById("sim-price-slider");
  const simCost = document.getElementById("sim-cost-slider");
  const simExtra = document.getElementById("sim-extra-slider");

  if (!simShirts || !simPrice || !simCost || !simExtra) return;

  const shirts = parseInt(simShirts.value, 10) || 65;
  const price = parseFloat(simPrice.value) || 25.0;
  const cost = parseFloat(simCost.value) || 12.0;
  const extra = parseFloat(simExtra.value) || 0.0;

  document.getElementById("sim-shirts-display").textContent = `${shirts} capi`;
  document.getElementById("sim-price-display").textContent = `${price.toFixed(2)} €`;
  document.getElementById("sim-cost-display").textContent = `${cost.toFixed(2)} €`;
  document.getElementById("sim-extra-display").textContent = `${extra.toFixed(2)} €`;

  const totalRev = Math.round(shirts * price * 100) / 100;
  const totalCost = Math.round(((shirts * cost) + extra) * 100) / 100;
  const totalProfit = Math.round((totalRev - totalCost) * 100) / 100;

  const palaRatio = (state.sociRatio || 50) / 100;
  const leoRatio = 1 - palaRatio;

  const palaProfit = Math.round(totalProfit * palaRatio * 100) / 100;
  const leoProfit = Math.round(totalProfit * leoRatio * 100) / 100;

  document.getElementById("sim-res-revenue").textContent = formatEuro(totalRev);
  document.getElementById("sim-res-costs").textContent = formatEuro(totalCost);
  document.getElementById("sim-res-profit").textContent = formatEuro(totalProfit);
  document.getElementById("sim-res-pala").textContent = formatEuro(palaProfit);
  document.getElementById("sim-res-leo").textContent = formatEuro(leoProfit);
}

// ---------------------------------------------------------------------------
// 10. ORDERS VIEW (OPERATIVITÀ CLIENTI)
// ---------------------------------------------------------------------------
async function loadOrders() {
  try {
    let res = null;
    if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
      try {
        res = await window.TavolaraSupabase.getOrders({
          status: state.ordersStatusFilter,
          search: state.ordersSearchQuery
        });
      } catch (sbErr) {
        throw sbErr;
      }
    }

    if (!res) {
      let url = "/api/admin/orders";
      res = await apiRequest(url);
    }
    state.orders = res.orders || [];
    renderOrdersTable(state.orders);
  } catch (err) {
    showToast("Errore caricamento ordini: " + err.message, "error");
  }
}

function renderOrdersTable(orders) {
  const tbody = document.getElementById("orders-table-body");
  if (!tbody) return;
  tbody.innerHTML = "";

  // Scheda "Raggruppati": al posto della tabella mostra i gruppi di spedizione
  const grouped = state.ordersStatusFilter === "__grouped";
  const groupsView = document.getElementById("orders-groups-view");
  const tableWrap = document.getElementById("orders-table-wrapper");
  if (groupsView) groupsView.hidden = !grouped;
  if (tableWrap) tableWrap.hidden = grouped;
  if (grouped) {
    renderOrderGroups(orders);
    return;
  }

  // Filter by search & status
  const q = state.ordersSearchQuery.toLowerCase();
  const filtered = orders.filter(o => {
    if (state.ordersStatusFilter !== "all" && o.status !== state.ordersStatusFilter) return false;
    if (q) {
      const match = (o.order_number || "").toLowerCase().includes(q) ||
                    (o.customer_first_name || "").toLowerCase().includes(q) ||
                    (o.customer_last_name || "").toLowerCase().includes(q) ||
                    (o.customer_email || "").toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  // Sort orders descending (EXCEL-059, EXCEL-058 down to EXCEL-001)
  filtered.sort((a, b) => {
    const numA = parseInt((a.order_number || "").replace(/\D/g, ""), 10) || (a.id || 0);
    const numB = parseInt((b.order_number || "").replace(/\D/g, ""), 10) || (b.id || 0);
    return numB - numA;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 30px; color: var(--text-muted);">Nessun ordine trovato.</td></tr>`;
    return;
  }

  filtered.forEach(o => {
    const tr = document.createElement("tr");

    // Product summary
    const itemsSummary = (o.items || []).map(i => `${i.quantity}x ${i.color_name || (i.color === 'white' ? 'Bianca' : 'Blu navy')} (${i.size})`).join(", ") || "T-shirt";
    const customerDisplayName = (o.customer_name || `${o.customer_first_name || ''} ${o.customer_last_name || ''}`.trim()) || "Cliente";

    tr.innerHTML = `
      <td class="fw-bold order-num-cell">#${escapeHtml((o.order_number || "").replace(/^#/, ""))}</td>
      <td class="nowrap-cell">${formatDate(o.created_at ? o.created_at.substring(0, 10) : "")}</td>
      <td>
        <div style="font-weight: 600;">${escapeHtml(customerDisplayName)}</div>
        <div style="font-size: 11.5px; color: var(--text-muted);">${escapeHtml(o.customer_email || "")}</div>
        ${o.shipping_group ? `<button type="button" class="group-badge" data-group="${escapeHtml(o.shipping_group)}" title="Spedizione unita: apri il gruppo">📦 ${escapeHtml(o.shipping_group)}</button>` : ""}
      </td>
      <td><span style="font-size: 12.5px;">${escapeHtml(itemsSummary)}</span></td>
      <td class="order-delivery-cell">${renderOrderDelivery(o)}</td>
      <td style="text-align: right;" class="fw-bold nowrap-cell">${formatEuro(o.total_amount)}</td>
      <td>
        <select class="apple-input order-status-select" data-id="${o.id}" style="padding: 4px 8px; font-size: 12px; width: auto;">
          ${[
            "Ordine ricevuto",
            "Ordine confermato",
            "Ordine da pagare",
            "Ordine pagato",
            "In preparazione",
            "Spedito / Consegnato",
            "Annullato"
          ].map(st => `<option value="${st}" ${o.status === st ? "selected" : ""}>${st}</option>`).join("")}
        </select>
      </td>
      <td class="order-actions-cell">
        ${o.order_token && o.payment_status !== "pagato" ? `
        <button type="button" class="apple-btn apple-btn-primary apple-btn-sm btn-send-shipping-link" data-id="${o.id}" title="Manda al cliente il link per indirizzo e pagamento">
          📨 Invia link
        </button>` : ""}
        ${isPaid(o) && !isCancelled(o) ? `
        <button type="button" class="apple-btn apple-btn-primary apple-btn-sm btn-notify-shipped" data-id="${o.id}" title="Manda al cliente il messaggio di spedizione con tracking e QR">
          🚚 Avvisa spedizione
        </button>` : ""}
        <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm btn-quick-sync-order" data-id="${o.id}" title="Sincronizza nell'Attivo">
          ⚡ Sincronizza
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // Attach status change events
  tbody.querySelectorAll(".order-status-select").forEach(sel => {
    sel.addEventListener("change", async (e) => {
      const orderId = sel.dataset.id;
      const newStatus = sel.value;
      try {
        if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
          try {
            await window.TavolaraSupabase.updateOrderStatus(orderId, newStatus);
          } catch (sbErr) {
            throw sbErr;
          }
        }
        if (!SB()) await apiRequest(`/api/admin/orders/${orderId}/status`, "PATCH", { status: newStatus });
        showToast(`Stato ordine #${orderId} aggiornato a '${newStatus}'`);
        await loadOverview();
        await loadIncomes();
        await loadSociProfit();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  // Attach quick sync
  tbody.querySelectorAll(".btn-quick-sync-order").forEach(btn => {
    btn.addEventListener("click", async () => {
      const orderId = btn.dataset.id;
      try {
        btn.disabled = true;
        if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
          try {
            await window.TavolaraSupabase.syncOrderToIncome(orderId);
          } catch (sbErr) {
            throw sbErr;
          }
        }
        if (!SB()) await apiRequest(`/api/admin/incomes/sync-order/${orderId}`, "POST");
        showToast(`Ordine #${orderId} sincronizzato nell'Attivo`);
        btn.textContent = "✓ Sincronizzato";
        await loadOverview();
        await loadIncomes();
        await loadSociProfit();
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
      }
    });
  });

  // Link "spedizione e pagamento" per il cliente
  tbody.querySelectorAll(".btn-send-shipping-link").forEach(btn => {
    btn.addEventListener("click", () => {
      const o = orders.find(x => String(x.id) === btn.dataset.id);
      if (o) openShippingLinkDialog(o);
    });
  });

  // Messaggio "pacco spedito" con tracking e QR locker
  tbody.querySelectorAll(".btn-notify-shipped").forEach(btn => {
    btn.addEventListener("click", () => {
      const o = orders.find(x => String(x.id) === btn.dataset.id);
      if (o) openShippedMessageDialog([o]);
    });
  });

  // Badge 📦 → apre la scheda Raggruppati
  tbody.querySelectorAll(".group-badge").forEach(btn => {
    btn.addEventListener("click", () => showOrdersTab("__grouped"));
  });
}

// ---------------------------------------------------------------------------
// 10B. ORDINI RAGGRUPPATI (più ordini in un'unica spedizione)
// ---------------------------------------------------------------------------
const ORDER_STATUSES = [
  "Ordine ricevuto",
  "Ordine confermato",
  "Ordine da pagare",
  "Ordine pagato",
  "In preparazione",
  "Spedito / Consegnato",
  "Annullato"
];

function showOrdersTab(status) {
  state.ordersStatusFilter = status;
  document.querySelectorAll("#orders-status-filter .segment-item").forEach(b => {
    b.classList.toggle("active", b.dataset.status === status);
  });
  renderOrdersTable(state.orders);
}

function orderCustomerName(o) {
  return (o.customer_name || `${o.customer_first_name || ""} ${o.customer_last_name || ""}`.trim()) || "Cliente";
}

function orderShirtCount(o) {
  return (o.items || []).reduce((s, i) => s + (Number(i.quantity) || 0), 0);
}

function orderItemsShort(o) {
  return (o.items || []).map(i => `${i.quantity}x ${i.color_name || i.color || ""} ${i.size || ""}`.trim()).join(", ") || "T-shirt";
}

function existingShippingGroups() {
  return [...new Set(state.orders.map(o => o.shipping_group).filter(Boolean))].sort((a, b) => a.localeCompare(b, "it"));
}

async function saveShippingGroup(orderIds, groupName) {
  if (!SB()) {
    showToast("Raggruppare gli ordini richiede Supabase (accedi al gestionale).", "error");
    return false;
  }
  try {
    await window.TavolaraSupabase.setOrdersShippingGroup(orderIds, groupName);
    await loadOrders();
    return true;
  } catch (err) {
    showToast("Errore: " + err.message, "error");
    return false;
  }
}

function renderOrderGroups(orders) {
  const box = document.getElementById("orders-groups-view");
  if (!box) return;

  const q = state.ordersSearchQuery.toLowerCase();
  const groups = new Map();
  orders.forEach(o => {
    if (!o.shipping_group) return;
    if (!groups.has(o.shipping_group)) groups.set(o.shipping_group, []);
    groups.get(o.shipping_group).push(o);
  });

  let entries = [...groups.entries()];
  if (q) {
    entries = entries.filter(([name, list]) =>
      name.toLowerCase().includes(q) ||
      list.some(o => orderCustomerName(o).toLowerCase().includes(q) || (o.order_number || "").toLowerCase().includes(q)));
  }
  // Gruppi ancora da spedire prima, poi per nome
  const allShipped = list => list.every(o => o.status === "Spedito / Consegnato" || o.status === "Annullato");
  entries.sort((a, b) => (allShipped(a[1]) - allShipped(b[1])) || a[0].localeCompare(b[0], "it"));

  if (!entries.length) {
    box.innerHTML = `
      <div class="group-empty">
        <div style="font-size: 30px;">📦</div>
        <strong>${q ? "Nessun gruppo trovato." : "Nessuna spedizione unita per ora."}</strong>
        <span>Premi <b>Raggruppa</b>, scrivi il nome della persona che riceve il pacco e scegli gli ordini da spedire insieme.</span>
      </div>`;
    return;
  }

  box.innerHTML = entries.map(([name, list]) => {
    const active = list.filter(o => o.status !== "Annullato");
    const shirts = active.reduce((s, o) => s + orderShirtCount(o), 0);
    const total = active.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
    const shipPaid = active.reduce((s, o) => s + (Number(o.shipping_cost) || 0), 0);
    const paid = active.filter(o => o.payment_status === "pagato" || o.status === "Ordine pagato" || o.status === "Spedito / Consegnato").length;
    const dest = active.find(o => o.customer_confirmed_at && (o.locker_name || o.delivery_address));
    const destText = dest
      ? [DELIVERY_LABELS[dest.delivery_method] || "", dest.locker_name || [dest.delivery_address, dest.delivery_city].filter(Boolean).join(", ")].filter(Boolean).join(" · ")
      : "Indirizzo non ancora scelto";
    const done = allShipped(list);

    return `
      <article class="group-card${done ? " is-done" : ""}" data-group="${escapeHtml(name)}">
        <header class="group-head">
          <div>
            <h3 class="group-title">📦 ${escapeHtml(name)}${done ? ' <span class="group-pill good">Spedito</span>' : ""}</h3>
            <div class="group-meta">${active.length} ordini · ${shirts} magliette · ${formatEuro(total)} · pagati ${paid}/${active.length}</div>
            <div class="group-meta">Spedizione pagata dai clienti: <strong>${formatEuro(shipPaid)}</strong> · ${escapeHtml(destText)}</div>
          </div>
          <div class="group-actions">
            <select class="apple-input group-status-select" title="Cambia lo stato di tutti gli ordini del gruppo">
              <option value="">Stato di tutti…</option>
              ${ORDER_STATUSES.filter(s => s !== "Annullato").map(s => `<option value="${s}">${s}</option>`).join("")}
            </select>
            <button type="button" class="apple-btn apple-btn-primary apple-btn-sm" data-act="notify">🚚 Avvisa spedizione</button>
            <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" data-act="add">+ Aggiungi ordini</button>
            <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" data-act="rename">Rinomina</button>
            <button type="button" class="apple-btn apple-btn-secondary apple-btn-sm" data-act="ungroup">Sciogli</button>
          </div>
        </header>
        <ul class="group-orders">
          ${list.map(o => `
            <li class="${o.status === "Annullato" ? "is-cancelled" : ""}">
              <span class="fw-bold">#${escapeHtml((o.order_number || "").replace(/^#/, ""))}</span>
              <span class="group-cust">${escapeHtml(orderCustomerName(o))}</span>
              <span class="group-items">${escapeHtml(orderItemsShort(o))}</span>
              <span class="group-status">${escapeHtml(o.status || "")}</span>
              <span class="fw-bold nowrap-cell">${formatEuro(o.total_amount)}</span>
              <button type="button" class="group-remove" data-id="${o.id}" title="Togli dal gruppo">✕</button>
            </li>`).join("")}
        </ul>
      </article>`;
  }).join("");

  box.querySelectorAll(".group-card").forEach(card => {
    const name = card.dataset.group;
    const ids = orders.filter(o => o.shipping_group === name).map(o => o.id);

    card.querySelector('[data-act="add"]').onclick = () => openGroupOrdersDialog(name);
    card.querySelector('[data-act="notify"]').onclick = () =>
      openShippedMessageDialog(orders.filter(o => o.shipping_group === name && o.status !== "Annullato"));
    card.querySelector('[data-act="ungroup"]').onclick = async () => {
      if (!confirm(`Sciogliere il gruppo "${name}"? Gli ordini restano, tornano solo spedizioni separate.`)) return;
      if (await saveShippingGroup(ids, null)) showToast(`Gruppo "${name}" sciolto`);
    };
    card.querySelector('[data-act="rename"]').onclick = async () => {
      const next = (prompt("Nuovo nome del gruppo:", name) || "").trim();
      if (!next || next === name) return;
      if (await saveShippingGroup(ids, next)) showToast(`Gruppo rinominato in "${next}"`);
    };
    card.querySelectorAll(".group-remove").forEach(btn => {
      btn.onclick = async () => {
        if (await saveShippingGroup([btn.dataset.id], null)) showToast("Ordine tolto dal gruppo");
      };
    });
    card.querySelector(".group-status-select").onchange = async (e) => {
      const newStatus = e.target.value;
      if (!newStatus) return;
      const targets = orders.filter(o => o.shipping_group === name && o.status !== "Annullato" && o.status !== newStatus);
      if (!targets.length) { e.target.value = ""; return; }
      if (!confirm(`Segnare ${targets.length} ordini del gruppo "${name}" come "${newStatus}"?`)) { e.target.value = ""; return; }
      try {
        for (const o of targets) await window.TavolaraSupabase.updateOrderStatus(o.id, newStatus);
        showToast(`${targets.length} ordini aggiornati a "${newStatus}"`);
        await loadOrders();
        await loadOverview();
        await loadIncomes();
        await loadSociProfit();
      } catch (err) {
        showToast(err.message, "error");
        await loadOrders();
      }
    };
  });
}

function openGroupOrdersDialog(presetName = "") {
  let dlg = document.getElementById("group-orders-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "group-orders-dialog";
    dlg.className = "group-dialog";
    document.body.appendChild(dlg);
  }

  const groups = existingShippingGroups();
  const candidates = state.orders
    .filter(o => o.status !== "Annullato")
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  const selected = new Set(candidates.filter(o => presetName && o.shipping_group === presetName).map(o => String(o.id)));

  dlg.innerHTML = `
    <h3 style="margin: 0 0 4px; font-size: 18px;">📦 Raggruppa ordini</h3>
    <p class="group-dialog-hint">Scrivi il nome della persona che riceve il pacco e spunta gli ordini da spedire insieme.</p>
    <label class="form-label" for="group-name-input">Nome del gruppo</label>
    <input id="group-name-input" class="apple-input" list="group-name-list" placeholder="es. Marco Roma" value="${escapeHtml(presetName)}" autocomplete="off">
    <datalist id="group-name-list">${groups.map(g => `<option value="${escapeHtml(g)}"></option>`).join("")}</datalist>
    <input id="group-search-input" class="apple-input" type="search" placeholder="Cerca cliente o numero ordine…" style="margin-top: 12px;">
    <ul class="group-pick-list"></ul>
    <div class="group-dialog-actions">
      <button type="button" class="apple-btn apple-btn-secondary" data-act="close">Annulla</button>
      <button type="button" class="apple-btn apple-btn-primary" data-act="save">Raggruppa</button>
    </div>`;

  const list = dlg.querySelector(".group-pick-list");
  const nameInput = dlg.querySelector("#group-name-input");
  const searchInput = dlg.querySelector("#group-search-input");
  const saveBtn = dlg.querySelector('[data-act="save"]');

  const refreshSave = () => {
    const n = selected.size;
    saveBtn.textContent = n ? `Raggruppa ${n} ordin${n === 1 ? "e" : "i"}` : "Raggruppa";
    saveBtn.disabled = !n || !nameInput.value.trim();
  };

  const drawList = () => {
    const q = searchInput.value.trim().toLowerCase();
    const rows = candidates.filter(o => !q ||
      orderCustomerName(o).toLowerCase().includes(q) ||
      (o.order_number || "").toLowerCase().includes(q) ||
      (o.customer_email || "").toLowerCase().includes(q) ||
      (o.shipping_group || "").toLowerCase().includes(q));
    list.innerHTML = rows.length ? rows.map(o => {
      const id = String(o.id);
      const other = o.shipping_group && o.shipping_group !== nameInput.value.trim();
      return `
        <li>
          <label>
            <input type="checkbox" value="${id}" ${selected.has(id) ? "checked" : ""}>
            <span class="pick-main">
              <strong>${escapeHtml(orderCustomerName(o))}</strong>
              <span>#${escapeHtml((o.order_number || "").replace(/^#/, ""))} · ${escapeHtml(orderItemsShort(o))} · ${escapeHtml(DELIVERY_LABELS[o.delivery_method] || "")}</span>
              ${other ? `<span class="pick-warn">ora in 📦 ${escapeHtml(o.shipping_group)}: verrà spostato</span>` : ""}
            </span>
            <span class="pick-status">${escapeHtml(o.status || "")}</span>
          </label>
        </li>`;
    }).join("") : `<li class="pick-empty">Nessun ordine trovato.</li>`;
    list.querySelectorAll("input[type=checkbox]").forEach(cb => {
      cb.onchange = () => { cb.checked ? selected.add(cb.value) : selected.delete(cb.value); refreshSave(); };
    });
  };

  // Nome di un gruppo esistente → i suoi ordini compaiono già spuntati (si modifica quel gruppo)
  let editing = presetName;
  searchInput.oninput = drawList;
  nameInput.oninput = () => {
    const name = nameInput.value.trim();
    if (editing && editing !== name) {
      candidates.filter(o => o.shipping_group === editing).forEach(o => selected.delete(String(o.id)));
      editing = "";
    }
    if (!editing && groups.includes(name)) {
      editing = name;
      candidates.filter(o => o.shipping_group === name).forEach(o => selected.add(String(o.id)));
    }
    drawList();
    refreshSave();
  };
  dlg.querySelector('[data-act="close"]').onclick = () => dlg.close();
  saveBtn.onclick = async () => {
    const name = nameInput.value.trim();
    if (!name || !selected.size) return;
    saveBtn.disabled = true;
    const ok = await saveShippingGroup([...selected], name);
    if (ok) {
      // Modifica di un gruppo esistente: gli ordini deselezionati escono dal gruppo
      if (editing && editing === name) {
        const removed = candidates.filter(o => o.shipping_group === name && !selected.has(String(o.id))).map(o => o.id);
        if (removed.length) await saveShippingGroup(removed, null);
      }
      dlg.close();
      showToast(`Gruppo "${name}": ${selected.size} ordini in un'unica spedizione`);
      showOrdersTab("__grouped");
    } else {
      saveBtn.disabled = false;
    }
  };

  drawList();
  refreshSave();
  dlg.showModal();
  (presetName ? searchInput : nameInput).focus();
}

const DELIVERY_LABELS = { home: "Casa", locker: "Locker", hand: "A mano" };

function renderOrderDelivery(o) {
  const label = DELIVERY_LABELS[o.delivery_method] || o.delivery_method || "";
  if (!o.customer_confirmed_at) {
    return `<div class="delivery-line muted">${escapeHtml(label)}</div><div class="delivery-sub">in attesa del cliente</div>`;
  }
  const addr = [o.locker_name, o.delivery_address, [o.delivery_zip, o.delivery_city].filter(Boolean).join(" "), o.delivery_province]
    .filter(Boolean).join(", ");
  const pay = o.payment_method === "contanti" ? "Contanti" : "Bonifico";
  const claimed = o.payment_status === "in_attesa" ? " · <strong>dice di aver pagato</strong>" : "";
  return `
    <div class="delivery-line">✓ ${escapeHtml(label)} · ${pay}${claimed}</div>
    ${addr ? `<div class="delivery-sub delivery-addr" title="${escapeHtml(addr)}">${escapeHtml(addr)}</div>` : ""}
    ${o.customer_phone ? `<div class="delivery-sub">${escapeHtml(o.customer_phone)}</div>` : ""}`;
}

// Indirizzo pubblico del modulo spedizione (sottodominio del sito).
// In locale si usa il server di sviluppo, così i link si possono provare.
const PUBLIC_FORM_BASE = "https://ordini.tavolarawear.it";

function shippingLinkFor(o) {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
  const base = local ? window.location.origin : PUBLIC_FORM_BASE;
  return `${base}/spedizione/${encodeURIComponent(o.order_token)}`;
}

function openShippingLinkDialog(o) {
  const link = shippingLinkFor(o);
  const name = (o.customer_first_name || "").trim();
  const msg = `Ciao${name ? " " + name : ""}! Le tue magliette Tavolara Wear sono pronte 🌊\n` +
    `Da questo link puoi dirci dove spedirle e vedere come pagare:\n${link}`;
  const phone = (o.customer_phone || "").replace(/[^\d]/g, "");
  const waPhone = phone ? (phone.length === 10 && phone.startsWith("3") ? "39" + phone : phone) : "";
  const waUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`;

  let dlg = document.getElementById("shipping-link-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "shipping-link-dialog";
    dlg.style.cssText = "max-width: 460px; width: calc(100% - 32px); border: 0; border-radius: 18px; padding: 22px; box-shadow: 0 20px 60px rgba(0,0,0,.25);";
    document.body.appendChild(dlg);
  }
  dlg.innerHTML = `
    <h3 style="margin: 0 0 6px; font-size: 18px;">Link per ${escapeHtml(name || "il cliente")}</h3>
    <p style="margin: 0 0 14px; font-size: 13px; color: var(--text-muted);">
      Il cliente vede tutte le sue magliette, sceglie la consegna e trova i dati per pagare. Quando risponde, qui e nel foglio Google compaiono indirizzo e pagamento.
    </p>
    <textarea readonly class="apple-input" style="width: 100%; min-height: 110px; font-size: 13px; resize: vertical;">${escapeHtml(msg)}</textarea>
    <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px;">
      <a class="apple-btn apple-btn-primary" href="${escapeHtml(waUrl)}" target="_blank" rel="noopener" style="flex: 1; text-align: center; text-decoration: none;">Apri WhatsApp</a>
      <button type="button" class="apple-btn apple-btn-secondary" data-act="copy-msg" style="flex: 1;">Copia messaggio</button>
      <button type="button" class="apple-btn apple-btn-secondary" data-act="copy-link" style="flex: 1;">Copia solo link</button>
    </div>
    <button type="button" class="apple-btn apple-btn-secondary" data-act="close" style="width: 100%; margin-top: 10px;">Chiudi</button>`;
  const copy = async (txt, label) => {
    try {
      await navigator.clipboard.writeText(txt);
      showToast(label + " copiato");
    } catch (_) {
      showToast("Copia non riuscita: seleziona il testo a mano", "error");
    }
  };
  dlg.querySelector('[data-act="copy-msg"]').onclick = () => copy(msg, "Messaggio");
  dlg.querySelector('[data-act="copy-link"]').onclick = () => copy(link, "Link");
  dlg.querySelector('[data-act="close"]').onclick = () => dlg.close();
  dlg.showModal();
}

function waPhoneFor(o) {
  const phone = (o.customer_phone || "").replace(/[^\d]/g, "");
  return phone ? (phone.length === 10 && phone.startsWith("3") ? "39" + phone : phone) : "";
}

// Dal numero di spedizione (o da un link già pronto) al link di tracking InPost.
function inpostTrackingUrl(raw) {
  const v = String(raw || "").trim();
  if (!v) return "";
  if (/^https?:\/\//i.test(v)) return v;
  const num = v.replace(/\s+/g, "");
  return `https://inpost.it/trova-il-tuo-pacco?number=${encodeURIComponent(num)}`;
}

function shippingDestinationText(o) {
  if (!o) return "";
  if (o.delivery_method === "locker" && o.locker_name) {
    const where = [o.delivery_address, [o.delivery_zip, o.delivery_city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    return `Locker InPost ${o.locker_name}${where ? " (" + where + ")" : ""}`;
  }
  return [o.delivery_address, [o.delivery_zip, o.delivery_city].filter(Boolean).join(" "), o.delivery_province]
    .filter(Boolean).join(", ");
}

// Messaggio "il tuo pacco è stato spedito" per uno o più ordini (spedizione unita).
function openShippedMessageDialog(list) {
  if (!list || !list.length) return;
  const main = list.find(o => o.customer_confirmed_at && (o.locker_name || o.delivery_address)) || list[0];
  const name = (main.customer_first_name || "").trim();
  const isLocker = main.delivery_method === "locker";
  const active = list.filter(o => o.status !== "Annullato");
  const nums = active.map(o => "#" + String(o.order_number || o.id).replace(/^#/, ""));
  const orderRef = nums.length > 1 ? `I tuoi ordini Tavolara Wear ${nums.join(", ")}` : `Il tuo ordine Tavolara Wear ${nums[0] || ""}`.trim();
  const itemsText = active.flatMap(o => o.items || []).map(i =>
    `• ${i.quantity || 1}× T-shirt ${[i.color_name || i.color, i.size ? "taglia " + i.size : ""].filter(Boolean).join(", ")}`).join("\n") || "• T-shirt Tavolara Wear";
  const brandEmail = (state.config && state.config.brand_email) || "info@tavolarawear.it";
  const trackNumber = raw => { const v = String(raw || "").trim(); if (!v) return ""; if (/^https?:/i.test(v)) { try { return new URL(v).searchParams.get("number") || ""; } catch (_) { return ""; } } return v.replace(/\s+/g, ""); };

  let dlg = document.getElementById("shipped-msg-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "shipped-msg-dialog";
    dlg.style.cssText = "max-width: 480px; width: calc(100% - 32px); border: 0; border-radius: 18px; padding: 22px; box-shadow: 0 20px 60px rgba(0,0,0,.25);";
    document.body.appendChild(dlg);
  }
  const notShipped = list.filter(o => o.status !== "Spedito / Consegnato");
  dlg.innerHTML = `
    <h3 style="margin: 0 0 6px; font-size: 18px;">🚚 Avvisa ${escapeHtml(name || "il cliente")}</h3>
    <p style="margin: 0 0 14px; font-size: 13px; color: var(--text-muted);">
      ${list.length > 1 ? `Spedizione unita di ${list.length} ordini. ` : ""}Incolla il numero InPost: il messaggio si aggiorna da solo e puoi ritoccarlo prima di inviarlo.
    </p>
    ${isLocker ? `<div style="font-size: 12.5px; background: var(--surface-2, rgba(127,127,127,.12)); border-radius: 10px; padding: 8px 10px; margin-bottom: 12px;">
      Sull'etichetta InPost metti <strong>telefono ed email del cliente</strong>: così InPost gli manda da solo QR e PIN quando il pacco arriva.<br>
      ${escapeHtml(main.customer_phone || "telefono mancante")} · ${escapeHtml(main.customer_email || "email mancante")}
    </div>` : ""}
    <label style="display: block; font-size: 12.5px; font-weight: 600; margin-bottom: 4px;">Spedito a</label>
    <input class="apple-input" data-f="dest" style="width: 100%; margin-bottom: 10px;" value="${escapeHtml(shippingDestinationText(main))}" placeholder="Indirizzo o locker">
    <label style="display: block; font-size: 12.5px; font-weight: 600; margin-bottom: 4px;">Numero di spedizione InPost</label>
    <input class="apple-input" data-f="track" inputmode="numeric" autocomplete="off" style="width: 100%; margin-bottom: 4px;" placeholder="Incolla il numero (o il link) dall'etichetta">
    <div data-f="track-hint" style="font-size: 12px; color: var(--text-muted); margin-bottom: 10px; word-break: break-all;">Il link di tracking lo creo io dal numero.</div>
    <label style="display: block; font-size: 12.5px; font-weight: 600; margin-bottom: 4px;">QR per aprire il locker <span style="font-weight: 400; color: var(--text-muted);">(facoltativo, se ce l'hai tu)</span></label>
    <div style="display: flex; gap: 8px; align-items: center; margin-bottom: 6px;">
      <label class="apple-btn apple-btn-secondary apple-btn-sm" style="cursor: pointer; margin: 0;">📷 Allega immagine QR
        <input data-f="qr-file" type="file" accept="image/*" style="display: none;">
      </label>
      <img data-f="qr-preview" alt="QR allegato" style="display: none; width: 56px; height: 56px; object-fit: contain; border-radius: 8px; border: 1px solid var(--border, #ddd);">
      <button type="button" data-act="qr-remove" class="apple-btn apple-btn-secondary apple-btn-sm" style="display: none;">✕</button>
    </div>
    <input class="apple-input" data-f="qr" type="url" style="width: 100%; margin-bottom: 12px;" placeholder="…oppure incolla il link del QR">
    <textarea class="apple-input" data-f="msg" style="width: 100%; min-height: 220px; font-size: 13px; resize: vertical;"></textarea>
    ${main.customer_phone ? "" : '<p style="margin: 8px 0 0; font-size: 12.5px; color: var(--danger, #c0392b);">Nessun telefono salvato: WhatsApp si aprirà senza destinatario, sceglilo tu.</p>'}
    <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px;">
      <a class="apple-btn apple-btn-primary" data-act="wa" target="_blank" rel="noopener" style="flex: 1; text-align: center; text-decoration: none;">Apri WhatsApp</a>
      <button type="button" class="apple-btn apple-btn-secondary" data-act="copy" style="flex: 1;">Copia messaggio</button>
    </div>
    ${notShipped.length ? `<button type="button" class="apple-btn apple-btn-secondary" data-act="mark" style="width: 100%; margin-top: 10px;">✓ Segna ${notShipped.length > 1 ? notShipped.length + " ordini" : "ordine"} come "Spedito / Consegnato"</button>` : ""}
    <button type="button" class="apple-btn apple-btn-secondary" data-act="close" style="width: 100%; margin-top: 10px;">Chiudi</button>`;

  const f = k => dlg.querySelector(`[data-f="${k}"]`);
  const wa = dlg.querySelector('[data-act="wa"]');
  let edited = false;
  let qrFile = null;
  const build = () => {
    const dest = f("dest").value.trim();
    const track = inpostTrackingUrl(f("track").value);
    const qr = f("qr").value.trim();
    f("track-hint").textContent = track ? "→ " + track : "Il link di tracking lo creo io dal numero.";
    const num = trackNumber(f("track").value);
    const hand = main.delivery_method === "hand";
    const many = nums.length > 1;
    const verb = hand ? (many ? "sono pronti" : "è pronto") : (many ? "sono stati spediti" : "è stato spedito");
    let m = `Ciao${name ? " " + name : ""}! 🌊 ${orderRef} ${verb}!`;
    m += `\n\n👕 Nel pacco:\n${itemsText}`;
    if (dest && !hand) m += `\n\n📍 ${isLocker ? "Locker di ritiro" : "Indirizzo di consegna"}:\n${dest}`;
    if (track) m += `\n\n🚚 Segui la spedizione${num ? " (n. " + num + ")" : ""}:\n${track}`;
    if (!hand) m += `\n\n⏱️ Di solito arriva in pochi giorni lavorativi: dal link vedi in ogni momento dov'è.`;
    if (isLocker) {
      m += `\n\n🔓 Come ritirarlo:`;
      if (qrFile) m += `\n• Qui sotto trovi il QR per aprire il locker.`;
      if (qr) m += `\n• Il QR per aprire il locker è qui: ${qr}`;
      m += `\n• Quando il pacco è nel locker InPost ti manda un SMS e un'email con codice QR e PIN.`;
      m += `\n• Al locker scansiona il QR (o inserisci il codice + il tuo numero di telefono) e lo sportello si apre.`;
      m += `\n• Il locker è aperto 24 ore su 24: ritira il pacco entro la scadenza indicata nell'SMS, altrimenti torna indietro.`;
      m += `\n• Con l'app InPost hai il codice sempre a portata di mano.`;
    } else if (hand) {
      m += `\n\n🤝 Ci sentiamo qui per decidere quando e dove consegnartelo.`;
    }
    m += `\n\n💬 Per qualsiasi dubbio rispondi a questo messaggio o scrivici a ${brandEmail}.`;
    m += `\n\nGrazie per aver scelto Tavolara Wear! Se ti piacciono, mandaci una foto mentre le indossi 📸`;
    return m;
  };
  const syncWa = () => { wa.href = `https://wa.me/${waPhoneFor(main)}?text=${encodeURIComponent(f("msg").value)}`; };
  const refresh = () => { if (!edited) f("msg").value = build(); syncWa(); };
  ["dest", "track", "qr"].forEach(k => f(k).addEventListener("input", refresh));
  f("msg").addEventListener("input", () => { edited = true; syncWa(); });
  refresh();

  // Immagine del QR: si manda insieme al testo con la condivisione del telefono
  const qrPreview = f("qr-preview");
  const qrRemove = dlg.querySelector('[data-act="qr-remove"]');
  const setQr = file => {
    qrFile = file || null;
    if (qrPreview.src) URL.revokeObjectURL(qrPreview.src);
    qrPreview.src = qrFile ? URL.createObjectURL(qrFile) : "";
    qrPreview.style.display = qrRemove.style.display = qrFile ? "" : "none";
    wa.textContent = qrFile ? "Invia messaggio + QR" : "Apri WhatsApp";
    refresh();
  };
  f("qr-file").onchange = e => setQr(e.target.files[0]);
  qrRemove.onclick = () => { f("qr-file").value = ""; setQr(null); };
  wa.addEventListener("click", async e => {
    if (!qrFile) return; // solo testo: va il link wa.me
    e.preventDefault();
    const text = f("msg").value;
    try { await navigator.clipboard.writeText(text); } catch (_) {}
    const data = { files: [qrFile], text };
    if (navigator.canShare && navigator.canShare(data)) {
      try {
        await navigator.share(data);
      } catch (err) {
        if (err.name !== "AbortError") showToast("Condivisione non riuscita: " + err.message, "error");
      }
    } else {
      showToast("Questo browser non allega immagini: testo copiato, allega il QR a mano in WhatsApp", "error");
      window.open(wa.href, "_blank", "noopener");
    }
  });

  dlg.querySelector('[data-act="copy"]').onclick = async () => {
    try {
      await navigator.clipboard.writeText(f("msg").value);
      showToast("Messaggio copiato");
    } catch (_) {
      showToast("Copia non riuscita: seleziona il testo a mano", "error");
    }
  };
  const markBtn = dlg.querySelector('[data-act="mark"]');
  if (markBtn) markBtn.onclick = async () => {
    markBtn.disabled = true;
    try {
      for (const o of notShipped) {
        if (SB()) await window.TavolaraSupabase.updateOrderStatus(o.id, "Spedito / Consegnato");
        else await apiRequest(`/api/admin/orders/${o.id}/status`, "PATCH", { status: "Spedito / Consegnato" });
      }
      showToast(notShipped.length > 1 ? `${notShipped.length} ordini segnati come spediti` : "Ordine segnato come spedito");
      dlg.close();
      await loadOrders();
      await loadOverview();
    } catch (err) {
      showToast(err.message, "error");
      markBtn.disabled = false;
    }
  };
  dlg.querySelector('[data-act="close"]').onclick = () => dlg.close();
  dlg.showModal();
  f("track").focus();
}

// ---------------------------------------------------------------------------
// 11. CONFIG & STOCK SECTION
// ---------------------------------------------------------------------------
async function loadConfig() {
  try {
    if (SB()) {
      state.config = (await window.TavolaraSupabase.getConfig()) || {};
    } else {
      const cfgRes = await apiRequest("/api/admin/config");
      state.config = cfgRes.config || {};
    }

    document.getElementById("cfg-shirt-price").value = state.config.shirt_price || "";
    document.getElementById("cfg-shipping-locker").value = state.config.shipping_locker || "";
    document.getElementById("cfg-shipping-home").value = state.config.shipping_home || "";
    document.getElementById("cfg-shipping-hand").value = state.config.shipping_hand || "0.00";

    document.getElementById("cfg-bank-holder").value = state.config.bank_holder || "";
    document.getElementById("cfg-bank-iban").value = state.config.bank_iban || "";
    document.getElementById("cfg-bank-name").value = state.config.bank_name || "";

    // Load variants
    if (SB()) {
      state.variants = await window.TavolaraSupabase.getAdminVariants();
    } else {
      const varRes = await apiRequest("/api/admin/variants");
      state.variants = varRes.variants || [];
    }
    renderVariantsTable(state.variants);

  } catch (err) {
    showToast("Errore caricamento configurazione: " + err.message, "error");
  }
}

function renderVariantsTable(variants) {
  const tbody = document.getElementById("variants-table-body");
  if (!tbody) return;
  tbody.innerHTML = "";

  variants.forEach(v => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <span class="category-chip ${v.color === 'navy' ? 'trasporto' : 'imballaggio'}">
          ${escapeHtml(v.color_name)}
        </span>
      </td>
      <td class="fw-bold">${escapeHtml(v.size)}</td>
      <td>
        <span class="status-pill ${v.is_available ? 'incassata' : 'in-attesa'}">
          ${v.is_available ? "Disponibile per ordini" : "Esaurita / Disattivata"}
        </span>
      </td>
      <td>
        <input type="number" class="apple-input variant-stock-input" data-id="${v.id}" value="${v.stock_qty || 50}" style="width: 80px; padding: 4px 8px; font-size: 13px;">
      </td>
      <td style="text-align: right;">
        <button type="button" class="apple-btn ${v.is_available ? 'apple-btn-secondary' : 'apple-btn-emerald'} apple-btn-sm btn-toggle-variant" data-id="${v.id}" data-avail="${v.is_available}">
          ${v.is_available ? "Disattiva" : "Attiva"}
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll(".btn-toggle-variant").forEach(btn => {
    btn.addEventListener("click", async () => {
      const varId = btn.dataset.id;
      const currentAvail = btn.dataset.avail === "1" || btn.dataset.avail === "true";
      try {
        if (SB()) await window.TavolaraSupabase.updateVariantAvailability(varId, !currentAvail);
        else await apiRequest(`/api/admin/variants/${varId}`, "PATCH", { is_available: !currentAvail });
        showToast("Disponibilità taglia aggiornata");
        loadConfig();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  tbody.querySelectorAll(".variant-stock-input").forEach(inp => {
    inp.addEventListener("change", async () => {
      const varId = inp.dataset.id;
      const newQty = parseInt(inp.value) || 0;
      try {
        if (SB()) await window.TavolaraSupabase.updateVariantStock(varId, newQty);
        else await apiRequest(`/api/admin/variants/${varId}`, "PATCH", { stock_qty: newQty });
        showToast("Giacenza stock aggiornata");
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

// ---------------------------------------------------------------------------
// 12. INITIALIZATION & EVENT LISTENERS
// ---------------------------------------------------------------------------
async function loadExcelStatus() {
  try {
    let res = null;
    if (SB()) {
      const cfg = (await window.TavolaraSupabase.getConfig()) || {};
      state.config = { ...state.config, ...cfg };
      const linked = Boolean(cfg.excel_google_drive_url);
      res = {
        is_connected: linked,
        file_name: linked ? "Excel su Google Drive" : "Nessun Excel collegato",
        file_path: cfg.excel_google_drive_url || "Incolla il link del file Google Drive qui sotto",
        last_synced: cfg.excel_last_synced || "",
        orders_count: parseInt(cfg.excel_rows_count || "0", 10),
        total_revenue: parseFloat(cfg.excel_total_revenue || "0"),
        google_drive_url: cfg.excel_google_drive_url || ""
      };
    } else try {
      res = await apiRequest("/api/admin/excel/status");
    } catch (e) {
      console.info("[Admin] Stato Excel non disponibile:", e.message);
    }

    if (!res) return;

    state.excelStatus = res;
    // Update sidebar card
    const sideFilename = document.getElementById("side-excel-filename");
    const sideStats = document.getElementById("side-excel-stats");
    const sideBadge = document.getElementById("side-excel-badge");
    if (sideFilename) sideFilename.textContent = res.file_name;
    if (sideStats) {
      const t = res.last_synced ? new Date(res.last_synced).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }) : "";
      sideStats.textContent = res.is_connected ? `Aggiornato alle ${t} · ${res.orders_count} righe` : "Non collegato: clicca per collegarlo";
    }
    const sideDot = document.getElementById("side-excel-dot");
    if (sideDot) sideDot.className = "dot" + (res.is_connected ? "" : " warn");
    if (sideBadge) {
      sideBadge.textContent = res.is_connected ? "Live" : "Offline";
      sideBadge.className = `status-pill ${res.is_connected ? "incassata" : "in-attesa"}`;
    }

    // Update top header button
    const headerLabel = document.getElementById("header-excel-label");
    const headerDot = document.getElementById("header-excel-dot");
    if (headerLabel) {
      const t = res.last_synced ? new Date(res.last_synced).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }) : "";
      headerLabel.textContent = res.is_connected
        ? `Excel: ${res.orders_count} ordini${t ? " · " + t : ""}`
        : "Collega Excel";
    }
    if (headerDot) headerDot.style.background = res.is_connected ? "#059669" : "#d97706";

    // Update modal
    const modOrders = document.getElementById("excel-modal-orders-pill");
    const modFile = document.getElementById("excel-modal-filepath");
    const modLast = document.getElementById("excel-modal-last-synced");
    const modRev = document.getElementById("excel-modal-rev");
    const modCosts = document.getElementById("excel-modal-costs");
    const modProfit = document.getElementById("excel-modal-profit");
    const modPala = document.getElementById("excel-modal-pala");
    const modBizz = document.getElementById("excel-modal-bizz");

    if (modOrders) modOrders.textContent = `${res.orders_count} Ordini`;
    if (modFile) modFile.innerHTML = `Percorso: <code>${escapeHtml(res.file_path || res.file_name)}</code>`;
    if (modLast) modLast.textContent = `Ultima sincronizzazione: ${formatDate(res.last_synced ? res.last_synced.substring(0, 10) : "")} ${res.last_synced ? res.last_synced.substring(11, 19) : ""}`;
    if (modRev) modRev.textContent = formatEuro(res.total_revenue);
    if (modCosts) modCosts.textContent = formatEuro(res.total_costs);
    if (modProfit) modProfit.textContent = formatEuro(res.total_profit);
    if (modPala) modPala.textContent = formatEuro(res.pala_profit);
    if (modBizz) modBizz.textContent = formatEuro(res.bizz_profit);

    const googleInput = document.getElementById("google-drive-url-input");
    if (googleInput && res.google_drive_url && !googleInput.value) {
      googleInput.value = res.google_drive_url;
    }

  } catch (err) {
    console.error("Error loading Excel status:", err);
  }
}

function openExcelSyncModal() {
  loadExcelStatus();
  document.getElementById("modal-excel-sync")?.classList.add("active");
}

async function triggerExcelSync() {
  const btn = document.getElementById("btn-trigger-excel-sync");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Importo...";
  }
  try {
    const res = await apiRequest("/api/admin/excel/sync", "POST");
    showToast(`✓ Sincronizzati ${res.orders_synced} ordini dal file Excel!`);
    loadExcelStatus();
    loadOverview();
    if (state.currentView !== "overview") refreshCurrentView();
  } catch (err) {
    showToast("Errore sincronizzazione Excel: " + err.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "📥 Importa da Excel";
    }
  }
}

async function triggerExcelWrite() {
  const btn = document.getElementById("btn-trigger-excel-write");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Allineo su Excel...";
  }
  try {
    const res = await apiRequest("/api/admin/excel/sync-to-excel", "POST");
    showToast(res.message || "✓ Modifiche salvate nel file Excel!", "success");
    loadExcelStatus();
  } catch (err) {
    showToast("Errore scrittura Excel: " + err.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "📤 Allinea su Excel";
    }
  }
}

async function downloadLiveExcel() {
  try {
    if (SB()) state.token = (await window.TavolaraSupabase.getAccessToken()) || "";
    const res = await fetch("/api/admin/excel/download", { headers: { "Authorization": `Bearer ${state.token}` } });
    if (!res.ok) throw new Error(`Errore HTTP ${res.status}`);
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "tavolara_ordini.xlsx";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (err) {
    showToast("Download Excel non riuscito: " + err.message, "error");
  }
}

async function uploadExcelFile(file) {
  if (!file) return;
  if (!file.name.endsWith(".xlsx")) {
    showToast("Carica solo file in formato .xlsx", "error");
    return;
  }
  showToast(`Caricamento ${file.name} in corso...`);
  try {
    const buffer = await file.arrayBuffer();
    const res = await fetch("/api/admin/excel/upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Authorization": `Bearer ${SB() ? await window.TavolaraSupabase.getAccessToken() : state.token}`
      },
      body: buffer
    });
    const json = await res.json();
    if (json.success) {
      showToast(`✓ File ${file.name} caricato e sincronizzato! (${json.orders_synced} ordini)`);
      loadExcelStatus();
      loadOverview();
      refreshCurrentView();
    } else {
      showToast(json.message || "Errore durante il caricamento", "error");
    }
  } catch (err) {
    showToast("Errore upload file: " + err.message, "error");
  }
}

let _realtimeDebounceTimer = null;
function triggerRealtimeRefresh(message) {
  if (message) {
    showToast(message, "success");
  }
  if (_realtimeDebounceTimer) clearTimeout(_realtimeDebounceTimer);
  _realtimeDebounceTimer = setTimeout(() => {
    refreshCurrentView();
    loadExcelStatus();
  }, 300);
}

let _realtimeChannel = null;
function setupSupabaseRealtime() {
  if (!window.TavolaraSupabase || !window.TavolaraSupabase.isConfigured()) return;
  const client = window.TavolaraSupabase.client;
  if (!client || _realtimeChannel) return;

  try {
    _realtimeChannel = client.channel("tavolara_realtime_stream");

    // 1. Ascolto ordini (INSERT, UPDATE, DELETE)
    _realtimeChannel.on(
      "postgres_changes",
      { event: "*", schema: "public", table: "orders" },
      (payload) => {
        console.log("[Realtime Supabase] Ordine:", payload.eventType, payload.new || payload.old);
        if (payload.eventType === "INSERT" && !String(payload.new?.order_number || "").startsWith("EXCEL-")) {
          notifyNewOrder(payload.new);
          triggerRealtimeRefresh(null);
        } else {
          triggerRealtimeRefresh(null);
        }
      }
    );

    // 2. Ascolto transazioni / incassi effettivi (Attivo)
    _realtimeChannel.on(
      "postgres_changes",
      { event: "*", schema: "public", table: "transactions" },
      (payload) => {
        console.log("[Realtime Supabase] Movimento incasso:", payload.eventType);
        triggerRealtimeRefresh(null);
      }
    );

    // 3. Ascolto spese (Passivo nelle 4 categorie)
    _realtimeChannel.on(
      "postgres_changes",
      { event: "*", schema: "public", table: "expenses" },
      (payload) => {
        console.log("[Realtime Supabase] Spesa registrata:", payload.eventType);
        triggerRealtimeRefresh(null);
      }
    );

    _realtimeChannel.subscribe((status) => {
      console.log("[Realtime Supabase] Status connessione:", status);
      const statusText = document.getElementById("side-supabase-status");
      if (statusText && status === "SUBSCRIBED") {
        statusText.innerHTML = "Supabase DB · <span style='color:#10b981;font-weight:600;'>● Realtime attivo</span>";
      }
    });
  } catch (err) {
    console.warn("[Realtime Supabase] Errore inizializzazione:", err);
  }
}

// ---------------------------------------------------------------------------
// Excel su Google Drive -> Supabase: sincronizzazione automatica
// Chiunque dei due soci abbia il gestionale aperto aggiorna i dati per entrambi.
// ---------------------------------------------------------------------------
const DRIVE_SYNC_EVERY_MS = 3 * 60 * 1000;
let _driveSyncTimer = null;
let _driveSyncRunning = false;

async function syncDriveExcel({ silent = true } = {}) {
  if (!SB() || _driveSyncRunning) return;
  const url = state.config?.excel_google_drive_url;
  if (!url) return;
  _driveSyncRunning = true;
  setExcelHeaderLabel("Excel: aggiorno…", "#d97706");
  try {
    const res = await apiRequest("/api/admin/excel/sync-google", "POST", { url });
    const changed = (res.created || 0) + (res.updated || 0) + (res.removed || 0);
    if (changed > 0) {
      showToast(`Excel aggiornato: ${res.created} nuovi, ${res.updated} modificati, ${res.removed} rimossi`);
      refreshCurrentView();
    } else if (!silent) {
      showToast("Excel già allineato, nessuna modifica");
    }
    await loadExcelStatus();
  } catch (err) {
    setExcelHeaderLabel("Excel: errore sync", "#dc2626");
    if (!silent) showToast("Sincronizzazione Excel non riuscita: " + err.message, "error");
    console.warn("[Excel Drive] Sync non riuscita:", err);
  } finally {
    _driveSyncRunning = false;
  }
}

function setExcelHeaderLabel(text, color) {
  const headerLabel = document.getElementById("header-excel-label");
  const headerDot = document.getElementById("header-excel-dot");
  if (headerLabel) headerLabel.textContent = text;
  if (headerDot && color) headerDot.style.background = color;
}

function startDriveAutoSync() {
  if (!SB()) return;
  syncDriveExcel();
  if (_driveSyncTimer) return;
  _driveSyncTimer = setInterval(() => {
    if (!document.hidden && state.authenticated) syncDriveExcel();
  }, DRIVE_SYNC_EVERY_MS);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.authenticated) syncDriveExcel();
  });
}

let _periodicRefreshStarted = false;
function setupPeriodicRefresh() {
  if (_periodicRefreshStarted) return;
  _periodicRefreshStarted = true;

  // Gli aggiornamenti arrivano in tempo reale da Supabase; questo è solo un controllo di sicurezza
  setInterval(() => {
    if (!document.hidden && state.authenticated) refreshCurrentView();
  }, 60000);

  // Ricarica al ritorno sulla scheda (es. telefono sbloccato)
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.authenticated) refreshCurrentView();
  });
}

async function loadInitialData() {
  if (window.TavolaraSupabase) {
    await window.TavolaraSupabase.init();
    updateSupabaseStatusBadge();
    setupSupabaseRealtime();
  }
  setupPeriodicRefresh();
  if (!state._overviewWired) {
    state._overviewWired = true;
    setupNotifyBanner();
    document.getElementById("ov2-mark-paid")?.addEventListener("click", markSelectedPaid);
    document.getElementById("ov2-see-all")?.addEventListener("click", () => switchView("orders"));
    document.getElementById("ov2-goto-insights")?.addEventListener("click", () => switchView("insights"));
  }
  await loadExcelStatus();
  startDriveAutoSync();
  switchView("overview");
}

// Export CSV (Excel/Numbers: separatore ";" + BOM UTF-8), sempre dai dati live di Supabase
const LEGACY_EXPORT_URLS = {
  incomes: "/api/admin/financial/export-csv?type=incomes",
  expenses: "/api/admin/financial/export-csv?type=expenses",
  insights_matrix: "/api/admin/financial/export-csv?type=insights_matrix",
  orders: "/api/admin/export-csv",
  partners: "/api/admin/financial/export-csv?type=partners"
};

async function exportCsv(type) {
  if (!SB()) {
    window.location.href = LEGACY_EXPORT_URLS[type];
    return;
  }
  try {
    const T = window.TavolaraSupabase;
    let rows = [];
    if (type === "incomes") rows = (await T.getIncomes({ status: "all" }))?.incomes || [];
    else if (type === "expenses") rows = (await T.getExpenses({}))?.expenses || [];
    else if (type === "orders") rows = ((await T.getOrders())?.orders || []).map(o => {
      const { order_items, items, order_token, ...rest } = o;
      const list = items || order_items || [];
      return { ...rest, articoli: list.map(i => `${i.quantity}x ${i.color_name || i.color} ${i.size}`).join(", ") };
    });
    else if (type === "insights_matrix") {
      const m = state.insightsData?.size_stats?.cross_matrix;
      rows = m ? [...m.rows, m.total_row] : [];
    } else if (type === "partners") {
      const d = state.sociData || {};
      rows = Array.isArray(d.orders) ? d.orders : [d.summary || d];
    }
    if (!rows.length) {
      showToast("Nessun dato da esportare", "error");
      return;
    }
    const cols = [...new Set(rows.flatMap(r => Object.keys(r).filter(k => r[k] === null || typeof r[k] !== "object")))];
    const esc = (v) => {
      if (v === null || v === undefined) return "";
      const str = typeof v === "number" ? String(v).replace(".", ",") : String(v);
      return /[";\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    const csv = "\ufeff" + [cols.join(";"), ...rows.map(r => cols.map(c => esc(r[c])).join(";"))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `tavolara_${type}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    showToast("Export CSV scaricato");
  } catch (err) {
    showToast("Export non riuscito: " + err.message, "error");
  }
}

function updateSupabaseStatusBadge() {
  const badge = document.getElementById("side-supabase-badge");
  const proj = document.getElementById("side-supabase-project");
  const status = document.getElementById("side-supabase-status");
  if (!badge) return;

  if (window.TavolaraSupabase && window.TavolaraSupabase.isConfigured()) {
    badge.textContent = "Attivo";
    badge.className = "status-pill incassata";
    if (proj) proj.textContent = "Tavolara Wear (Cloud)";
    if (status) status.textContent = "Supabase DB · RLS Attivo";
  } else {
    badge.textContent = "Locale";
    badge.className = "status-pill in-attesa";
    if (proj) proj.textContent = "SQLite Fallback";
    if (status) status.textContent = "Verifica credenziali in .env";
  }
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

document.addEventListener("DOMContentLoaded", () => {
  // 1. Check Authentication on start
  checkAuth();

  // 2. Login Form & Button
  const handleLoginSubmit = (e) => {
    if (e) e.preventDefault();
    const pwdInput = document.getElementById("admin-pwd");
    const emailInput = document.getElementById("admin-email");
    const pwd = pwdInput ? pwdInput.value : "";
    const email = emailInput ? emailInput.value.trim() : "";
    if (pwd) {
      login(email, pwd);
    }
  };
  document.getElementById("login-form")?.addEventListener("submit", handleLoginSubmit);
  document.getElementById("btn-login")?.addEventListener("click", handleLoginSubmit);
  document.getElementById("admin-pwd")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      handleLoginSubmit(e);
    }
  });

  // 3. Logout Button
  document.getElementById("btn-logout")?.addEventListener("click", logout);

  // 4. Sidebar View Switchers
  document.querySelectorAll(".sidebar-link").forEach(link => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const view = link.dataset.view;
      if (view) switchView(view);
      // Mobile drawer close
      document.getElementById("sidebar")?.classList.remove("open");
    });
  });

  // Mobile bottom navigation bar view switchers
  document.querySelectorAll(".mobile-nav-btn[data-view]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      const view = btn.dataset.view;
      if (view) switchView(view);
    });
  });

  // Mobile menu more button (opens sidebar drawer)
  document.getElementById("mobile-bottom-more")?.addEventListener("click", (e) => {
    e.preventDefault();
    toggleMobileSidebar();
  });

  // Mobile menu toggle in top header
  document.getElementById("mobile-toggle")?.addEventListener("click", (e) => {
    e.preventDefault();
    toggleMobileSidebar();
  });

  // Tap on backdrop closes drawer
  document.getElementById("sidebar-backdrop")?.addEventListener("click", () => {
    closeMobileSidebar();
  });

  // Mobile Floating Action Button (FAB)
  const fabContainer = document.getElementById("mobile-fab-container");
  const fabMain = document.getElementById("mobile-fab-main");
  fabMain?.addEventListener("click", (e) => {
    e.stopPropagation();
    fabContainer?.classList.toggle("active");
  });

  document.getElementById("fab-add-income")?.addEventListener("click", () => {
    fabContainer?.classList.remove("active");
    openIncomeModal();
  });

  document.getElementById("fab-add-expense")?.addEventListener("click", () => {
    fabContainer?.classList.remove("active");
    openExpenseModal();
  });

  document.addEventListener("click", (e) => {
    if (fabContainer && !fabContainer.contains(e.target)) {
      fabContainer.classList.remove("active");
    }
  });

  // Force Update App button (clears Service Worker & HTTP caches)
  document.getElementById("btn-force-update")?.addEventListener("click", async () => {
    showToast("Aggiornamento dell'app in corso...");
    if ("caches" in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      } catch (err) {}
    }
    if ("serviceWorker" in navigator) {
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const reg of regs) {
          await reg.unregister();
        }
      } catch (err) {}
    }
    setTimeout(() => {
      window.location.href = window.location.pathname + "?t=" + Date.now();
    }, 400);
  });

  // 5. Time Period Filters
  document.querySelectorAll("#time-filter-control .segment-item").forEach(btn => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.period;
      setTimePeriod(p);
    });
  });

  document.getElementById("btn-apply-custom-date")?.addEventListener("click", () => {
    const s = document.getElementById("custom-date-start").value;
    const e = document.getElementById("custom-date-end").value;
    if (!s || !e) {
      showToast("Inserisci sia data inizio che data fine", "error");
      return;
    }
    state.customStartDate = s;
    state.customEndDate = e;
    refreshCurrentView();
  });

  // 6. Quick Action Header Buttons & Excel Sync
  document.getElementById("btn-quick-add-income")?.addEventListener("click", () => openIncomeModal());
  document.getElementById("btn-quick-add-expense")?.addEventListener("click", () => openExpenseModal());

  // Excel Modal Triggers
  document.getElementById("sidebar-excel-card")?.addEventListener("click", openExcelSyncModal);
  document.getElementById("btn-open-excel-modal")?.addEventListener("click", openExcelSyncModal);
  document.getElementById("btn-trigger-excel-sync")?.addEventListener("click", triggerExcelSync);
  document.getElementById("btn-trigger-excel-write")?.addEventListener("click", triggerExcelWrite);
  document.getElementById("btn-download-live-excel")?.addEventListener("click", downloadLiveExcel);

  // Google Drive Link Sync
  const btnGoogle = document.getElementById("btn-sync-google-drive");
  const inputGoogle = document.getElementById("google-drive-url-input");
  if (btnGoogle && inputGoogle) {
    btnGoogle.addEventListener("click", async () => {
      const url = inputGoogle.value.trim();
      if (!url) {
        showToast("Incolla prima il link di Google Drive o Google Fogli.", "error");
        return;
      }
      btnGoogle.disabled = true;
      btnGoogle.textContent = "Sincronizzo...";
      try {
        const res = await apiRequest("/api/admin/excel/sync-google", "POST", { url });
        if (SB()) {
          showToast(`✓ Excel collegato: ${res.orders_in_file} ordini nel file (${res.created} nuovi, ${res.updated} aggiornati, ${res.removed} rimossi)`);
          startDriveAutoSync();
        } else {
          showToast(`✓ Google Drive sincronizzato! ${res.orders_synced} ordini importati.`);
        }
        loadExcelStatus();
        refreshCurrentView();
      } catch (err) {
        showToast(`Errore Google Drive: ${err.message}`, "error");
      } finally {
        btnGoogle.disabled = false;
        btnGoogle.textContent = "Sincronizza";
      }
    });
  }

  // Drag & drop / file input for Excel upload
  const dropZone = document.getElementById("excel-drop-zone");
  const fileInput = document.getElementById("excel-file-input");
  if (dropZone && fileInput) {
    dropZone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) {
        uploadExcelFile(e.target.files[0]);
      }
    });

    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropZone.style.borderColor = "#0284c7";
      dropZone.style.background = "rgba(224, 242, 254, 0.5)";
    });
    dropZone.addEventListener("dragleave", () => {
      dropZone.style.borderColor = "rgba(203, 213, 225, 0.9)";
      dropZone.style.background = "rgba(248, 250, 252, 0.6)";
    });
    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropZone.style.borderColor = "rgba(203, 213, 225, 0.9)";
      dropZone.style.background = "rgba(248, 250, 252, 0.6)";
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        uploadExcelFile(e.dataTransfer.files[0]);
      }
    });
  }

  // 7. Incomes View Buttons
  document.getElementById("btn-add-income")?.addEventListener("click", () => openIncomeModal());
  document.getElementById("btn-sync-orders-income")?.addEventListener("click", openSyncOrdersModal);
  document.getElementById("btn-quick-collect-all")?.addEventListener("click", () => executeBulkOrdersSync("Incassata"));
  document.getElementById("btn-sync-all-incassati")?.addEventListener("click", () => executeBulkOrdersSync("Incassata"));
  document.getElementById("btn-sync-all-confermati")?.addEventListener("click", () => executeBulkOrdersSync("Confermata"));
  document.getElementById("form-income")?.addEventListener("submit", saveIncome);

  document.querySelectorAll("#incomes-status-filter .segment-item").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#incomes-status-filter .segment-item").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.incomeStatusFilter = btn.dataset.status;
      loadIncomes();
    });
  });

  document.getElementById("incomes-search")?.addEventListener("input", (e) => {
    state.incomeSearchQuery = e.target.value;
    loadIncomes();
  });

  document.getElementById("btn-export-incomes-csv")?.addEventListener("click", () => {
    exportCsv("incomes");
  });

  // 8. Expenses View Buttons & Category Switcher
  document.querySelectorAll("#expenses-category-tabs .segment-item").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#expenses-category-tabs .segment-item").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.expenseCategoryTab = btn.dataset.cat;
      
      const addTxt = document.getElementById("btn-add-expense-text");
      if (addTxt) {
        addTxt.textContent = state.expenseCategoryTab === "all" ? "Registra Spesa" : `+ Spesa ${state.expenseCategoryTab.toUpperCase()}`;
      }
      loadExpenses();
    });
  });

  document.getElementById("btn-add-expense")?.addEventListener("click", () => {
    openExpenseModal(null, state.expenseCategoryTab);
  });

  document.getElementById("form-expense")?.addEventListener("submit", saveExpense);

  document.getElementById("exp-cat")?.addEventListener("change", (e) => {
    updateExpenseModalFields(e.target.value);
  });

  // Dynamic price recalculations in modal
  ["exp-shirt-qty", "exp-shirt-unit", "exp-shirt-extra", "exp-pack-qty", "exp-pack-unit"].forEach(id => {
    document.getElementById(id)?.addEventListener("input", calcExpenseModalAmount);
  });

  document.getElementById("expenses-search")?.addEventListener("input", (e) => {
    state.expenseSearchQuery = e.target.value;
    loadExpenses();
  });

  document.getElementById("btn-export-expenses-csv")?.addEventListener("click", () => {
    exportCsv("expenses");
  });

  // 9. Insights Filter Switchers
  document.querySelectorAll("#insights-color-filter .segment-item").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#insights-color-filter .segment-item").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.insightsColorFilter = btn.dataset.color;
      loadInsights();
    });
  });

  document.querySelectorAll("#insights-size-filter .segment-item").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#insights-size-filter .segment-item").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.insightsSizeFilter = btn.dataset.size;
      loadInsights();
    });
  });

  document.getElementById("btn-export-matrix-csv")?.addEventListener("click", () => {
    exportCsv("insights_matrix");
  });

  // 10. Orders Filters & Actions
  document.querySelectorAll("#orders-status-filter .segment-item").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#orders-status-filter .segment-item").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.ordersStatusFilter = btn.dataset.status;
      renderOrdersTable(state.orders);
    });
  });

  document.getElementById("orders-search")?.addEventListener("input", (e) => {
    state.ordersSearchQuery = e.target.value;
    renderOrdersTable(state.orders);
  });

  document.getElementById("btn-export-orders-csv")?.addEventListener("click", () => {
    exportCsv("orders");
  });

  document.getElementById("btn-group-orders")?.addEventListener("click", () => {
    openGroupOrdersDialog();
  });

  // 10B. Partner Profit Sharing (Utile Soci) Listeners
  document.getElementById("btn-goto-soci-view")?.addEventListener("click", () => {
    switchView("soci");
  });

  document.querySelectorAll("#soci-ratio-selector .segment-item").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#soci-ratio-selector .segment-item").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const r = parseInt(btn.dataset.ratio, 10) || 50;
      state.sociRatio = r;
      loadSociProfit();
      if (state.overviewData) renderSociOverviewWidget(state.overviewData);
    });
  });

  document.getElementById("btn-export-soci-csv")?.addEventListener("click", () => {
    exportCsv("partners");
  });

  document.getElementById("btn-print-soci")?.addEventListener("click", () => {
    window.print();
  });

  document.getElementById("soci-orders-search")?.addEventListener("input", (e) => {
    state.sociOrdersSearch = e.target.value;
    if (state.sociData?.orders) renderSociOrdersTable(state.sociData.orders);
  });

  document.getElementById("soci-orders-filter-status")?.addEventListener("change", (e) => {
    state.sociOrdersStatus = e.target.value;
    if (state.sociData?.orders) renderSociOrdersTable(state.sociData.orders);
  });

  // Initialize simulator
  initSociSimulator();

  // 11. Config Forms
  document.getElementById("form-config-prices")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const prices = {
        shirt_price: document.getElementById("cfg-shirt-price").value,
        shipping_locker: document.getElementById("cfg-shipping-locker").value,
        shipping_home: document.getElementById("cfg-shipping-home").value,
        shipping_hand: document.getElementById("cfg-shipping-hand").value
      };
      if (SB()) await window.TavolaraSupabase.updateConfig(prices);
      else await apiRequest("/api/admin/config", "PUT", prices);
      showToast("Prezzi e tariffe salvati con successo");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("form-config-bank")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const bank = {
        bank_holder: document.getElementById("cfg-bank-holder").value,
        bank_iban: document.getElementById("cfg-bank-iban").value,
        bank_name: document.getElementById("cfg-bank-name").value
      };
      if (SB()) await window.TavolaraSupabase.updateConfig(bank);
      else await apiRequest("/api/admin/config", "PUT", bank);
      showToast("Coordinate bancarie salvate con successo");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("form-change-pwd")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const newPwd = document.getElementById("new-admin-pwd").value;
    try {
      if (newPwd.length < 10) throw new Error("La password deve avere almeno 10 caratteri.");
      if (SB()) await window.TavolaraSupabase.changeOwnPassword(newPwd);
      else await apiRequest("/api/admin/change-password", "POST", { new_password: newPwd });
      showToast("La tua password è stata modificata");
      document.getElementById("new-admin-pwd").value = "";
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // 12. Modal Close Buttons
  document.querySelectorAll("[data-close-modal]").forEach(btn => {
    btn.addEventListener("click", () => {
      const modalId = btn.dataset.closeModal;
      document.getElementById(modalId)?.classList.remove("active");
    });
  });

  // Close modals on clicking overlay backdrop
  document.querySelectorAll(".modal-overlay").forEach(overlay => {
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) {
        overlay.classList.remove("active");
      }
    });
  });

  // 13. Register PWA Service Worker with Automatic Live Updates
  if ("serviceWorker" in navigator) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!refreshing) {
        refreshing = true;
        console.log("[PWA] Nuovo controller attivo. Ricarico l'applicazione...");
        window.location.reload();
      }
    });

    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").then((reg) => {
        // Force check immediately
        reg.update();

        // Automatically check for new deployed versions
        reg.addEventListener("updatefound", () => {
          const newWorker = reg.installing;
          if (newWorker) {
            newWorker.addEventListener("statechange", () => {
              if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                console.log("[PWA] Nuova versione rilevata. Ricarico l'applicazione...");
                showToast("Nuovo aggiornamento installato! Ricarico...", "success");
                setTimeout(() => window.location.reload(), 600);
              }
            });
          }
        });
      }).catch((err) => {
        console.info("[PWA] Service Worker registration:", err);
      });
    });

    // Check for updates when user returns to the app
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        navigator.serviceWorker.getRegistration().then(reg => reg?.update());
      }
    });
  }
});
