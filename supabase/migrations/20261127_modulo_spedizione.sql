-- =============================================================================
-- Tavolara Wear — Modulo "Spedizione e pagamento" per chi ha già ordinato (2026-11-27)
-- =============================================================================
-- Ogni cliente riceve un link personale (/spedizione/<order_token>). Dal link:
--   * vede TUTTE le sue magliette (nel file Excel ogni riga è una maglietta, quindi
--     un cliente può avere più ordini EXCEL-xxx: li raggruppiamo per nome),
--   * sceglie come riceverle (casa, locker, a mano) e lascia l'indirizzo,
--   * sceglie come pagare (bonifico, oppure contanti solo per la consegna a mano).
-- La spedizione costa una volta sola per cliente (tariffe prese da config).
-- La sincronizzazione dall'Excel non cancella più quello che ha scritto il cliente
-- quando nel file quelle celle sono vuote.
-- =============================================================================

alter table public.orders add column if not exists customer_confirmed_at timestamptz;

-- Chiave cliente: nome + cognome normalizzati
create or replace function public.tavolara_customer_key(p_first text, p_last text)
returns text
language sql
immutable
as $$
  select lower(trim(regexp_replace(coalesce(p_first, '') || ' ' || coalesce(p_last, ''), '\s+', ' ', 'g')));
$$;

-- -----------------------------------------------------------------------------
-- Lettura: tutti gli ordini del cliente a cui appartiene il token
-- -----------------------------------------------------------------------------
create or replace function public.get_customer_shipping(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ref     public.orders%rowtype;
  v_key     text;
  v_first   public.orders%rowtype;
  v_orders  jsonb;
  v_cfg     jsonb;
  v_unpaid  int;
begin
  if p_token is null or length(p_token) < 16 then
    return null;
  end if;
  select * into v_ref from public.orders where order_token = p_token;
  if not found then
    return null;
  end if;
  v_key := public.tavolara_customer_key(v_ref.customer_first_name, v_ref.customer_last_name);

  -- ordine "capofila": il primo del cliente, porta la spedizione e i dati di consegna
  select * into v_first from public.orders o
  where public.tavolara_customer_key(o.customer_first_name, o.customer_last_name) = v_key
    and o.status <> 'Annullato'
  order by o.created_at, o.order_number
  limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'order_number', o.order_number,
           'total_amount', o.total_amount,
           'shipping_cost', o.shipping_cost,
           'payment_status', o.payment_status,
           'status', o.status,
           'items', (select coalesce(jsonb_agg(jsonb_build_object(
                        'color', i.color, 'color_code', i.color_code, 'size', i.size,
                        'quantity', i.quantity, 'total_price', i.total_price)), '[]'::jsonb)
                     from public.order_items i where i.order_id = o.id)
         ) order by o.created_at, o.order_number), '[]'::jsonb),
         count(*) filter (where o.payment_status <> 'pagato')
    into v_orders, v_unpaid
  from public.orders o
  where public.tavolara_customer_key(o.customer_first_name, o.customer_last_name) = v_key
    and o.status <> 'Annullato';

  select jsonb_object_agg(key, value) into v_cfg from public.config
  where key in ('shipping_locker', 'shipping_home', 'shipping_hand',
                'bank_holder', 'bank_iban', 'bank_name', 'bank_notes', 'brand_phone');

  return jsonb_build_object(
    'customer', jsonb_build_object(
      'first_name', v_first.customer_first_name,
      'last_name', v_first.customer_last_name,
      'phone', v_first.customer_phone,
      -- le righe Excel hanno un'email segnaposto: non la mostriamo
      'email', case when v_first.customer_email like '%@tavolarawear.it' then '' else v_first.customer_email end
    ),
    'delivery', jsonb_build_object(
      'method', v_first.delivery_method,
      'locker_name', v_first.locker_name,
      'address', v_first.delivery_address,
      'zip', v_first.delivery_zip,
      'city', v_first.delivery_city,
      'province', v_first.delivery_province,
      'notes', v_first.hand_preferences
    ),
    'payment_method', v_first.payment_method,
    'payment_status', v_first.payment_status,
    'confirmed_at', v_first.customer_confirmed_at,
    'causale', 'TAVOLARA WEAR - ' || upper(trim(v_first.customer_first_name || ' ' || v_first.customer_last_name)) || ' - ' || v_first.order_number,
    'orders', v_orders,
    'all_paid', v_unpaid = 0,
    'config', coalesce(v_cfg, '{}'::jsonb)
  );
