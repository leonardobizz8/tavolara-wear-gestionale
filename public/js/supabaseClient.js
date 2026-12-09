/**
 * Tavolara Wear — Supabase Client Module
 * Provides unified, secure access to Supabase database for both
 * the customer order collection module and the partners admin dashboard.
 */

(function (window) {
  "use strict";

  const TavolaraSupabase = {
    client: null,
    config: null,
    isReady: false,
    initPromise: null,

    // Initialize client by safely loading config from server
    async init() {
      if (this.initPromise) return this.initPromise;

      this.initPromise = (async () => {
        try {
          const res = await fetch("/api/config");
          if (!res.ok) {
            console.warn("[Tavolara Supabase] Impossible caricare /api/config. Stato:", res.status);
            return false;
          }
          const data = await res.json();
          this.config = data;

          if (data.is_configured && data.supabase_url && data.supabase_anon_key && window.supabase) {
            this.client = window.supabase.createClient(data.supabase_url, data.supabase_anon_key, {
              auth: {
                persistSession: true,
                autoRefreshToken: true,
                detectSessionInUrl: false
              }
            });
            this.isReady = true;
            console.log("[Tavolara Supabase] Connessione attiva al database Tavolara Wear:", data.supabase_url);
            return true;
          } else {
            console.info("[Tavolara Supabase] Configurazione non completa o client CDN non disponibile. Modalità fallback attiva.");
            return false;
          }
        } catch (err) {
          console.warn("[Tavolara Supabase] Errore inizializzazione client:", err);
          return false;
        }
      })();

      return this.initPromise;
    },

    isConfigured() {
      return Boolean(this.isReady && this.client);
    },

    // -------------------------------------------------------------------------
    // AUTHENTICATION
    // -------------------------------------------------------------------------
    async adminLogin(password, email) {
      await this.init();
      if (!this.isConfigured()) {
        throw new Error("Supabase non è configurato");
      }
      const { data, error } = await this.client.auth.signInWithPassword({
        email: email.trim(),
        password: password
      });
      if (error) {
        throw error;
      }
      return data;
    },

    async adminLogout() {
      if (this.isConfigured()) {
        try {
          await this.client.auth.signOut();
        } catch (e) {
          console.warn("[Tavolara Supabase] Errore signOut:", e);
        }
      }
    },

    async getSession() {
      await this.init();
      if (!this.isConfigured()) return null;
      const { data } = await this.client.auth.getSession();
      return data?.session || null;
    },

    // -------------------------------------------------------------------------
    // PUBLIC CONFIG & VARIANTS
    // -------------------------------------------------------------------------
    async getPublicConfig() {
      await this.init();
      if (!this.isConfigured()) return null;

      const { data, error } = await this.client.from("config").select("key, value");
      if (error) throw error;

      const map = {};
      data.forEach(r => { map[r.key] = r.value; });

      const shirtPrice = map.shirt_price ? parseFloat(map.shirt_price) : null;
      const lockerPrice = map.shipping_locker ? parseFloat(map.shipping_locker) : null;
      const homePrice = map.shipping_home ? parseFloat(map.shipping_home) : null;
      const handPrice = map.shipping_hand ? parseFloat(map.shipping_hand) : 0.0;

      return {
        shirt_price: shirtPrice,
        shipping_locker: lockerPrice,
        shipping_home: homePrice,
        shipping_hand: handPrice,
        is_configured: Boolean(shirtPrice && shirtPrice > 0),
        has_bank_info: Boolean(map.bank_iban && map.bank_holder),
        bank_holder: map.bank_holder || "",
        bank_iban: map.bank_iban || "",
        bank_name: map.bank_name || "",
        bank_notes: map.bank_notes || "",
        brand_name: "Tavolara Wear",
        brand_instagram: map.brand_instagram || "@tavolara.wear",
        brand_site: "https://tavolarawear.it/",
        brand_email: map.brand_email || "info@tavolarawear.it",
        brand_phone: map.brand_phone || ""
      };
    },

    async getVariants() {
      await this.init();
      if (!this.isConfigured()) return null;

      const { data, error } = await this.client
        .from("product_variants")
        .select("id, product_id, color, color_code, size, sku, is_available, stock_qty")
        .order("color_code", { ascending: false })
        .order("id", { ascending: true });

      if (error) throw error;

      return data.map(v => ({
        id: v.id,
        product: "T-shirt Tavolara Wear",
        color: v.color_code,
        color_name: v.color === "Blu" ? "Blu navy" : v.color,
        size: v.size,
        sku: v.sku,
        is_available: v.is_available,
        stock_qty: v.stock_qty
      }));
    },

    async validateDiscount(code) {
      await this.init();
      if (!this.isConfigured()) return null;

      const { data, error } = await this.client.rpc("validate_discount_code", { p_code: code || "" });
      if (error) throw error;
      if (data && data.valid) {
        data.discount_value = parseFloat(data.discount_value);
      }
      return data;
    },

    // -------------------------------------------------------------------------
    // ORDER SUBMISSION (PUBLIC CHECKOUT)
    // -------------------------------------------------------------------------
    async submitOrder(formData) {
      await this.init();
      if (!this.isConfigured()) {
        throw new Error("Supabase non è attivo");
      }

      const deliveryDetails = formData.delivery_details || {};
      const colorCode = formData.color === "white" ? "white" : "navy";

      const pCustomer = {
        first_name: (formData.customer_first_name || "").trim(),
        last_name: (formData.customer_last_name || "").trim(),
        email: (formData.customer_email || "").trim().toLowerCase(),
        phone: (formData.customer_phone || "").trim(),
        delivery_address: deliveryDetails.address || "",
        delivery_zip: deliveryDetails.zip || "",
        delivery_city: deliveryDetails.city || "",
        delivery_province: deliveryDetails.province || ""
      };

      // Prezzi, numero ordine, token, causale e incasso vengono calcolati dal database
      const pOrder = {
        delivery_method: formData.delivery_method,
        locker_name: deliveryDetails.locker_name || "",
        delivery_address: deliveryDetails.address || "",
        delivery_zip: deliveryDetails.zip || "",
        delivery_city: deliveryDetails.city || "",
        delivery_province: deliveryDetails.province || "",
        delivery_notes: deliveryDetails.notes || "",
        hand_location: deliveryDetails.hand_location || "",
        hand_preferences: deliveryDetails.hand_preferences || "",
        discount_code: formData.discount_code || null
      };

      const pItems = [{
        color_code: colorCode,
        size: formData.size,
        quantity: parseInt(formData.quantity, 10) || 1
      }];

      const { data, error } = await this.client.rpc("create_tavolara_order", {
        p_customer: pCustomer,
        p_order: pOrder,
        p_items: pItems
      });

      if (error) {
        console.error("[Tavolara Supabase] Errore RPC create_tavolara_order:", error);
        // Errori di validazione del DB: messaggio leggibile per il cliente
        const err = new Error(error.message || "Impossibile registrare l'ordine.");
        err.isValidation = error.code === "P0001";
        throw err;
      }

      let cfg = null;
      try { cfg = await this.getPublicConfig(); } catch (e) {}
      return TavolaraSupabase.formatOrderResult(data, cfg);
    },

    // Converte {order, items} restituito dal DB nel formato usato dalla schermata di conferma
    formatOrderResult(data, cfg) {
      const o = (data && data.order) || {};
      const items = (data && data.items) || [];
      const first = items[0] || {};
      const qty = items.reduce((s, i) => s + (parseInt(i.quantity, 10) || 0), 0) || 1;
      const unit = parseFloat(o.shirt_price) || 0;
      const isWhite = first.color_code === "white";
      return {
        success: true,
        order_number: o.order_number,
        order_token: o.order_token,
        created_at: o.created_at,
        wire_causale: o.wire_causale,
        customer: {
          first_name: o.customer_first_name,
          last_name: o.customer_last_name,
          email: o.customer_email,
          phone: o.customer_phone
        },
        delivery: {
          method: o.delivery_method,
          details: {
            locker_name: o.locker_name, address: o.delivery_address, zip: o.delivery_zip,
            city: o.delivery_city, province: o.delivery_province, notes: o.delivery_notes,
            hand_location: o.hand_location, hand_preferences: o.hand_preferences
          }
        },
        product: {
          name: "T-shirt Tavolara Wear",
          color: isWhite ? "white" : "navy",
          color_name: isWhite ? "Bianca" : "Blu navy",
          size: first.size,
          quantity: qty
        },
        pricing: {
          unit_price: unit,
          subtotal: unit * qty,
          shipping_cost: parseFloat(o.shipping_cost) || 0,
          discount_code: o.discount_code,
          discount_amount: parseFloat(o.discount_amount) || 0,
          total_amount: parseFloat(o.total_amount) || 0
        },
        bank: {
          holder: o.bank_holder,
          iban: o.bank_iban,
          name: o.bank_name,
          causale: o.wire_causale,
          notes: cfg ? cfg.bank_notes : ""
        }
      };
    },

    async getOrderByToken(token) {
      await this.init();
      if (!this.isConfigured()) return null;

      const { data, error } = await this.client.rpc("get_order_by_token", { p_token: token });
      if (error) throw error;
      return data;
    },

    // -------------------------------------------------------------------------
    // ADMIN: ORDERS MANAGEMENT
    // -------------------------------------------------------------------------
    async getOrders(filters = {}) {
      await this.init();
      if (!this.isConfigured()) return null;

      let query = this.client
        .from("orders")
        .select("*, order_items(*)")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });

      if (filters.status && filters.status !== "all") {
        query = query.eq("status", filters.status);
      }

      if (filters.delivery && filters.delivery !== "all") {
        query = query.eq("delivery_method", filters.delivery);
      }

      if (filters.dateFrom) {
        query = query.gte("created_at", filters.dateFrom + "T00:00:00");
      }
      if (filters.dateTo) {
        query = query.lte("created_at", filters.dateTo + "T23:59:59");
      }

      const { data, error } = await query;
      if (error) throw error;

      // Map order items to match frontend structure
      let list = data.map(o => TavolaraSupabase._normalizeOrder(o));

      // Sort orders: Modulo Web orders first by date, then EXCEL orders descending (059 down to 001)
      list.sort((a, b) => {
        const isExcelA = (a.order_number || "").startsWith("EXCEL-");
        const isExcelB = (b.order_number || "").startsWith("EXCEL-");
        if (!isExcelA && isExcelB) return -1;
        if (isExcelA && !isExcelB) return 1;
        if (!isExcelA && !isExcelB) {
          return new Date(b.created_at || 0) - new Date(a.created_at || 0);
        }
        const numA = parseInt((a.order_number || "").replace(/\D/g, ""), 10) || (a.id || 0);
        const numB = parseInt((b.order_number || "").replace(/\D/g, ""), 10) || (b.id || 0);
        return numB - numA;
      });

      if (filters.search && filters.search.trim()) {
        const term = filters.search.trim().toLowerCase();
        list = list.filter(o =>
          (o.order_number && o.order_number.toLowerCase().includes(term)) ||
          (o.customer_first_name && o.customer_first_name.toLowerCase().includes(term)) ||
          (o.customer_last_name && o.customer_last_name.toLowerCase().includes(term)) ||
          (o.customer_email && o.customer_email.toLowerCase().includes(term))
        );
      }

      return { orders: list, count: list.length };
    },

    // ---- Pagamento e consegna sono due campi INDIPENDENTI (RPC riservate agli admin) ----
    _friendlyError(error) {
      const msg = error && error.message ? error.message : "Errore sconosciuto";
      let out;
      if (error && (error.code === "PGRST202" || /could not find the function/i.test(msg))) {
        out = new Error("Il database non è aggiornato: esegui su Supabase la migrazione 20261208_ordini_pagamento_consegna.sql.");
      } else if (error && error.code === "42501") {
        out = new Error("Non hai i permessi per questa operazione.");
      } else {
        out = new Error(msg);
      }
      out.code = error && error.code;
      out.isValidation = error && error.code === "P0001";
      return out;
    },

    _normalizeOrder(o) {
      if (!o) return o;
      const raw = o.order_items || o.items || [];
      return {
        ...o,
        order_items: raw,
        customer_name: `${o.customer_first_name || ""} ${o.customer_last_name || ""}`.trim(),
        items: raw.map(i => ({ ...i, color_name: i.color_name || (i.color === "Blu" ? "Blu navy" : i.color) }))
      };
    },

    async adminSetOrderState(orderId, changes) {
      await this.init();
      if (!this.isConfigured()) return null;
      const { data, error } = await this.client.rpc("admin_set_order_state", {
        p_order_id: Number(orderId),
        p_payment: changes.payment_status || null,
        p_fulfillment: changes.fulfillment_status || null
      });
      if (error) throw this._friendlyError(error);
      return this._normalizeOrder(data);
    },

    async adminSaveOrder(order, items, requestId) {
      await this.init();
      if (!this.isConfigured()) return null;
      const { data, error } = await this.client.rpc("admin_save_order", {
        p_order: order, p_items: items, p_request_id: requestId || null
      });
      if (error) throw this._friendlyError(error);
      return this._normalizeOrder(data);
    },

    async adminDeleteOrder(orderId) {
      await this.init();
      if (!this.isConfigured()) return null;
      const { data, error } = await this.client.rpc("admin_delete_order", { p_order_id: Number(orderId) });
      if (error) throw this._friendlyError(error);
      return data;
    },

    // Compatibilità con il vecchio menu unico: traduce lo stato storico nei due campi.
    async updateOrderStatus(orderId, newStatus) {
      const pay = { "Ordine pagato": "pagato", "Pagamento verificato": "pagato", "Ordine da pagare": "da_pagare" }[newStatus];
      const ful = { "Spedito / Consegnato": "consegnato", "In preparazione": "in_preparazione" }[newStatus];
      return this.adminSetOrderState(orderId, { payment_status: pay, fulfillment_status: ful });
    },

    // Ordini raggruppati: groupName = nome del gruppo (spedizione unica), null = togli dal gruppo.
    async setOrdersShippingGroup(orderIds, groupName) {
      await this.init();
      if (!this.isConfigured()) return null;
      const ids = (orderIds || []).map(Number).filter(Boolean);
      if (!ids.length) return [];
      const name = groupName ? String(groupName).trim() : null;

      const { data, error } = await this.client
        .from("orders")
        .update({ shipping_group: name || null, updated_at: new Date().toISOString() })
        .in("id", ids)
        .select("id, shipping_group");

      if (error) throw error;
      return data;
    },

    // -------------------------------------------------------------------------
    // ADMIN: ATTIVO (TRANSAZIONI / INCASSI EFFETTIVI)
    // -------------------------------------------------------------------------
    async getIncomes(filters = {}) {
      await this.init();
      if (!this.isConfigured()) return null;

      let query = this.client
        .from("transactions")
        .select("*")
        .order("date", { ascending: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });

      if (filters.status && filters.status !== "all") {
        query = query.eq("status", filters.status);
      }

      if (filters.startDate) {
        query = query.gte("date", filters.startDate);
      }
      if (filters.endDate) {
        query = query.lte("date", filters.endDate);
      }

      const { data, error } = await query;
      if (error) throw error;

      let list = (data || []).map(row => {
        const ref = row.reference || row.order_reference || "";
        return {
          ...row,
          reference: ref,
          order_reference: ref
        };
      });
      if (filters.search && filters.search.trim()) {
        const term = filters.search.trim().toLowerCase();
        list = list.filter(i =>
          (i.description && i.description.toLowerCase().includes(term)) ||
          (i.reference && i.reference.toLowerCase().includes(term)) ||
          (i.notes && i.notes.toLowerCase().includes(term))
        );
      }

      const collected = list.filter(i => i.status === "Incassata").reduce((s, i) => s + parseFloat(i.amount), 0);
      const confirmed = list.filter(i => i.status === "Confermata").reduce((s, i) => s + parseFloat(i.amount), 0);
      const pending = list.filter(i => i.status === "In attesa").reduce((s, i) => s + parseFloat(i.amount), 0);
      const total = collected + confirmed + pending;

      return {
        incomes: list,
        total,
        count: list.length,
        collected,
        confirmed,
        pending,
        summary: {
          total: Math.round(total * 100) / 100,
          collected: Math.round(collected * 100) / 100,
          confirmed: Math.round(confirmed * 100) / 100,
          pending: Math.round(pending * 100) / 100,
          count: list.length
        }
      };
    },

    async createIncome(payload) {
      await this.init();
      if (!this.isConfigured()) return null;

      const record = {
        description: payload.description.trim(),
        amount: parseFloat(payload.amount),
        date: payload.date || new Date().toISOString().slice(0, 10),
        payment_method: payload.payment_method || "Bonifico bancario",
        reference: payload.order_reference || payload.reference || "",
        order_id: payload.order_id ? parseInt(payload.order_id, 10) : null,
        status: payload.status || "Confermata",
        notes: payload.notes || ""
      };

      const { data, error } = await this.client
        .from("transactions")
        .insert(record)
        .select()
        .single();

      if (error) throw error;
      return { income: data };
    },

    async updateIncome(id, payload) {
      await this.init();
      if (!this.isConfigured()) return null;

      const record = {
        updated_at: new Date().toISOString()
      };
      if (payload.description) record.description = payload.description.trim();
      if (payload.amount !== undefined) record.amount = parseFloat(payload.amount);
      if (payload.date) record.date = payload.date;
      if (payload.payment_method) record.payment_method = payload.payment_method;
      if (payload.order_reference !== undefined) record.reference = payload.order_reference;
      if (payload.status) record.status = payload.status;
      if (payload.notes !== undefined) record.notes = payload.notes;

      const { data, error } = await this.client
        .from("transactions")
        .update(record)
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;

      // Bidirectional sync with order if linked
      if (payload.status && data) {
        const ordStatus = payload.status === "Incassata" ? "Ordine pagato" : (payload.status === "Confermata" ? "Ordine confermato" : "Ordine da pagare");
        const payStatus = payload.status === "Incassata" ? "pagato" : "da_pagare";
        const nowIso = new Date().toISOString();
        if (data.order_id) {
          this.client.from("orders").update({ status: ordStatus, payment_status: payStatus, updated_at: nowIso }).eq("id", data.order_id).then(() => {}).catch(() => {});
        }
        if (data.reference) {
          this.client.from("orders").update({ status: ordStatus, payment_status: payStatus, updated_at: nowIso }).eq("order_number", data.reference).then(() => {}).catch(() => {});
        }
      }

      return { income: data };
    },

    async deleteIncome(id) {
      await this.init();
      if (!this.isConfigured()) return null;

      const { error } = await this.client.from("transactions").delete().eq("id", id);
      if (error) throw error;
      return { success: true };
    },

    async syncOrderToIncome(orderId, targetStatus = "Incassata") {
      await this.init();
      if (!this.isConfigured()) return null;

      const ordIdNum = parseInt(orderId, 10);

      // Fetch order
      const { data: ord, error: ordErr } = await this.client
        .from("orders")
        .select("*")
        .eq("id", ordIdNum)
        .single();

      if (ordErr || !ord) throw new Error("Ordine non trovato");

      const nowIso = new Date().toISOString();
      const ordStatus = targetStatus === "Incassata" ? "Ordine pagato" : (targetStatus === "Confermata" ? "Ordine confermato" : "Ordine da pagare");
      const payStatus = targetStatus === "Incassata" ? "pagato" : "da_pagare";

      // Check if already in transactions by order_id or reference (order_number)
      let existing = null;
      try {
        let q = this.client.from("transactions").select("id");
        if (ord.order_number) {
          q = q.or(`order_id.eq.${ordIdNum},reference.eq.${ord.order_number}`);
        } else {
          q = q.eq("order_id", ordIdNum);
        }
        const { data: exData } = await q.maybeSingle();
        existing = exData;
      } catch (err) {
        const { data: exData } = await this.client.from("transactions").select("id").eq("order_id", ordIdNum).maybeSingle();
        existing = exData;
      }

      let incResult;
      if (existing) {
        const { data: updated, error: upErr } = await this.client
          .from("transactions")
          .update({
            status: targetStatus,
            amount: ord.total_amount,
            updated_at: nowIso
          })
          .eq("id", existing.id)
          .select()
          .single();
        if (upErr) throw upErr;
        incResult = updated;
      } else {
        const incomePayload = {
          description: `Ordine #${ord.order_number} — ${ord.customer_first_name} ${ord.customer_last_name}`,
          amount: ord.total_amount,
          date: (ord.created_at || nowIso).slice(0, 10),
          payment_method: "Bonifico bancario",
          reference: ord.order_number,
          order_id: ord.id,
          status: targetStatus,
          notes: `Sincronizzato da modulo ordini. Consegna: ${ord.delivery_method || 'a mano'}`
        };

        const { data: newInc, error: incErr } = await this.client
          .from("transactions")
          .insert(incomePayload)
          .select()
          .single();
        if (incErr) throw incErr;
        incResult = newInc;
      }

      // Synchronize order status
      await this.client
        .from("orders")
        .update({
          status: ordStatus,
          payment_status: payStatus,
          updated_at: nowIso
        })
        .eq("id", ordIdNum);

      return { success: true, message: `Ordine sincronizzato con stato '${targetStatus}'`, income: incResult };
    },

    async syncAllOrdersToIncomes(targetStatus = "Incassata") {
      await this.init();
      if (!this.isConfigured()) return null;

      const { data: orders, error: ordErr } = await this.client
        .from("orders")
        .select("*")
        .neq("status", "Annullato");
      if (ordErr) throw ordErr;

      const { data: txs, error: txErr } = await this.client
        .from("transactions")
        .select("id, order_id, reference");
      if (txErr) throw txErr;

      const txMap = {};
      (txs || []).forEach(t => {
        if (t.order_id) txMap[t.order_id] = t.id;
        if (t.reference) txMap[t.reference] = t.id;
      });

      const nowIso = new Date().toISOString();
      const ordStatus = targetStatus === "Incassata" ? "Ordine pagato" : (targetStatus === "Confermata" ? "Ordine confermato" : "Ordine da pagare");
      const payStatus = targetStatus === "Incassata" ? "pagato" : "da_pagare";

      // 1. Bulk update existing transactions
      const existingIds = (orders || []).map(o => txMap[o.id] || txMap[o.order_number]).filter(Boolean);
      const uniqueExistingIds = Array.from(new Set(existingIds));
      if (uniqueExistingIds.length > 0) {
        await this.client
          .from("transactions")
          .update({ status: targetStatus, updated_at: nowIso })
          .in("id", uniqueExistingIds);
      }

      // 2. Insert missing transactions
      const missingOrders = (orders || []).filter(o => !txMap[o.id] && !txMap[o.order_number]);
      if (missingOrders.length > 0) {
        const toInsert = missingOrders.map(ord => ({
          description: `Ordine #${ord.order_number} — ${ord.customer_first_name} ${ord.customer_last_name}`,
          amount: ord.total_amount,
          date: (ord.created_at || nowIso).slice(0, 10),
          payment_method: "Bonifico bancario",
          reference: ord.order_number,
          order_id: ord.id,
          status: targetStatus,
          notes: `Sincronizzato da modulo ordini. Consegna: ${ord.delivery_method || 'a mano'}`
        }));
        await this.client.from("transactions").insert(toInsert);
      }

      // 3. Update orders status
      const orderIds = (orders || []).map(o => o.id);
      if (orderIds.length > 0) {
        await this.client
          .from("orders")
          .update({ status: ordStatus, payment_status: payStatus, updated_at: nowIso })
          .in("id", orderIds);
      }

      return { success: true, count: orders.length, status: targetStatus };
    },

    // -------------------------------------------------------------------------
    // ADMIN: PASSIVO (USCITE & SPESE NELLE 4 CATEGORIE)
    // -------------------------------------------------------------------------
    async getExpenses(filters = {}) {
      await this.init();
      if (!this.isConfigured()) return null;

      let query = this.client
        .from("expenses")
        .select("*")
        .order("date", { ascending: false })
        .order("id", { ascending: false });

      if (filters.category && filters.category !== "all") {
        query = query.eq("category_code", filters.category);
      }
      if (filters.startDate) {
        query = query.gte("date", filters.startDate);
      }
      if (filters.endDate) {
        query = query.lte("date", filters.endDate);
      }

      const { data, error } = await query;
      if (error) throw error;

      let list = (data || []).map(e => ({
        ...e,
        category: e.category_code
      }));

      if (filters.search && filters.search.trim()) {
        const term = filters.search.trim().toLowerCase();
        list = list.filter(e =>
          (e.description && e.description.toLowerCase().includes(term)) ||
          (e.carrier && e.carrier.toLowerCase().includes(term)) ||
          (e.supplier && e.supplier.toLowerCase().includes(term)) ||
          (e.material_type && e.material_type.toLowerCase().includes(term))
        );
      }

      const breakdown = {
        magliette: 0,
        trasporto: 0,
        imballaggio: 0,
        altre: 0
      };
      let total = 0;
      let totalShipments = 0;
      let totalPackagingItems = 0;
      let totalShirtsPurchased = 0;

      list.forEach(e => {
        const amt = parseFloat(e.amount) || 0;
        total += amt;
        const code = e.category_code || e.category;
        if (breakdown[code] !== undefined) {
          breakdown[code] += amt;
        } else {
          breakdown.altre = (breakdown.altre || 0) + amt;
        }
        if (code === "trasporto") totalShipments += (parseInt(e.shipment_count, 10) || 1);
        if (code === "imballaggio") totalPackagingItems += (parseInt(e.quantity, 10) || 0);
        if (code === "magliette") totalShirtsPurchased += (parseInt(e.quantity, 10) || 0);
      });

      const avgUnitCost = totalShirtsPurchased > 0 ? (breakdown.magliette / totalShirtsPurchased) : 0.0;

      return {
        expenses: list,
        total: Math.round(total * 100) / 100,
        count: list.length,
        breakdown,
        summary: {
          total_amount: Math.round(total * 100) / 100,
          by_category: {
            magliette: Math.round(breakdown.magliette * 100) / 100,
            trasporto: Math.round(breakdown.trasporto * 100) / 100,
            imballaggio: Math.round(breakdown.imballaggio * 100) / 100,
            altre: Math.round(breakdown.altre * 100) / 100
          },
          category_metrics: {
            total_shipments: totalShipments,
            total_packaging_items: totalPackagingItems,
            total_shirts_purchased: totalShirtsPurchased,
            avg_unit_cost: Math.round(avgUnitCost * 100) / 100
          }
        }
      };
    },

    async createExpense(payload) {
      await this.init();
      if (!this.isConfigured()) return null;

      const record = {
        category_code: payload.category,
        description: payload.description.trim(),
        amount: parseFloat(payload.amount),
        date: payload.date || new Date().toISOString().slice(0, 10),
        carrier: payload.carrier || "",
        shipment_count: payload.shipment_count ? parseInt(payload.shipment_count, 10) : 1,
        shipment_type: payload.shipment_type || "singola",
        material_type: payload.material_type || "",
        quantity: payload.quantity ? parseInt(payload.quantity, 10) : 0,
        unit_cost: payload.unit_cost ? parseFloat(payload.unit_cost) : 0.0,
        proof_type: payload.proof_type || "",
        supplier: payload.supplier || "",
        extra_production_costs: payload.extra_production_costs ? parseFloat(payload.extra_production_costs) : 0.0,
        notes: payload.notes || ""
      };

      const { data, error } = await this.client
        .from("expenses")
        .insert(record)
        .select()
        .single();

      if (error) throw error;
      return { expense: { ...data, category: data.category_code } };
    },

    async updateExpense(id, payload) {
      await this.init();
      if (!this.isConfigured()) return null;

      const record = {
        updated_at: new Date().toISOString()
      };
      if (payload.category) record.category_code = payload.category;
      if (payload.description) record.description = payload.description.trim();
      if (payload.amount !== undefined) record.amount = parseFloat(payload.amount);
      if (payload.date) record.date = payload.date;
      if (payload.carrier !== undefined) record.carrier = payload.carrier;
      if (payload.shipment_count !== undefined) record.shipment_count = parseInt(payload.shipment_count, 10);
      if (payload.shipment_type !== undefined) record.shipment_type = payload.shipment_type;
      if (payload.material_type !== undefined) record.material_type = payload.material_type;
      if (payload.quantity !== undefined) record.quantity = parseInt(payload.quantity, 10);
      if (payload.unit_cost !== undefined) record.unit_cost = parseFloat(payload.unit_cost);
      if (payload.proof_type !== undefined) record.proof_type = payload.proof_type;
      if (payload.supplier !== undefined) record.supplier = payload.supplier;
      if (payload.extra_production_costs !== undefined) record.extra_production_costs = parseFloat(payload.extra_production_costs);
      if (payload.notes !== undefined) record.notes = payload.notes;

      const { data, error } = await this.client
        .from("expenses")
        .update(record)
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      return { expense: { ...data, category: data.category_code } };
    },

    async deleteExpense(id) {
      await this.init();
      if (!this.isConfigured()) return null;

      const { error } = await this.client.from("expenses").delete().eq("id", id);
      if (error) throw error;
      return { success: true };
    },

    // -------------------------------------------------------------------------
    // ADMIN: OVERVIEW FINANCIAL METRICS
    // -------------------------------------------------------------------------
    async getOverviewData(period = "all", customStart = null, customEnd = null) {
      await this.init();
      if (!this.isConfigured()) return null;

      // Compute date filters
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
        startDate = customStart;
        endDate = customEnd;
      }

      // 1. Fetch transactions (Attivo)
      const incRes = await this.getIncomes({ startDate, endDate });
      const totalIncomes = incRes?.total || 0;
      const collectedIncomes = (incRes?.collected || 0) + (incRes?.confirmed || 0);

      // 2. Fetch expenses (Passivo nelle 4 categorie)
      const expRes = await this.getExpenses({ startDate, endDate });
      const totalExpenses = expRes?.total || 0;

      // 3. Current balance & gross margin
      const currentBalance = totalIncomes - totalExpenses;
      const directProductionCost = (expRes?.breakdown?.magliette || 0);
      const grossProfit = totalIncomes > 0 ? (totalIncomes - directProductionCost) : -totalExpenses;
      const grossProfitMargin = totalIncomes > 0 ? ((grossProfit / totalIncomes) * 100) : 0;

      // 4. Fetch orders & shirts sold
      let ordQuery = this.client
        .from("orders")
        .select("id, total_amount, status, created_at, order_items(quantity)")
        .neq("status", "Annullato");

      if (startDate) ordQuery = ordQuery.gte("created_at", startDate + "T00:00:00");
      if (endDate) ordQuery = ordQuery.lte("created_at", endDate + "T23:59:59");

      const { data: ordersData } = await ordQuery;
      const activeOrders = ordersData || [];
      const ordersCount = activeOrders.length;

      let shirtsSold = 0;
      let orderTurnover = 0;
      activeOrders.forEach(o => {
        orderTurnover += parseFloat(o.total_amount) || 0;
        (o.order_items || []).forEach(it => {
          shirtsSold += (it.quantity || 0);
        });
      });

      // Quantity from expenses
      const purchasedShirts = (expRes?.expenses || [])
        .filter(e => e.category === "magliette" || e.category_code === "magliette")
        .reduce((s, e) => s + (parseInt(e.quantity, 10) || 0), 0);

      const expMagliette = expRes?.breakdown?.magliette || 0;
      const avgShirtCost = purchasedShirts > 0
        ? (expMagliette / purchasedShirts)
        : (shirtsSold > 0 && expMagliette > 0 ? (expMagliette / shirtsSold) : 0);

      const avgOrderRev = ordersCount > 0 ? (orderTurnover / ordersCount) : 0;

      // 5. Generate daily time series for charts
      const timeSeries = this._buildTimeSeries(incRes?.incomes || [], expRes?.expenses || [], activeOrders, startDate, endDate);

      const cashflowTimeline = timeSeries.map(d => ({
        date: d.date,
        incomes: d.incomes,
        expenses: d.expenses
      }));

      const balanceTimeline = timeSeries.map(d => ({
        date: d.date,
        balance: d.balance
      }));

      const salesTimeline = timeSeries.map(d => ({
        date: d.date,
        orders: d.orders || (d.shirts > 0 ? 1 : 0),
        shirts: d.shirts || 0,
        revenue: d.incomes || 0
      }));

      const expensesByCategory = {
        labels: ["Magliette", "Trasporto", "Imballaggio", "Altre Spese"],
        values: [
          expRes?.breakdown?.magliette || 0,
          expRes?.breakdown?.trasporto || 0,
          expRes?.breakdown?.imballaggio || 0,
          expRes?.breakdown?.altre || 0
        ],
        colors: ["#1F364D", "#3B7A9E", "#A76B29", "#64748B"]
      };

      const kpis = {
        total_incomes: Math.round(totalIncomes * 100) / 100,
        total_expenses: Math.round(totalExpenses * 100) / 100,
        current_balance: Math.round(currentBalance * 100) / 100,
        gross_profit: Math.round(grossProfit * 100) / 100,
        gross_profit_margin: Math.round(grossProfitMargin * 10) / 10,
        total_shirts_sold: shirtsSold,
        shirts_sold: shirtsSold,
        total_orders_count: ordersCount,
        orders_count: ordersCount,
        avg_shirt_cost: Math.round(avgShirtCost * 100) / 100,
        average_shirt_cost: Math.round(avgShirtCost * 100) / 100,
        avg_order_revenue: Math.round(avgOrderRev * 100) / 100,
        average_order_revenue: Math.round(avgOrderRev * 100) / 100,
        incomes_breakdown: {
          total: incRes?.total || 0,
          collected: incRes?.collected || 0,
          confirmed: incRes?.confirmed || 0,
          pending: incRes?.pending || 0,
          count: incRes?.count || 0
        },
        expenses_breakdown: {
          magliette: expRes?.breakdown?.magliette || 0,
          trasporto: expRes?.breakdown?.trasporto || 0,
          imballaggio: expRes?.breakdown?.imballaggio || 0,
          altre: expRes?.breakdown?.altre || 0,
          count: expRes?.count || 0
        }
      };

      return {
        kpis,
        charts: {
          cashflow_timeline: cashflowTimeline,
          balance_timeline: balanceTimeline,
          expenses_by_category: expensesByCategory,
          sales_timeline: salesTimeline
        },
        time_series: timeSeries,
        date_range: {
          period: period,
          start: startDate,
          end: endDate
        }
      };
    },

    _buildTimeSeries(incomes, expenses, orders, startDate, endDate) {
      const dayMap = {};

      const getDayKey = (dStr) => (dStr || "").slice(0, 10);

      incomes.forEach(i => {
        const k = getDayKey(i.date);
        if (!k) return;
        if (!dayMap[k]) dayMap[k] = { date: k, income: 0, expense: 0, shirts: 0, orders: 0, balance: 0 };
        dayMap[k].income += parseFloat(i.amount) || 0;
      });

      expenses.forEach(e => {
        const k = getDayKey(e.date);
        if (!k) return;
        if (!dayMap[k]) dayMap[k] = { date: k, income: 0, expense: 0, shirts: 0, orders: 0, balance: 0 };
        dayMap[k].expense += parseFloat(e.amount) || 0;
      });

      orders.forEach(o => {
        const k = getDayKey(o.created_at);
        if (!k) return;
        if (!dayMap[k]) dayMap[k] = { date: k, income: 0, expense: 0, shirts: 0, orders: 0, balance: 0 };
        dayMap[k].orders += 1;
        (o.order_items || []).forEach(it => {
          dayMap[k].shirts += (it.quantity || 0);
        });
      });

      const sortedDays = Object.keys(dayMap).sort();
      let runningBalance = 0;
      return sortedDays.map(d => {
        const item = dayMap[d];
        runningBalance += (item.income - item.expense);
        return {
          date: d,
          incomes: item.income,
          expenses: item.expense,
          shirts: item.shirts,
          orders: item.orders,
          balance: runningBalance
        };
      });
    },

    // -------------------------------------------------------------------------
    // ADMIN: INSIGHTS & ANALYTICS (TAGLIE, COLORI, REDDITIVITÀ)
    // -------------------------------------------------------------------------
    async getInsightsData(filters = {}) {
      await this.init();
      if (!this.isConfigured()) return null;

      const { startDate, endDate, color, size } = filters;
      const SIZES_ORDER = ["S", "M", "L", "XL", "XXL", "3XL"];
      const normSize = (s) => {
        let v = (s || "M").toUpperCase().trim();
        if (v === "2XL") v = "XXL";
        if (v === "XXXL") v = "3XL";
        return v;
      };
      const normColor = (it) => (it.color_code === "white" || (it.color || "").toLowerCase().includes("bianc")) ? "white" : "navy";

      let oq = this.client
        .from("orders")
        .select("id, created_at, customer_email, total_amount, status, order_items(color, color_code, size, quantity, total_price)")
        .neq("status", "Annullato");
      if (startDate) oq = oq.gte("created_at", startDate + "T00:00:00");
      if (endDate) oq = oq.lte("created_at", endDate + "T23:59:59");

      let eq = this.client.from("expenses").select("amount, category_code, quantity, date");
      if (startDate) eq = eq.gte("date", startDate);
      if (endDate) eq = eq.lte("date", endDate);

      let tq = this.client.from("transactions").select("amount, date").eq("type", "incasso");
      if (startDate) tq = tq.gte("date", startDate);
      if (endDate) tq = tq.lte("date", endDate);

      const [oRes, eRes, tRes] = await Promise.all([oq, eq, tq]);
      if (oRes.error) throw oRes.error;
      if (eRes.error) throw eRes.error;
      if (tRes.error) throw tRes.error;
      const orders = oRes.data || [];

      // Statistiche commerciali (rispettano i filtri colore/taglia)
      const matchesFilter = (it) =>
        (!color || color === "all" || normColor(it) === color) &&
        (!size || size === "all" || normSize(it.size) === normSize(size));
      const ordersMatched = new Set();
      const customers = new Set();
      let shirtsSold = 0;
      let turnover = 0;
      orders.forEach(o => {
        const items = (o.order_items || []).filter(matchesFilter);
        if (!items.length) return;
        ordersMatched.add(o.id);
        customers.add((o.customer_email || "").toLowerCase());
        shirtsSold += items.reduce((s, i) => s + (i.quantity || 0), 0);
        turnover += parseFloat(o.total_amount) || 0;
      });
      const totalOrders = ordersMatched.size;

      // Colore e matrice taglia x colore (senza filtri, come prima)
      const matrix = {};
      SIZES_ORDER.forEach(sz => { matrix[sz] = { navy: 0, white: 0, total: 0 }; });
      let navySold = 0, whiteSold = 0;
      const trend = {};
      orders.forEach(o => {
        const day = (o.created_at || "").slice(0, 10);
        if (!trend[day]) trend[day] = { date: day, orders: 0, shirts: 0, revenue: 0 };
        trend[day].orders += 1;
        trend[day].revenue += parseFloat(o.total_amount) || 0;
        (o.order_items || []).forEach(it => {
          const q = it.quantity || 0;
          const c = normColor(it);
          const sz = normSize(it.size);
          if (c === "white") whiteSold += q; else navySold += q;
          if (!matrix[sz]) matrix[sz] = { navy: 0, white: 0, total: 0 };
          matrix[sz][c] += q;
          matrix[sz].total += q;
          trend[day].shirts += q;
        });
      });
      const totalShirts = navySold + whiteSold;
      const pct = (v) => totalShirts > 0 ? Math.round(v / totalShirts * 1000) / 10 : 0;

      const crossRows = SIZES_ORDER.map(sz => ({ size: sz, ...matrix[sz], percentage: pct(matrix[sz].total) }));
      const sorted = [...crossRows].sort((a, b) => b.total - a.total);

      // Economia
      const exp = { total: 0, trasporto: 0, imballaggio: 0, prove: 0, magliette: 0, purchasedQty: 0 };
      (eRes.data || []).forEach(e => {
        const amt = parseFloat(e.amount) || 0;
        exp.total += amt;
        if (exp[e.category_code] !== undefined) exp[e.category_code] += amt;
        if (e.category_code === "magliette") exp.purchasedQty += e.quantity || 0;
      });
      const totalIncomes = (tRes.data || []).reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
      const r2 = (v) => Math.round(v * 100) / 100;
      const productionCost = r2(exp.magliette + exp.prove);
      const avgShirtCost = exp.purchasedQty > 0 ? r2(exp.magliette / exp.purchasedQty)
        : (totalShirts > 0 && exp.magliette > 0 ? r2(exp.magliette / totalShirts) : 0);
      const grossMargin = r2(turnover - productionCost);
      const baseRev = totalIncomes > 0 ? totalIncomes : turnover;
      const profit = r2(baseRev - exp.total);

      return {
        color_stats: {
          navy_sold: navySold,
          white_sold: whiteSold,
          total_shirts: totalShirts,
          navy_percentage: pct(navySold),
          white_percentage: pct(whiteSold),
          chart: { labels: ["Blu navy", "Bianca"], values: [navySold, whiteSold], colors: ["#003760", "#E2E8F0"] }
        },
        size_stats: {
          sizes: crossRows.map(r => ({ size: r.size, quantity: r.total, percentage: r.percentage })),
          best_seller: sorted[0] && sorted[0].total > 0 ? sorted[0] : null,
          least_seller: sorted[sorted.length - 1] || null,
          cross_matrix: {
            rows: crossRows,
            total_row: { size: "TOTALE", navy: navySold, white: whiteSold, total: totalShirts, percentage: totalShirts > 0 ? 100 : 0 }
          }
        },
        commercial_stats: {
          total_orders: totalOrders,
          unique_customers: customers.size,
          total_shirts_sold: shirtsSold,
          avg_qty_per_order: totalOrders > 0 ? r2(shirtsSold / totalOrders) : 0,
          avg_order_value: totalOrders > 0 ? r2(turnover / totalOrders) : 0,
          total_revenue: r2(turnover),
          sales_trend: Object.values(trend).sort((a, b) => a.date.localeCompare(b.date)).map(t => ({ ...t, revenue: r2(t.revenue) }))
        },
        economic_stats: {
          production_cost: productionCost,
          transport_cost: r2(exp.trasporto),
          packaging_cost: r2(exp.imballaggio),
          proof_cost: r2(exp.prove),
          avg_shirt_cost: avgShirtCost,
          avg_shirt_revenue: totalShirts > 0 ? r2(turnover / totalShirts) : 0,
          gross_margin_amount: grossMargin,
          gross_margin_percentage: turnover > 0 ? Math.round(grossMargin / turnover * 1000) / 10 : 0,
          estimated_profit: profit,
          profit_margin_percentage: baseRev > 0 ? Math.round(profit / baseRev * 1000) / 10 : 0
        }
      };
    },

    // Config completa (solo admin) come mappa chiave -> valore
    async getConfig() {
      await this.init();
      if (!this.isConfigured()) return null;
      const { data, error } = await this.client.from("config").select("key, value");
      if (error) throw error;
      const map = {};
      (data || []).forEach(r => { map[r.key] = r.value; });
      return map;
    },

    async getAdminVariants() {
      await this.init();
      if (!this.isConfigured()) return null;
      const { data, error } = await this.client
        .from("product_variants")
        .select("id, color, color_code, size, sku, is_available, stock_qty")
        .order("color_code", { ascending: false })
        .order("id", { ascending: true });
      if (error) throw error;
      return (data || []).map(v => ({
        ...v,
        color: v.color_code,
        color_name: v.color === "Blu" ? "Blu navy" : v.color
      }));
    },

    async getActivityLog(limit = 50) {
      await this.init();
      if (!this.isConfigured()) return [];
      const { data, error } = await this.client
        .from("activity_log")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return data || [];
    },

    async getCurrentAdmin() {
      await this.init();
      if (!this.isConfigured()) return null;
      const { data: { user } } = await this.client.auth.getUser();
      if (!user) return null;
      const { data: isAdmin, error } = await this.client.rpc("is_admin");
      if (error || isAdmin !== true) return null;
      const { data: profile } = await this.client.from("profiles").select("full_name, role").eq("id", user.id).maybeSingle();
      return { id: user.id, email: user.email, full_name: profile?.full_name || user.email, role: profile?.role };
    },

    async getAccessToken() {
      await this.init();
      if (!this.isConfigured()) return null;
      const { data } = await this.client.auth.getSession();
      return data?.session?.access_token || null;
    },

    async changeOwnPassword(newPassword) {
      await this.init();
      const { error } = await this.client.auth.updateUser({ password: newPassword });
      if (error) throw error;
    },

    // -------------------------------------------------------------------------
    // ADMIN: VARIANTS & CONFIG MANAGEMENT
    // -------------------------------------------------------------------------
    async updateVariantAvailability(id, isAvailable) {
      await this.init();
      if (!this.isConfigured()) return null;

      const { data, error } = await this.client
        .from("product_variants")
        .update({ is_available: isAvailable, updated_at: new Date().toISOString() })
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    async updateVariantStock(id, stockQty) {
      await this.init();
      if (!this.isConfigured()) return null;

      const { data, error } = await this.client
        .from("product_variants")
        .update({ stock_qty: parseInt(stockQty, 10), updated_at: new Date().toISOString() })
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    async updateConfig(keyValues) {
      await this.init();
      if (!this.isConfigured()) return null;

      const rows = Object.entries(keyValues).map(([k, v]) => ({
        key: k,
        value: String(v),
        updated_at: new Date().toISOString()
      }));

      const { error } = await this.client
        .from("config")
        .upsert(rows);

      if (error) throw error;
      return { success: true };
    },

    async getPartnersProfit(period = "all", customStart = null, customEnd = null, palaRatio = 0.5, leoRatio = 0.5) {
      await this.init();
      if (!this.isConfigured()) return null;

      const ov = await this.getOverviewData(period, customStart, customEnd);
      if (!ov) return null;

      const totalProfit = ov.kpis?.current_balance ?? ((ov.kpis?.total_incomes || 0) - (ov.kpis?.total_expenses || 0));
      const totalRev = ov.kpis?.total_incomes || 0;
      const totalCosts = ov.kpis?.total_expenses || 0;
      const totalShirts = ov.kpis?.total_shirts_sold || 0;
      const totalOrders = ov.kpis?.total_orders_count || 0;

      const palaNet = Math.round(totalProfit * palaRatio * 100) / 100;
      const leoNet = Math.round(totalProfit * leoRatio * 100) / 100;

      let ordQuery = this.client
        .from("orders")
        .select("id, order_number, total_amount, status, created_at, customer_first_name, customer_last_name, delivery_method, order_items(quantity, unit_price)")
        .neq("status", "Annullato")
        .order("created_at", { ascending: false });

      if (ov.date_range?.start) ordQuery = ordQuery.gte("created_at", ov.date_range.start + "T00:00:00");
      if (ov.date_range?.end) ordQuery = ordQuery.lte("created_at", ov.date_range.end + "T23:59:59");

      const { data: ordersData } = await ordQuery;
      const orders = (ordersData || []).map(o => {
        const qty = (o.order_items || []).reduce((s, it) => s + (it.quantity || 0), 0) || 1;
        const rev = parseFloat(o.total_amount) || 0;
        const costs = Math.round(qty * 12.0 * 100) / 100;
        const profit = Math.round((rev - costs) * 100) / 100;
        const isPaid = ["pagamento verificato", "completato", "consegnato", "incassata", "pagato"].includes((o.status || "").toLowerCase());
        const customerName = `${o.customer_first_name || ""} ${o.customer_last_name || ""}`.trim() || "Cliente";

        return {
          id: o.id,
          order_number: o.order_number || `ORD-${o.id}`,
          date: (o.created_at || "").slice(0, 10),
          created_at: o.created_at,
          customer_name: customerName,
          shirts_qty: qty,
          revenue: rev,
          costs: costs,
          profit: profit,
          pala_share: Math.round(profit * palaRatio * 100) / 100,
          leo_share: Math.round(profit * leoRatio * 100) / 100,
          status: isPaid ? "Incassato" : "In attesa",
          is_paid: isPaid,
          delivery_method: o.delivery_method || "a mano"
        };
      });

      const palaShirts = Math.round(totalShirts * palaRatio);
      const leoShirts = totalShirts - palaShirts;

      return {
        period,
        date_range: ov.date_range,
        ratios: { pala: palaRatio, leo: leoRatio },
        kpis: {
          total_revenue: totalRev,
          total_costs: totalCosts,
          total_profit: totalProfit,
          collected_revenue: ov.kpis?.incomes_breakdown?.collected ?? 0,
          collected_profit: Math.round(((ov.kpis?.incomes_breakdown?.collected || 0) * 0.5) * 100) / 100,
          pending_revenue: ov.kpis?.incomes_breakdown?.pending ?? totalRev,
          pending_profit: Math.round(((ov.kpis?.incomes_breakdown?.pending || totalProfit) * 0.5) * 100) / 100,
          total_orders: totalOrders,
          total_shirts: totalShirts,
          margin_percentage: ov.kpis?.gross_profit_margin ?? 0,
          pala: {
            name: "Andrea Palamidesi",
            nickname: "Pala",
            role: "Co-Founder & Partner",
            initials: "AP",
            percentage: Math.round(palaRatio * 100),
            total_profit: palaNet,
            collected_profit: Math.round((ov.kpis?.incomes_breakdown?.collected || 0) * palaRatio * 100) / 100,
            pending_profit: Math.round((ov.kpis?.incomes_breakdown?.pending || totalProfit) * palaRatio * 100) / 100,
            attributed_shirts: palaShirts,
            avg_profit_per_shirt: palaShirts > 0 ? Math.round((palaNet / palaShirts) * 100) / 100 : 0,
            status: `Attivo · Quota ${Math.round(palaRatio * 100)}%`
          },
          leo: {
            name: "Leonardo Bizzotto",
            nickname: "Leo",
            role: "Co-Founder & Partner",
            initials: "LB",
            percentage: Math.round(leoRatio * 100),
            total_profit: leoNet,
            collected_profit: Math.round((ov.kpis?.incomes_breakdown?.collected || 0) * leoRatio * 100) / 100,
            pending_profit: Math.round((ov.kpis?.incomes_breakdown?.pending || totalProfit) * leoRatio * 100) / 100,
            attributed_shirts: leoShirts,
            avg_profit_per_shirt: leoShirts > 0 ? Math.round((leoNet / leoShirts) * 100) / 100 : 0,
            status: `Attivo · Quota ${Math.round(leoRatio * 100)}%`
          }
        },
        excel_reference: {
          pala_profit: palaNet,
          leo_profit: leoNet,
          total_profit: totalProfit
        },
        orders,
        charts: {
          distribution: {
            labels: [`Utile Pala (${Math.round(palaRatio * 100)}%)`, `Utile Leo (${Math.round(leoRatio * 100)}%)`],
            values: [palaNet, leoNet],
            colors: ["#1B365D", "#C4775B"]
          },
          timeline: (ov.charts?.cashflow_timeline || []).map(t => ({
            date: t.date,
            revenue: t.incomes,
            profit: t.net,
            shirts: 1,
            pala_profit: Math.round(t.net * palaRatio * 100) / 100,
            leo_profit: Math.round(t.net * leoRatio * 100) / 100,
            cum_pala: Math.round(t.net * palaRatio * 100) / 100,
            cum_leo: Math.round(t.net * leoRatio * 100) / 100
          }))
        }
      };
    }
  };

  // Expose to window
  window.TavolaraSupabase = TavolaraSupabase;

  // Auto-initialize on load
  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", () => {
      TavolaraSupabase.init();
    });
  }
})(window);
