-- =============================================================================
-- Tavolara Wear — Fase 1: messa in sicurezza del database (2026-11-26)
-- =============================================================================
-- Cosa fa:
--   1. Solo gli admin (profiles.role in admin/partner) leggono e modificano i dati.
--   2. I visitatori anonimi (modulo pubblico) NON leggono più ordini, clienti,
--      incassi o spese: possono solo creare un ordine tramite RPC e rivedere
--      il proprio ordine tramite il codice ricevuta (order_token).
--   3. Il prezzo dell'ordine viene ricalcolato dal database (non ci si fida più
--      dei prezzi inviati dal browser) e l'incasso in "Attivo" viene creato qui.
--   4. Nuova tabella activity_log: chi ha fatto cosa (tu o il tuo socio).
--
-- Compatibilità: le firme delle RPC esistenti restano identiche, quindi il sito
-- attualmente online continua a funzionare anche prima del nuovo deploy.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Funzione: l'utente loggato è un admin/socio?
-- -----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role in ('admin', 'partner')
  );
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- -----------------------------------------------------------------------------
-- 2. Rimozione delle policy che aprivano i dati a chiunque
-- -----------------------------------------------------------------------------
drop policy if exists "Anon create order"        on public.orders;
drop policy if exists "Anon read orders"         on public.orders;
drop policy if exists "Anon update orders"       on public.orders;
drop policy if exists "Anon create customer"     on public.customers;
drop policy if exists "Anon read customers"      on public.customers;
drop policy if exists "Anon create order items"  on public.order_items;
drop policy if exists "Anon read order items"    on public.order_items;
drop policy if exists "Anon delete transactions" on public.transactions;
drop policy if exists "Anon insert transactions" on public.transactions;
drop policy if exists "Anon read transactions"   on public.transactions;
drop policy if exists "Anon update transactions" on public.transactions;
drop policy if exists "Anon delete expenses"     on public.expenses;
drop policy if exists "Anon insert expenses"     on public.expenses;
drop policy if exists "Anon read expenses"       on public.expenses;
drop policy if exists "Anon update expenses"     on public.expenses;

-- -----------------------------------------------------------------------------
-- 3. "Qualsiasi utente loggato" -> "solo admin/soci"
--    (prima bastava creare un account qualunque per avere accesso a tutto)
-- -----------------------------------------------------------------------------
drop policy if exists "Authenticated manage config"             on public.config;
drop policy if exists "Authenticated manage all customers"      on public.customers;
drop policy if exists "Authenticated manage discounts"          on public.discount_codes;
drop policy if exists "Authenticated manage expense categories" on public.expense_categories;
drop policy if exists "Authenticated manage expenses"           on public.expenses;
drop policy if exists "Authenticated manage order items"        on public.order_items;
drop policy if exists "Authenticated manage orders"             on public.orders;
drop policy if exists "Authenticated manage variants"           on public.product_variants;
drop policy if exists "Authenticated manage products"           on public.products;
drop policy if exists "Authenticated manage all profiles"       on public.profiles;
drop policy if exists "Authenticated manage transactions"       on public.transactions;

create policy "Admin manage config"             on public.config             for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage customers"          on public.customers          for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage discounts"          on public.discount_codes     for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage expense categories" on public.expense_categories for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage expenses"           on public.expenses           for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage order items"        on public.order_items        for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage orders"             on public.orders             for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage variants"           on public.product_variants   for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage products"           on public.products           for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage transactions"       on public.transactions       for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admin manage profiles"           on public.profiles           for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Read own profile"                on public.profiles           for select to authenticated using (id = auth.uid());

-- -----------------------------------------------------------------------------
-- 4. Config pubblica: solo le chiavi che servono al modulo clienti
--    (prima erano pubblici anche fatturato, costi e quote soci da Excel)
-- -----------------------------------------------------------------------------
drop policy if exists "Public read config" on public.config;
create policy "Public read config" on public.config
  for select to anon, authenticated
  using (key in (
    'shirt_price', 'shipping_locker', 'shipping_home', 'shipping_hand',
    'bank_holder', 'bank_iban', 'bank_name', 'bank_notes',
    'brand_email', 'brand_instagram', 'brand_phone', 'brand_site'
  ));

