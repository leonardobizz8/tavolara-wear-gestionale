-- =============================================================================
-- Tavolara Wear — Sincronizzazione Excel (Google Drive) -> Supabase (2026-11-26)
-- =============================================================================
-- Prima: ogni import CANCELLAVA tutti gli ordini EXCEL-xxx e li ricreava, perdendo
-- gli stati cambiati dal gestionale (es. "Spedito") e generando ID sempre nuovi.
-- Ora: un'unica RPC atomica (o tutto o niente) che
--   * aggiorna gli ordini esistenti (stesso numero riga Excel -> stesso ordine),
--   * aggiunge quelli nuovi,
--   * rimuove quelli cancellati dal file,
--   * non tocca mai gli stati di lavorazione decisi nel gestionale,
--     tranne quando nel file l'ordine risulta pagato.
-- Solo admin/soci possono eseguirla.
-- =============================================================================

create or replace function public.sync_excel_orders(p_orders jsonb, p_expenses jsonb, p_meta jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  o          jsonb;
  e          jsonb;
  v_num      text;
  v_id       bigint;
  v_existing public.orders%rowtype;
  v_paid     boolean;
  v_amount   numeric;
  v_first    text;
  v_last     text;
  v_numbers  text[] := '{}';
  v_created  int := 0;
  v_updated  int := 0;
  v_removed  int := 0;
  v_now      timestamptz := now();
begin
  if not public.is_admin() then
    raise exception 'Non autorizzato';
  end if;
  if jsonb_typeof(p_orders) <> 'array' or jsonb_array_length(p_orders) = 0 then
    raise exception 'Il file non contiene ordini: sincronizzazione annullata per sicurezza';
  end if;

  for o in select * from jsonb_array_elements(p_orders) loop
    v_num    := 'EXCEL-' || lpad((o->>'num'), 3, '0');
    v_paid   := coalesce((o->>'is_pagato')::boolean, false);
    v_amount := coalesce((o->>'incasso_prev')::numeric, 0);
    v_first  := split_part(o->>'cliente', ' ', 1);
    v_last   := nullif(trim(substr(o->>'cliente', length(v_first) + 1)), '');
    v_numbers := array_append(v_numbers, v_num);

    select * into v_existing from public.orders where order_number = v_num;

    if not found then
      insert into public.orders (
        order_number, order_token, customer_first_name, customer_last_name, customer_email, customer_phone,
        delivery_method, delivery_address, delivery_zip, delivery_city, delivery_province,
        shirt_price, shipping_cost, discount_amount, total_amount, payment_method, wire_causale,
        status, payment_status, privacy_accepted, delivery_notes, created_at, updated_at
      ) values (
        v_num, encode(gen_random_bytes(24), 'hex'), v_first, coalesce(v_last, ''),
        -- le righe Excel non hanno email: segnaposto come nel vecchio import
        lower(v_first) || '.' || lower(replace(coalesce(v_last, ''), ' ', '')) || '@tavolarawear.it',
        coalesce(o->>'telefono', ''),
        case when coalesce(o->>'indirizzo', '') <> '' then 'home' else 'hand' end,
        o->>'indirizzo', o->>'cap', o->>'citta', o->>'provincia',
        (o->>'prezzo_unit')::numeric, coalesce((o->>'sped_addeb')::numeric, 0), 0, v_amount, 'bonifico',
        'TAVOLARA WEAR - ' || upper(o->>'cliente') || ' - ' || v_num,
        case when v_paid then 'Ordine pagato' else 'Ordine da pagare' end,
        case when v_paid then 'pagato' else 'da_pagare' end,
        true, nullif(o->>'note', ''),
        coalesce((o->>'date')::date, current_date)::timestamptz + interval '10 hours', v_now
      ) returning id into v_id;
      v_created := v_created + 1;
    else
      v_id := v_existing.id;
      update public.orders set
        customer_first_name = v_first,
        customer_last_name  = coalesce(v_last, ''),
        customer_phone      = coalesce(o->>'telefono', ''),
        delivery_method     = case when coalesce(o->>'indirizzo', '') <> '' then 'home' else 'hand' end,
        delivery_address    = o->>'indirizzo',
        delivery_zip        = o->>'cap',
        delivery_city       = o->>'citta',
        delivery_province   = o->>'provincia',
        shirt_price         = (o->>'prezzo_unit')::numeric,
        shipping_cost       = coalesce((o->>'sped_addeb')::numeric, 0),
        total_amount        = v_amount,
        delivery_notes      = nullif(o->>'note', ''),
        -- token vecchi tipo "EXCEL-001" erano indovinabili: li sostituiamo
        order_token         = case when order_token like 'EXCEL-%' then encode(gen_random_bytes(24), 'hex') else order_token end,
        -- Pagato nel file -> pagato anche qui (senza tornare indietro da "In preparazione"/"Spedito")
        payment_status      = case when v_paid then 'pagato' else payment_status end,
        status              = case when v_paid and status in ('Ordine ricevuto', 'Ordine confermato', 'Ordine da pagare')
                                   then 'Ordine pagato' else status end,
        updated_at          = v_now
      where id = v_id
        and (customer_first_name, customer_last_name, customer_phone, delivery_address, delivery_zip, delivery_city,
             delivery_province, shirt_price, shipping_cost, total_amount, delivery_notes, order_token, payment_status, status)
        is distinct from
            (v_first, coalesce(v_last, ''), coalesce(o->>'telefono', ''), o->>'indirizzo', o->>'cap', o->>'citta',
             o->>'provincia', (o->>'prezzo_unit')::numeric, coalesce((o->>'sped_addeb')::numeric, 0), v_amount,
             nullif(o->>'note', ''),
             case when order_token like 'EXCEL-%' then null else order_token end,
             case when v_paid then 'pagato' else payment_status end,
             case when v_paid and status in ('Ordine ricevuto', 'Ordine confermato', 'Ordine da pagare') then 'Ordine pagato' else status end);
      if found then v_updated := v_updated + 1; end if;
    end if;

    -- Articolo: una riga Excel = un articolo
    delete from public.order_items i
      where i.order_id = v_id
        and (i.color_code, i.size, i.quantity, i.unit_price)
            is distinct from (o->>'color_code', o->>'size_code', (o->>'qty')::int, (o->>'prezzo_unit')::numeric);
    if not exists (select 1 from public.order_items where order_id = v_id) then
      insert into public.order_items (order_id, product_id, variant_id, product_name, color, color_code, size, quantity, unit_price, total_price)
      select v_id, pv.product_id, pv.id, 'T-shirt Tavolara Wear', pv.color, pv.color_code, pv.size,
             (o->>'qty')::int, (o->>'prezzo_unit')::numeric, v_amount
      from public.product_variants pv
      where pv.color_code = o->>'color_code' and pv.size = o->>'size_code';
    end if;

    -- Incasso in "Attivo"
    if v_amount > 0 then
      if exists (select 1 from public.transactions where reference = v_num and type = 'incasso') then
        update public.transactions set
          order_id = v_id,
          amount = v_amount,
          status = case when v_paid then 'Incassata' else status end,
          updated_at = v_now
        where reference = v_num and type = 'incasso'
          and (order_id, amount, status) is distinct from (v_id, v_amount, case when v_paid then 'Incassata' else status end);
      else
        insert into public.transactions (type, order_id, description, amount, date, payment_method, status, reference, notes)
        values ('incasso', v_id,
                'Ordine #' || (o->>'num') || ' — ' || (o->>'cliente'),
                v_amount, coalesce((o->>'date')::date, current_date), 'Bonifico bancario',
                case when v_paid then 'Incassata' else 'In attesa' end, v_num, '[Excel-Sync]');
      end if;
    end if;
  end loop;

  -- Righe cancellate dal file Excel -> rimosse anche qui
  with gone as (
    select id, order_number from public.orders
    where order_number like 'EXCEL-%' and not (order_number = any (v_numbers))
  ), del_tx as (
    delete from public.transactions t using gone where t.reference = gone.order_number
  )
  delete from public.orders where id in (select id from gone);
  get diagnostics v_removed = row_count;

  -- Spese aggregate dal file (sostituite in blocco solo se cambiano)
  if jsonb_typeof(p_expenses) = 'array'
     and (select coalesce(jsonb_agg(jsonb_build_object('c', category_code, 'a', amount) order by category_code), '[]'::jsonb)
            from public.expenses where notes like '%[Excel-Sync]%')
         is distinct from
         (select coalesce(jsonb_agg(jsonb_build_object('c', x->>'category_code', 'a', (x->>'amount')::numeric) order by x->>'category_code'), '[]'::jsonb)
            from jsonb_array_elements(p_expenses) x where coalesce((x->>'amount')::numeric, 0) > 0)
  then
    delete from public.expenses where notes like '%[Excel-Sync]%';
    for e in select * from jsonb_array_elements(p_expenses) loop
      if coalesce((e->>'amount')::numeric, 0) > 0 then
        insert into public.expenses (category_code, description, amount, date, quantity, unit_cost, notes)
        values (e->>'category_code', e->>'description', (e->>'amount')::numeric,
                coalesce((e->>'date')::date, current_date), nullif(e->>'quantity', '')::int,
                nullif(e->>'unit_cost', '')::numeric, '[Excel-Sync] ' || coalesce(e->>'notes', ''));
      end if;
    end loop;
  end if;

  -- Metadati (ultimo aggiornamento, nome file, link)
  insert into public.config (key, value, updated_at)
  select k, v, v_now from jsonb_each_text(coalesce(p_meta, '{}'::jsonb)) as m(k, v)
  where k like 'excel_%'
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;

  return jsonb_build_object(
    'success', true,
    'orders_in_file', jsonb_array_length(p_orders),
    'created', v_created,
    'updated', v_updated,
    'removed', v_removed,
    'synced_at', v_now
  );
end;
$$;

revoke all on function public.sync_excel_orders(jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.sync_excel_orders(jsonb, jsonb, jsonb) to authenticated;
