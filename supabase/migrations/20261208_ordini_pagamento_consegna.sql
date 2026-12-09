-- =============================================================================
-- Tavolara Wear — Ordini: pagamento e consegna indipendenti, CRUD admin,
-- incassi idempotenti, notifiche nuovi ordini (2026-12-08)
-- =============================================================================
-- Cosa fa:
--   1. orders.fulfillment_status ('in_preparazione' | 'consegnato') separato da
--      orders.payment_status ('da_pagare' | 'pagato'). Il vecchio orders.status
--      resta come campo di compatibilità (Excel, ricevute) e viene derivato.
--   2. Recupero dei dati storici SENZA presumere: un ordine spedito senza prova
--      di pagamento viene segnalato in orders.review_note.
--   3. Consegna a mano: spedizione sempre 0 (trigger).
--   4. Email e telefono obbligatori e validati lato database per ogni nuovo
--      ordine (sito o manuale). Gli storici EXCEL-* restano consultabili.
--   5. RPC riservate agli admin: admin_set_order_state, admin_save_order,
--      admin_delete_order. Incasso in "Attivo" = UNA riga per ordine, aggiornata
--      (mai duplicata) quando cambia stato o importo.
--   6. Coda notifiche order_notifications: una riga per ordine dal sito (TW-*),
--      reclamabile una sola volta (claim atomico) dal server che invia email/push.
-- Compatibile in avanti: si può eseguire più volte.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Colonne
-- -----------------------------------------------------------------------------
alter table public.orders add column if not exists fulfillment_status text not null default 'in_preparazione';
alter table public.orders drop constraint if exists orders_fulfillment_status_check;
alter table public.orders add constraint orders_fulfillment_status_check
  check (fulfillment_status in ('in_preparazione', 'consegnato'));
alter table public.orders add column if not exists review_note text;
alter table public.orders add column if not exists admin_notes text;
alter table public.orders add column if not exists source text;
alter table public.orders add column if not exists client_request_id text;
create unique index if not exists orders_client_request_id_uq on public.orders (client_request_id) where client_request_id is not null;

update public.orders set source = case
    when order_number like 'EXCEL-%' then 'importazione'
    when order_number like 'MAN-%'   then 'manuale'
    else 'sito' end
where source is null;

-- -----------------------------------------------------------------------------
-- 2. Recupero dati storici (nessuna presunzione)
-- -----------------------------------------------------------------------------
-- Consegnato solo se lo stato storico lo dice esplicitamente.
update public.orders set fulfillment_status = 'consegnato'
where status = 'Spedito / Consegnato' and fulfillment_status <> 'consegnato';

-- Pagato solo con prova esplicita: stato "Ordine pagato" oppure incasso "Incassata".
update public.orders o set payment_status = 'pagato'
where o.payment_status <> 'pagato' and o.status <> 'Annullato'
  and (o.status = 'Ordine pagato'
       or exists (select 1 from public.transactions t where t.order_id = o.id and t.status = 'Incassata'));

-- Ambiguo: in preparazione / spedito ma nessuna prova di pagamento (il vecchio
-- menu unico sovrascriveva il pagamento). Da verificare a mano.
update public.orders set review_note = 'Ordine ' ||
    case when status = 'Spedito / Consegnato' then 'spedito/consegnato' else 'in preparazione' end ||
    ' ma senza pagamento registrato: verifica se è stato pagato.'
where status in ('In preparazione', 'Spedito / Consegnato') and payment_status <> 'pagato'
  and review_note is null;

-- -----------------------------------------------------------------------------
-- 3. Stato storico derivato (compatibilità)
-- -----------------------------------------------------------------------------
create or replace function public.tw_legacy_status(p_payment text, p_fulfillment text, p_current text)
returns text language sql immutable as $$
  select case
    when p_current = 'Annullato' then 'Annullato'
    when p_fulfillment = 'consegnato' then 'Spedito / Consegnato'
    when p_payment = 'pagato' then 'Ordine pagato'
    else 'Ordine da pagare' end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Trigger BEFORE: compatibilità stato storico, mano = spedizione 0, contatti
-- -----------------------------------------------------------------------------
create or replace function public.orders_before_write()
returns trigger language plpgsql as $$
declare
  v_legacy boolean := coalesce(new.source, '') = 'importazione' or new.order_number like 'EXCEL-%';