-- -----------------------------------------------------------------------------
-- 5. Validazione codice sconto via RPC (il nuovo frontend usa questa;
--    la vecchia policy di lettura resta finché il nuovo deploy non è online)
-- -----------------------------------------------------------------------------
create or replace function public.validate_discount_code(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  d public.discount_codes%rowtype;
begin
  select * into d from public.discount_codes
  where code = upper(trim(coalesce(p_code, ''))) and is_active = true;

  if not found then
    return jsonb_build_object('valid', false, 'message', 'Codice sconto non valido o inattivo.');
  end if;
  if d.max_uses is not null and d.usage_count >= d.max_uses then
    return jsonb_build_object('valid', false, 'message', 'Questo codice sconto ha raggiunto il limite massimo di utilizzi.');
  end if;
  return jsonb_build_object(
    'valid', true,
    'code', d.code,
    'discount_type', d.discount_type,
    'discount_value', d.discount_value,
    'message', format('Sconto di %s € applicato con successo!', to_char(d.discount_value, 'FM999990.00'))
  );
end;
$$;
revoke all on function public.validate_discount_code(text) from public;
grant execute on function public.validate_discount_code(text) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. Creazione ordine: prezzi ricalcolati dal DB + incasso creato in automatico
--    Firma invariata per compatibilità con il frontend già online.
-- -----------------------------------------------------------------------------
create or replace function public.create_tavolara_order(p_customer jsonb, p_order jsonb, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_first      text := trim(coalesce(p_customer->>'first_name', ''));
  v_last       text := trim(coalesce(p_customer->>'last_name', ''));
  v_email      text := lower(trim(coalesce(p_customer->>'email', '')));
  v_phone      text := trim(coalesce(p_customer->>'phone', ''));
  v_method     text := coalesce(p_order->>'delivery_method', '');
  v_shirt      numeric;
  v_shipping   numeric;
  v_qty        integer := 0;
  v_subtotal   numeric;
  v_disc_code  text := nullif(upper(trim(coalesce(p_order->>'discount_code', ''))), '');
  v_disc       public.discount_codes%rowtype;
  v_disc_amt   numeric := 0;
  v_total      numeric;
  v_order_num  text := p_order->>'order_number';
  v_token      text := p_order->>'order_token';
  v_causale    text;
  v_cust_id    bigint;
  v_order_id   bigint;
  v_item       record;
  v_variant    public.product_variants%rowtype;
  v_items_out  jsonb;
  v_order_out  jsonb;
begin
  -- Validazione dati cliente
  if v_first = '' or v_last = '' then raise exception 'Nome e cognome sono obbligatori'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email non valida'; end if;
  if length(regexp_replace(v_phone, '\D', '', 'g')) < 6 then raise exception 'Telefono non valido'; end if;
  if v_method not in ('locker', 'home', 'hand') then raise exception 'Metodo di consegna non valido'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Nessun articolo nell''ordine'; end if;

  -- Prezzi ufficiali dal database
  select value::numeric into v_shirt from public.config where key = 'shirt_price';
  if v_shirt is null or v_shirt <= 0 then raise exception 'Prezzi non ancora configurati'; end if;
  select coalesce(value::numeric, 0) into v_shipping from public.config where key = 'shipping_' || v_method;
  v_shipping := coalesce(v_shipping, 0);

  -- Verifica articoli e disponibilità
  for v_item in select * from jsonb_to_recordset(p_items) as x(color_code text, size text, quantity integer) loop
    if v_item.quantity is null or v_item.quantity < 1 or v_item.quantity > 99 then
      raise exception 'Quantità non valida';
    end if;
    select * into v_variant from public.product_variants
      where color_code = v_item.color_code and size = v_item.size;
    if not found then raise exception 'Variante non esistente: % %', v_item.color_code, v_item.size; end if;
    if not v_variant.is_available then raise exception 'Variante esaurita: % %', v_variant.color, v_item.size; end if;
    v_qty := v_qty + v_item.quantity;
  end loop;
  if v_qty > 200 then raise exception 'Massimo 200 capi per ordine'; end if;

  v_subtotal := v_shirt * v_qty;

  -- Sconto (con blocco riga per non superare max_uses in caso di ordini simultanei)
  if v_disc_code is not null then
    select * into v_disc from public.discount_codes where code = v_disc_code and is_active = true for update;
    if found and (v_disc.max_uses is null or v_disc.usage_count < v_disc.max_uses) then
      v_disc_amt := case when v_disc.discount_type = 'percentage'
                         then round(v_subtotal * v_disc.discount_value / 100, 2)
                         else v_disc.discount_value end;
      v_disc_amt := least(v_disc_amt, v_subtotal);
      update public.discount_codes set usage_count = usage_count + 1, updated_at = now() where id = v_disc.id;
    else
      v_disc_code := null;
    end if;
  end if;

  v_total := greatest(0, v_subtotal + v_shipping - v_disc_amt);

  -- Numero ordine e token: accetta quelli del client solo se ben formati e non già usati
  if v_order_num is null or v_order_num !~ '^TW-[0-9]{8}-[0-9A-F]{4,8}$'
     or exists (select 1 from public.orders where order_number = v_order_num) then
    loop
      v_order_num := 'TW-' || to_char(now() at time zone 'Europe/Rome', 'YYYYMMDD') || '-' || upper(encode(gen_random_bytes(2), 'hex'));
      exit when not exists (select 1 from public.orders where order_number = v_order_num);
    end loop;
  end if;
  if v_token is null or v_token !~ '^[A-Za-z0-9]{24,64}$'
     or exists (select 1 from public.orders where order_token = v_token) then
    v_token := encode(gen_random_bytes(24), 'hex');
  end if;

  v_causale := 'TAVOLARA WEAR - ' || upper(v_first) || ' ' || upper(v_last) || ' - ' || v_order_num;

  insert into public.customers (first_name, last_name, email, phone, delivery_address, delivery_zip, delivery_city, delivery_province)
  values (v_first, v_last, v_email, v_phone,
          p_customer->>'delivery_address', p_customer->>'delivery_zip', p_customer->>'delivery_city', p_customer->>'delivery_province')
  returning id into v_cust_id;

  insert into public.orders (
    order_number, order_token, customer_id,
    customer_first_name, customer_last_name, customer_email, customer_phone,
    delivery_method, locker_name, delivery_address, delivery_zip, delivery_city, delivery_province,
    delivery_notes, hand_location, hand_preferences,
    shirt_price, shipping_cost, discount_code, discount_amount, total_amount,
    payment_method, wire_causale, bank_holder, bank_iban, bank_name,
    status, payment_status, privacy_accepted, privacy_timestamp
  ) values (
    v_order_num, v_token, v_cust_id,
    v_first, v_last, v_email, v_phone,
    v_method, p_order->>'locker_name', p_order->>'delivery_address', p_order->>'delivery_zip', p_order->>'delivery_city', p_order->>'delivery_province',
    p_order->>'delivery_notes', p_order->>'hand_location', p_order->>'hand_preferences',
    v_shirt, v_shipping, v_disc_code, v_disc_amt, v_total,
    'bonifico', v_causale,
    (select value from public.config where key = 'bank_holder'),
    (select value from public.config where key = 'bank_iban'),
    (select value from public.config where key = 'bank_name'),
    'Ordine ricevuto', 'da_pagare', true, now()
  ) returning id into v_order_id;

  insert into public.order_items (order_id, variant_id, product_name, color, color_code, size, quantity, unit_price, total_price)
  select v_order_id, pv.id, 'T-shirt Tavolara Wear', pv.color, pv.color_code, pv.size, x.quantity, v_shirt, v_shirt * x.quantity
  from jsonb_to_recordset(p_items) as x(color_code text, size text, quantity integer)
  join public.product_variants pv on pv.color_code = x.color_code and pv.size = x.size;

  -- Incasso collegato in "Attivo" (prima lo creava il browser, e a volte falliva)
  insert into public.transactions (type, order_id, customer_id, description, amount, date, payment_method, status, reference, notes)
  values ('incasso', v_order_id, v_cust_id,
          'Ordine #' || v_order_num || ' — ' || v_first || ' ' || v_last,
          v_total, (now() at time zone 'Europe/Rome')::date, 'Bonifico bancario', 'In attesa',
          v_order_num, 'Ordine online. Consegna: ' || v_method);

  select to_jsonb(o) - 'client_ip' - 'customer_id' into v_order_out from public.orders o where o.id = v_order_id;
  select jsonb_agg(to_jsonb(i)) into v_items_out from public.order_items i where i.order_id = v_order_id;

  return jsonb_build_object('success', true, 'order', v_order_out, 'items', v_items_out);
end;
$$;
revoke all on function public.create_tavolara_order(jsonb, jsonb, jsonb) from public;
grant execute on function public.create_tavolara_order(jsonb, jsonb, jsonb) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. Ricevuta ordine: solo con token valido, senza campi interni
-- -----------------------------------------------------------------------------
create or replace function public.get_order_by_token(p_token text)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  res json;
begin
  if p_token is null or length(p_token) < 16 then
    return null;
  end if;
  select json_build_object(
    'order', to_jsonb(o) - 'client_ip' - 'customer_id',
    'items', (select json_agg(row_to_json(i)) from public.order_items i where i.order_id = o.id)
  ) into res
  from public.orders o
  where o.order_token = p_token;
  return res;
end;
$$;
revoke all on function public.get_order_by_token(text) from public;
grant execute on function public.get_order_by_token(text) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 8. Registro attività: chi ha fatto cosa
-- -----------------------------------------------------------------------------
create table if not exists public.activity_log (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  actor_id    uuid,
  actor_email text,
  entity      text not null,
  entity_id   text,
  action      text not null,
  summary     text,
  changes     jsonb
);
create index if not exists activity_log_created_at_idx on public.activity_log (created_at desc);
alter table public.activity_log enable row level security;
drop policy if exists "Admin read activity" on public.activity_log;
create policy "Admin read activity" on public.activity_log for select to authenticated using (public.is_admin());

create or replace function public.log_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new     jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_old     jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_row     jsonb := coalesce(v_new, v_old);
  v_changes jsonb;
  v_label   text;
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(n.key, jsonb_build_object('da', v_old->n.key, 'a', n.value))
      into v_changes
    from jsonb_each(v_new) n
    where n.key not in ('updated_at') and (v_old->n.key) is distinct from n.value;
    if v_changes is null then
      return null; -- nessuna modifica reale
    end if;
  end if;

  v_label := coalesce(v_row->>'order_number', v_row->>'reference', v_row->>'description', v_row->>'sku', v_row->>'id');

  insert into public.activity_log (actor_id, actor_email, entity, entity_id, action, summary, changes)
  values (
    auth.uid(),
    coalesce(auth.jwt()->>'email', case when auth.uid() is null then 'modulo clienti' end),
    tg_table_name,
    v_row->>'id',
    lower(tg_op),
    v_label,
    case when tg_op = 'UPDATE' then v_changes else null end
  );
  return null;
end;
$$;

drop trigger if exists trg_log_orders on public.orders;
create trigger trg_log_orders after insert or update or delete on public.orders
  for each row execute function public.log_activity();
drop trigger if exists trg_log_transactions on public.transactions;
create trigger trg_log_transactions after insert or update or delete on public.transactions
  for each row execute function public.log_activity();
drop trigger if exists trg_log_expenses on public.expenses;
create trigger trg_log_expenses after insert or update or delete on public.expenses
  for each row execute function public.log_activity();
drop trigger if exists trg_log_variants on public.product_variants;
create trigger trg_log_variants after update on public.product_variants
  for each row execute function public.log_activity();

-- Realtime per le notifiche (fase 2): il log è già nella pubblicazione
alter publication supabase_realtime add table public.activity_log;

commit;