end;
$$;
revoke all on function public.get_customer_shipping(text) from public;
grant execute on function public.get_customer_shipping(text) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Scrittura: il cliente conferma consegna e pagamento
-- -----------------------------------------------------------------------------
create or replace function public.submit_customer_shipping(p_token text, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref      public.orders%rowtype;
  v_key      text;
  v_method   text := coalesce(p_data->>'delivery_method', '');
  v_pay      text := coalesce(p_data->>'payment_method', '');
  v_claim    boolean := coalesce((p_data->>'paid_claim')::boolean, false);
  v_phone    text := left(trim(coalesce(p_data->>'phone', '')), 30);
  v_email    text := left(lower(trim(coalesce(p_data->>'email', ''))), 120);
  v_addr     text := left(trim(coalesce(p_data->>'address', '')), 200);
  v_zip      text := trim(coalesce(p_data->>'zip', ''));
  v_city     text := left(trim(coalesce(p_data->>'city', '')), 100);
  v_prov     text := upper(left(trim(coalesce(p_data->>'province', '')), 4));
  v_locker   text := left(trim(coalesce(p_data->>'locker_name', '')), 200);
  v_notes    text := left(trim(coalesce(p_data->>'notes', '')), 500);
  v_ship     numeric;
  v_first_id bigint;
  v_causale  text;
  o          public.orders%rowtype;
  v_new_ship numeric;
  v_new_tot  numeric;
  v_now      timestamptz := now();
begin
  if p_token is null or length(p_token) < 16 then
    raise exception 'Link non valido';
  end if;
  select * into v_ref from public.orders where order_token = p_token;
  if not found then
    raise exception 'Link non valido';
  end if;

  if v_method not in ('home', 'locker', 'hand') then
    raise exception 'Scegli come ricevere le magliette';
  end if;
  if v_pay not in ('bonifico', 'contanti') then
    raise exception 'Scegli come pagare';
  end if;
  if v_pay = 'contanti' and v_method <> 'hand' then
    raise exception 'Il pagamento in contanti è possibile solo con la consegna a mano';
  end if;
  if length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 6 then
    raise exception 'Inserisci un numero di telefono valido';
  end if;
  if v_email <> '' and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Email non valida';
  end if;
  if v_method in ('home', 'locker') then
    if v_addr = '' or v_city = '' then
      raise exception 'Inserisci indirizzo e città';
    end if;
    if v_zip !~ '^[0-9]{5}$' then
      raise exception 'Il CAP deve avere 5 cifre';
    end if;
    if v_method = 'home' and v_prov !~ '^[A-Z]{2}$' then
      raise exception 'Inserisci la sigla della provincia (es. SS)';
    end if;
    if v_method = 'locker' and v_locker = '' then
      raise exception 'Inserisci il nome del locker o punto di ritiro';
    end if;
  else
    v_addr := ''; v_zip := ''; v_city := ''; v_prov := ''; v_locker := '';
  end if;

  v_key := public.tavolara_customer_key(v_ref.customer_first_name, v_ref.customer_last_name);

  if not exists (select 1 from public.orders x
                 where public.tavolara_customer_key(x.customer_first_name, x.customer_last_name) = v_key
                   and x.status <> 'Annullato' and x.payment_status <> 'pagato') then
    raise exception 'Questo ordine risulta già pagato: per modifiche scrivici direttamente';
  end if;

  select coalesce(value::numeric, 0) into v_ship from public.config where key = 'shipping_' || v_method;
  v_ship := coalesce(v_ship, 0);

  -- La spedizione si paga una volta: va sul primo ordine non pagato del cliente
  select x.id into v_first_id from public.orders x
  where public.tavolara_customer_key(x.customer_first_name, x.customer_last_name) = v_key
    and x.status <> 'Annullato' and x.payment_status <> 'pagato'
  order by x.created_at, x.order_number
  limit 1;

  select 'TAVOLARA WEAR - ' || upper(trim(x.customer_first_name || ' ' || x.customer_last_name)) || ' - ' || x.order_number
    into v_causale
  from public.orders x
  where public.tavolara_customer_key(x.customer_first_name, x.customer_last_name) = v_key
    and x.status <> 'Annullato'
  order by x.created_at, x.order_number
  limit 1;

  for o in
    select * from public.orders x
    where public.tavolara_customer_key(x.customer_first_name, x.customer_last_name) = v_key
      and x.status <> 'Annullato' and x.payment_status <> 'pagato'
  loop
    v_new_ship := case when o.id = v_first_id then v_ship else 0 end;
    v_new_tot  := greatest(0, coalesce(o.total_amount, 0) - coalesce(o.shipping_cost, 0)) + v_new_ship;

    update public.orders set
      customer_phone        = v_phone,
      customer_email        = case when v_email <> '' then v_email else customer_email end,
      delivery_method       = v_method,
      locker_name           = nullif(v_locker, ''),
      delivery_address      = nullif(v_addr, ''),
      delivery_zip          = nullif(v_zip, ''),
      delivery_city         = nullif(v_city, ''),
      delivery_province     = nullif(v_prov, ''),
      hand_preferences      = nullif(v_notes, ''),
      shipping_cost         = v_new_ship,
      total_amount          = v_new_tot,
      payment_method        = v_pay,
      wire_causale          = v_causale,
      payment_status        = case when v_claim then 'in_attesa' else payment_status end,
      status                = case when status in ('Ordine ricevuto', 'Ordine confermato') then 'Ordine da pagare' else status end,
      customer_confirmed_at = v_now,
      updated_at            = v_now
    where id = o.id;

    update public.transactions set
      amount = v_new_tot,
      payment_method = case when v_pay = 'contanti' then 'Contanti' else 'Bonifico bancario' end,
      updated_at = v_now
    where order_id = o.id and type = 'incasso' and status <> 'Incassata';
  end loop;

  return public.get_customer_shipping(p_token);
end;
$$;
revoke all on function public.submit_customer_shipping(text, jsonb) from public;
grant execute on function public.submit_customer_shipping(text, jsonb) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Sync Excel -> Supabase: se il cliente ha già compilato il modulo e nel file le
-- celle sono vuote, teniamo i dati del cliente (indirizzo, telefono, spedizione).
-- -----------------------------------------------------------------------------
do $mig$
declare
  v_src text;
  v_old text;
  r     record;
begin
  select pg_get_functiondef('public.sync_excel_orders(jsonb,jsonb,jsonb)'::regprocedure) into v_src;
  v_old := v_src;

  for r in select * from (values
    ($a$select * into v_existing from public.orders where order_number = v_num;$a$,
     $b$select * into v_existing from public.orders where order_number = v_num;
    if found and v_existing.customer_confirmed_at is not null and coalesce((o->>'sped_addeb')::numeric, 0) = 0 then
      v_amount := v_amount + coalesce(v_existing.shipping_cost, 0);
    end if;$b$),
    ($a$customer_phone      = coalesce(o->>'telefono', ''),$a$,
     $b$customer_phone      = coalesce(nullif(o->>'telefono', ''), case when customer_confirmed_at is not null then customer_phone end, ''),$b$),
    ($a$delivery_method     = case when coalesce(o->>'indirizzo', '') <> '' then 'home' else 'hand' end,$a$,
     $b$delivery_method     = case when customer_confirmed_at is not null then delivery_method when coalesce(o->>'indirizzo', '') <> '' then 'home' else 'hand' end,$b$),
    ($a$delivery_address    = o->>'indirizzo',$a$,
     $b$delivery_address    = case when customer_confirmed_at is not null and coalesce(o->>'indirizzo', '') = '' then delivery_address else o->>'indirizzo' end,$b$),
    ($a$delivery_zip        = o->>'cap',$a$,
     $b$delivery_zip        = case when customer_confirmed_at is not null and coalesce(o->>'cap', '') = '' then delivery_zip else o->>'cap' end,$b$),
    ($a$delivery_city       = o->>'citta',$a$,
     $b$delivery_city       = case when customer_confirmed_at is not null and coalesce(o->>'citta', '') = '' then delivery_city else o->>'citta' end,$b$),
    ($a$delivery_province   = o->>'provincia',$a$,
     $b$delivery_province   = case when customer_confirmed_at is not null and coalesce(o->>'provincia', '') = '' then delivery_province else o->>'provincia' end,$b$),
    ($a$shipping_cost       = coalesce((o->>'sped_addeb')::numeric, 0),$a$,
     $b$shipping_cost       = case when customer_confirmed_at is not null and coalesce((o->>'sped_addeb')::numeric, 0) = 0 then shipping_cost else coalesce((o->>'sped_addeb')::numeric, 0) end,$b$)
  ) as t(old_txt, new_txt)
  loop
    if position(r.old_txt in v_src) = 0 then
      raise exception 'Sostituzione non riuscita, testo non trovato: %', left(r.old_txt, 80);
    end if;
    v_src := replace(v_src, r.old_txt, r.new_txt);
  end loop;

  execute v_src;
end
$mig$;