begin
  if new.source is null then
    new.source := case when new.order_number like 'EXCEL-%' then 'importazione'
                       when new.order_number like 'MAN-%' then 'manuale' else 'sito' end;
  end if;

  -- Scritture "vecchio stile" (import Excel, vecchie RPC): derivo i due campi dallo stato
  -- solo se hanno cambiato lo stato storico senza toccare i campi nuovi.
  if tg_op = 'INSERT' then
    if new.status = 'Ordine pagato' and new.payment_status = 'da_pagare' then new.payment_status := 'pagato'; end if;
    if new.status = 'Spedito / Consegnato' and new.fulfillment_status = 'in_preparazione' then
      new.fulfillment_status := 'consegnato';
    end if;
  elsif new.status is distinct from old.status
        and new.payment_status = old.payment_status
        and new.fulfillment_status = old.fulfillment_status then
    if new.status = 'Ordine pagato' then new.payment_status := 'pagato';
    elsif new.status = 'Ordine da pagare' then new.payment_status := 'da_pagare';
    elsif new.status = 'Spedito / Consegnato' then new.fulfillment_status := 'consegnato';
    elsif new.status = 'In preparazione' then new.fulfillment_status := 'in_preparazione';
    end if;
  end if;

  -- Consegna a mano: niente spedizione
  if new.delivery_method = 'hand' and coalesce(new.shipping_cost, 0) <> 0 then
    new.total_amount := greatest(0, coalesce(new.total_amount, 0) - new.shipping_cost);
    new.shipping_cost := 0;
  end if;

  -- Email e telefono obbligatori e validi (gli storici importati restano com'erano)
  if not v_legacy and (tg_op = 'INSERT'
        or new.customer_email is distinct from old.customer_email
        or new.customer_phone is distinct from old.customer_phone) then
    if lower(trim(coalesce(new.customer_email, ''))) !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise exception 'Email obbligatoria e non valida' using errcode = 'P0001';
    end if;
    if length(regexp_replace(coalesce(new.customer_phone, ''), '\D', '', 'g')) < 6 then
      raise exception 'Telefono obbligatorio e non valido' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_orders_before_write on public.orders;
create trigger trg_orders_before_write before insert or update on public.orders
  for each row execute function public.orders_before_write();

-- -----------------------------------------------------------------------------
-- 5. Notifiche: coda con claim atomico
-- -----------------------------------------------------------------------------
create table if not exists public.order_notifications (
  id           bigint generated always as identity primary key,
  order_id     bigint not null unique references public.orders(id) on delete cascade,
  order_number text,
  status       text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  attempts     integer not null default 0,
  last_error   text,
  claimed_at   timestamptz,
  sent_at      timestamptz,
  created_at   timestamptz not null default now()
);
alter table public.order_notifications enable row level security;
drop policy if exists "Admin read notifications" on public.order_notifications;
create policy "Admin read notifications" on public.order_notifications for select to authenticated using (public.is_admin());

-- Solo gli ordini DAL SITO (TW-*) creati ora: import, manuali, modifiche e
-- raggruppamenti non passano di qui (il trigger scatta solo in INSERT).
create or replace function public.orders_enqueue_notification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.order_number like 'TW-%' then
    insert into public.order_notifications (order_id, order_number) values (new.id, new.order_number)
    on conflict (order_id) do nothing;
  end if;
  return null;
end;
$$;
drop trigger if exists trg_orders_enqueue_notification on public.orders;
create trigger trg_orders_enqueue_notification after insert on public.orders
  for each row execute function public.orders_enqueue_notification();

create or replace function public.tw_notification_payload(p_order_id bigint, p_notification_id bigint)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'notification_id', p_notification_id, 'order_id', o.id, 'order_number', o.order_number,
    'order_token', o.order_token, 'created_at', o.created_at,
    'customer', trim(o.customer_first_name || ' ' || o.customer_last_name),
    'email', o.customer_email, 'phone', o.customer_phone,
    'delivery_method', o.delivery_method, 'payment_method', o.payment_method,
    'total_amount', o.total_amount, 'shipping_cost', o.shipping_cost,
    'items', coalesce((select jsonb_agg(jsonb_build_object('color', i.color, 'size', i.size, 'quantity', i.quantity)
                       order by i.id) from public.order_items i where i.order_id = o.id), '[]'::jsonb))
  from public.orders o where o.id = p_order_id;
$$;
revoke all on function public.tw_notification_payload(bigint, bigint) from public, anon, authenticated;

-- Reclamo atomico: un solo chiamante ottiene il payload; gli altri ricevono null.
-- Rientrano solo reclami scaduti (>5 min) o invii falliti da più di 2 min (max 5 tentativi).
create or replace function public.claim_order_notification(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_order bigint;
begin
  if p_token is null or length(p_token) < 16 then return null; end if;
  update public.order_notifications n set status = 'sending', claimed_at = now(), attempts = n.attempts + 1
  from public.orders o
  where o.order_token = p_token and n.order_id = o.id
    and (n.status = 'pending'
         or (n.status = 'sending' and n.claimed_at < now() - interval '5 minutes')
         or (n.status = 'failed' and n.attempts < 5 and n.claimed_at < now() - interval '2 minutes'))
  returning n.id, n.order_id into v_id, v_order;
  if v_id is null then return null; end if;
  return public.tw_notification_payload(v_order, v_id);
end;
$$;

create or replace function public.finish_order_notification(p_token text, p_ok boolean, p_error text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.order_notifications n set
    status = case when p_ok then 'sent' else 'failed' end,
    sent_at = case when p_ok then now() else n.sent_at end,
    last_error = case when p_ok then null else left(coalesce(p_error, 'errore'), 500) end
  from public.orders o
  where o.order_token = p_token and n.order_id = o.id and n.status = 'sending';
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

-- Recupero: notifiche rimaste indietro (cliente ha chiuso la pagina, invio fallito).
create or replace function public.admin_claim_pending_notifications(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; v_out jsonb := '[]'::jsonb;
begin
  if not public.is_admin() then raise exception 'Non autorizzato' using errcode = '42501'; end if;
  for r in
    select n.id, n.order_id from public.order_notifications n
    where (n.status = 'pending' and n.created_at < now() - interval '1 minute')
       or (n.status = 'sending' and n.claimed_at < now() - interval '5 minutes')
       or (n.status = 'failed' and n.attempts < 5 and n.claimed_at < now() - interval '2 minutes')
    order by n.id limit greatest(1, least(p_limit, 25)) for update skip locked
  loop
    update public.order_notifications set status = 'sending', claimed_at = now(), attempts = attempts + 1 where id = r.id;
    v_out := v_out || jsonb_build_array(public.tw_notification_payload(r.order_id, r.id));
  end loop;
  return v_out;
end;
$$;

revoke all on function public.claim_order_notification(text) from public;
revoke all on function public.finish_order_notification(text, boolean, text) from public;
revoke all on function public.admin_claim_pending_notifications(integer) from public, anon;
grant execute on function public.claim_order_notification(text) to anon, authenticated;
grant execute on function public.finish_order_notification(text, boolean, text) to anon, authenticated;
grant execute on function public.admin_claim_pending_notifications(integer) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. Incasso collegato: UNA riga per ordine, aggiornata (mai duplicata)
-- -----------------------------------------------------------------------------
create or replace function public.tw_sync_order_income(p_order_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype; v_tx bigint; v_status text; v_method text;
begin
  select * into o from public.orders where id = p_order_id;
  if not found or o.status = 'Annullato' then return; end if;
  v_status := case when o.payment_status = 'pagato' then 'Incassata' else 'In attesa' end;
  v_method := case when o.payment_method = 'contanti' then 'Contanti' else 'Bonifico bancario' end;

  select id into v_tx from public.transactions where order_id = o.id and type = 'incasso' order by id limit 1 for update;
  if coalesce(o.total_amount, 0) <= 0 then
    if v_tx is not null then delete from public.transactions where id = v_tx; end if;
    return;
  end if;
  if v_tx is not null then
    update public.transactions set amount = o.total_amount, status = v_status, payment_method = v_method,
      description = 'Ordine #' || o.order_number || ' — ' || o.customer_first_name || ' ' || o.customer_last_name,
      updated_at = now()
    where id = v_tx;
  else
    insert into public.transactions (type, order_id, customer_id, description, amount, date, payment_method, status, reference, notes)
    values ('incasso', o.id, o.customer_id,
            'Ordine #' || o.order_number || ' — ' || o.customer_first_name || ' ' || o.customer_last_name,
            o.total_amount, (o.created_at at time zone 'Europe/Rome')::date, v_method, v_status, o.order_number,
            'Collegato all''ordine. Consegna: ' || o.delivery_method);
  end if;
end;
$$;
revoke all on function public.tw_sync_order_income(bigint) from public, anon, authenticated;

create or replace function public.tw_order_json(p_order_id bigint)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(o) - 'client_ip' || jsonb_build_object('order_items',
    coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from public.order_items i where i.order_id = o.id), '[]'::jsonb))
  from public.orders o where o.id = p_order_id;
$$;
revoke all on function public.tw_order_json(bigint) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. Cambio stato (pagamento e consegna INDIPENDENTI)
-- -----------------------------------------------------------------------------
create or replace function public.admin_set_order_state(p_order_id bigint, p_payment text default null, p_fulfillment text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype;
begin
  if not public.is_admin() then raise exception 'Non autorizzato' using errcode = '42501'; end if;
  if p_payment is not null and p_payment not in ('da_pagare', 'pagato') then
    raise exception 'Stato di pagamento non valido' using errcode = 'P0001'; end if;
  if p_fulfillment is not null and p_fulfillment not in ('in_preparazione', 'consegnato') then
    raise exception 'Stato di consegna non valido' using errcode = 'P0001'; end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'Ordine non trovato' using errcode = 'P0001'; end if;

  update public.orders set
    payment_status     = coalesce(p_payment, payment_status),
    fulfillment_status = coalesce(p_fulfillment, fulfillment_status),
    status = public.tw_legacy_status(coalesce(p_payment, payment_status), coalesce(p_fulfillment, fulfillment_status), status),
    review_note = case when p_payment is not null then null else review_note end,
    updated_at = now()
  where id = o.id;

  perform public.tw_sync_order_income(o.id);
  return public.tw_order_json(o.id);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Crea / modifica ordine (totale ricalcolato dal database)
-- -----------------------------------------------------------------------------
create or replace function public.admin_save_order(p_order jsonb, p_items jsonb, p_request_id text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_id        bigint := nullif(p_order->>'id', '')::bigint;
  o           public.orders%rowtype;
  v_first     text := trim(coalesce(p_order->>'customer_first_name', ''));
  v_last      text := trim(coalesce(p_order->>'customer_last_name', ''));
  v_email     text := lower(trim(coalesce(p_order->>'customer_email', '')));
  v_phone     text := trim(coalesce(p_order->>'customer_phone', ''));
  v_method    text := coalesce(p_order->>'delivery_method', '');
  v_pay       text := coalesce(nullif(p_order->>'payment_method', ''), 'bonifico');
  v_paystat   text := coalesce(nullif(p_order->>'payment_status', ''), 'da_pagare');
  v_fulstat   text := coalesce(nullif(p_order->>'fulfillment_status', ''), 'in_preparazione');
  v_ship      numeric;
  v_disc      numeric := greatest(0, coalesce(nullif(p_order->>'discount_amount', '')::numeric, 0));
  v_shirt     numeric;
  v_subtotal  numeric := 0;
  v_total     numeric;
  v_created   timestamptz;
  v_num       text;
  v_token     text;
  v_cust      bigint;
  v_legacy    boolean := false;
  v_it        record;
  v_var       public.product_variants%rowtype;
begin
  if not public.is_admin() then raise exception 'Non autorizzato' using errcode = '42501'; end if;

  -- Doppio clic / rete lenta: stessa richiesta = stesso ordine
  if v_id is null and p_request_id is not null then
    select id into v_id from public.orders where client_request_id = p_request_id;
    if v_id is not null then return public.tw_order_json(v_id); end if;
  end if;

  if v_id is not null then
    select * into o from public.orders where id = v_id for update;
    if not found then raise exception 'Ordine non trovato' using errcode = 'P0001'; end if;
    v_legacy := coalesce(o.source, '') = 'importazione' or o.order_number like 'EXCEL-%';
  end if;

  if v_first = '' or v_last = '' then raise exception 'Nome e cognome sono obbligatori' using errcode = 'P0001'; end if;
  if not (v_legacy and v_email = '' and coalesce(o.customer_email, '') = '') then
    if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email obbligatoria e non valida' using errcode = 'P0001'; end if;
  end if;
  if not (v_legacy and v_phone = '' and coalesce(o.customer_phone, '') = '') then
    if length(regexp_replace(v_phone, '\D', '', 'g')) < 6 then raise exception 'Telefono obbligatorio e non valido' using errcode = 'P0001'; end if;
  end if;
  if v_method not in ('locker', 'home', 'hand') then raise exception 'Scegli la modalità di consegna' using errcode = 'P0001'; end if;
  if v_pay not in ('bonifico', 'contanti') then raise exception 'Metodo di pagamento non valido' using errcode = 'P0001'; end if;
  if v_paystat not in ('da_pagare', 'pagato') then raise exception 'Stato di pagamento non valido' using errcode = 'P0001'; end if;
  if v_fulstat not in ('in_preparazione', 'consegnato') then raise exception 'Stato di consegna non valido' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Aggiungi almeno un articolo' using errcode = 'P0001'; end if;

  select coalesce(value::numeric, 0) into v_shirt from public.config where key = 'shirt_price';
  v_shirt := coalesce(v_shirt, 0);

  create temp table if not exists tw_items_tmp (variant_id bigint, color text, color_code text, size text,
                                                quantity int, unit_price numeric) on commit drop;
  truncate tw_items_tmp;
  for v_it in select * from jsonb_to_recordset(p_items) as x(color_code text, size text, quantity integer, unit_price numeric) loop
    if v_it.quantity is null or v_it.quantity < 1 or v_it.quantity > 99 then
      raise exception 'Quantità non valida' using errcode = 'P0001'; end if;
    if v_it.unit_price is not null and v_it.unit_price < 0 then
      raise exception 'Prezzo non valido' using errcode = 'P0001'; end if;
    select * into v_var from public.product_variants where color_code = v_it.color_code and size = v_it.size;
    if not found then raise exception 'Variante non esistente: % %', v_it.color_code, v_it.size using errcode = 'P0001'; end if;
    insert into tw_items_tmp values (v_var.id, v_var.color, v_var.color_code, v_var.size, v_it.quantity, coalesce(v_it.unit_price, v_shirt));
    v_subtotal := v_subtotal + v_it.quantity * coalesce(v_it.unit_price, v_shirt);
  end loop;

  if v_method = 'hand' then
    v_ship := 0;
  else
    v_ship := coalesce(nullif(p_order->>'shipping_cost', '')::numeric,
                       (select coalesce(value::numeric, 0) from public.config where key = 'shipping_' || v_method), 0);
    if v_ship < 0 then raise exception 'Costo di spedizione non valido' using errcode = 'P0001'; end if;
  end if;
  v_disc := least(v_disc, v_subtotal);
  v_total := greatest(0, v_subtotal + v_ship - v_disc);
  v_created := coalesce(nullif(p_order->>'created_at', '')::timestamptz, case when v_id is null then now() else o.created_at end);

  if v_id is null then
    loop
      v_num := 'MAN-' || to_char(now() at time zone 'Europe/Rome', 'YYYYMMDD') || '-' || upper(encode(gen_random_bytes(2), 'hex'));
      exit when not exists (select 1 from public.orders where order_number = v_num);
    end loop;
    v_token := encode(gen_random_bytes(24), 'hex');
    insert into public.customers (first_name, last_name, email, phone, delivery_address, delivery_zip, delivery_city, delivery_province)
    values (v_first, v_last, v_email, v_phone, nullif(p_order->>'delivery_address', ''), nullif(p_order->>'delivery_zip', ''),
            nullif(p_order->>'delivery_city', ''), nullif(p_order->>'delivery_province', ''))
    returning id into v_cust;
    insert into public.orders (order_number, order_token, customer_id, customer_first_name, customer_last_name, customer_email,
      customer_phone, delivery_method, locker_name, delivery_address, delivery_zip, delivery_city, delivery_province,
      delivery_notes, hand_location, hand_preferences, shirt_price, shipping_cost, discount_code, discount_amount, total_amount,
      payment_method, wire_causale, payment_status, fulfillment_status, status, admin_notes, source, client_request_id, created_at)
    values (v_num, v_token, v_cust, v_first, v_last, v_email, v_phone, v_method,
      nullif(p_order->>'locker_name', ''), nullif(p_order->>'delivery_address', ''), nullif(p_order->>'delivery_zip', ''),
      nullif(p_order->>'delivery_city', ''), nullif(p_order->>'delivery_province', ''), nullif(p_order->>'delivery_notes', ''),
      nullif(p_order->>'hand_location', ''), nullif(p_order->>'hand_preferences', ''), v_shirt, v_ship,
      nullif(upper(trim(coalesce(p_order->>'discount_code', ''))), ''), v_disc, v_total, v_pay,
      'TAVOLARA WEAR - ' || upper(v_first) || ' ' || upper(v_last) || ' - ' || v_num,
      v_paystat, v_fulstat, public.tw_legacy_status(v_paystat, v_fulstat, ''), nullif(p_order->>'admin_notes', ''),
      'manuale', p_request_id, v_created)
    returning id into v_id;
  else
    update public.orders set
      customer_first_name = v_first, customer_last_name = v_last, customer_email = v_email, customer_phone = v_phone,
      delivery_method = v_method, locker_name = nullif(p_order->>'locker_name', ''),
      delivery_address = nullif(p_order->>'delivery_address', ''), delivery_zip = nullif(p_order->>'delivery_zip', ''),
      delivery_city = nullif(p_order->>'delivery_city', ''), delivery_province = nullif(p_order->>'delivery_province', ''),
      delivery_notes = nullif(p_order->>'delivery_notes', ''), hand_location = nullif(p_order->>'hand_location', ''),
      hand_preferences = nullif(p_order->>'hand_preferences', ''),
      shirt_price = case when v_shirt > 0 then v_shirt else shirt_price end,
      shipping_cost = v_ship, discount_code = nullif(upper(trim(coalesce(p_order->>'discount_code', ''))), ''),
      discount_amount = v_disc, total_amount = v_total, payment_method = v_pay,
      payment_status = v_paystat, fulfillment_status = v_fulstat,
      status = public.tw_legacy_status(v_paystat, v_fulstat, status),
      admin_notes = nullif(p_order->>'admin_notes', ''), created_at = v_created,
      review_note = case when v_paystat is distinct from payment_status or v_fulstat is distinct from fulfillment_status
                         then null else review_note end,
      updated_at = now()
    where id = v_id;
    if o.customer_id is not null then
      update public.customers set first_name = v_first, last_name = v_last, email = v_email, phone = v_phone,
        delivery_address = nullif(p_order->>'delivery_address', ''), delivery_zip = nullif(p_order->>'delivery_zip', ''),
        delivery_city = nullif(p_order->>'delivery_city', ''), delivery_province = nullif(p_order->>'delivery_province', ''),
        updated_at = now() where id = o.customer_id;
    end if;
    delete from public.order_items where order_id = v_id;
  end if;

  insert into public.order_items (order_id, variant_id, product_name, color, color_code, size, quantity, unit_price, total_price)
  select v_id, variant_id, 'T-shirt Tavolara Wear', color, color_code, size, quantity, unit_price, unit_price * quantity from tw_items_tmp;

  perform public.tw_sync_order_income(v_id);
  return public.tw_order_json(v_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. Elimina ordine (e il suo incasso collegato)
-- -----------------------------------------------------------------------------
create or replace function public.admin_delete_order(p_order_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype;
begin
  if not public.is_admin() then raise exception 'Non autorizzato' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'Ordine non trovato' using errcode = 'P0001'; end if;
  delete from public.transactions where order_id = o.id;
  delete from public.orders where id = o.id;
  return jsonb_build_object('success', true, 'id', o.id, 'order_number', o.order_number);
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. Modulo universale: email obbligatoria (niente più indirizzi finti)
-- -----------------------------------------------------------------------------
do $do$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.create_customer_order(jsonb)'::regprocedure);
  if position('ordine-' in v_def) > 0 then
    v_def := regexp_replace(v_def,
      $r$if v_email = '' then\s+v_email := 'ordine-' \|\| encode\(gen_random_bytes\(6\), 'hex'\) \|\| '@tavolarawear.it';\s+end if;$r$,
      $n$if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Inserisci un''email valida.'; end if;$n$);
    execute v_def;
  end if;
exception when undefined_function then null;
end
$do$;

revoke all on function public.admin_set_order_state(bigint, text, text) from public, anon;
revoke all on function public.admin_save_order(jsonb, jsonb, text) from public, anon;
revoke all on function public.admin_delete_order(bigint) from public, anon;
grant execute on function public.admin_set_order_state(bigint, text, text) to authenticated;
grant execute on function public.admin_save_order(jsonb, jsonb, text) to authenticated;
grant execute on function public.admin_delete_order(bigint) to authenticated;

commit;
