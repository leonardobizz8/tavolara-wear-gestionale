-- Modulo universale (ordini.tavolarawear.it): il cliente sceglie le magliette,
-- poi indirizzo e pagamento come nel modulo spedizione personale.

-- Dati pubblici per costruire il modulo: prezzi, spedizioni e varianti disponibili.
create or replace function public.get_universal_form()
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select jsonb_build_object(
    'config', (select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from public.config
               where key in ('shirt_price', 'shipping_home', 'shipping_locker', 'shipping_hand')),
    'variants', (select coalesce(jsonb_agg(jsonb_build_object(
                   'color', color, 'color_code', color_code, 'size', size, 'available', is_available)
                   order by color_code,
                   array_position(array['S','M','L','XL','XXL','3XL'], size)), '[]'::jsonb)
                 from public.product_variants)
  );
$$;

-- Crea l'ordine e registra subito consegna e pagamento (tutto o niente).
create or replace function public.create_customer_order(p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
declare
  v_first  text := initcap(trim(coalesce(p_data->>'first_name', '')));
  v_last   text := initcap(trim(coalesce(p_data->>'last_name', '')));
  v_email  text := lower(trim(coalesce(p_data->>'email', '')));
  v_method text := coalesce(p_data->>'delivery_method', '');
  v_res    jsonb;
  v_token  text;
begin
  if v_first = '' or v_last = '' then raise exception 'Scrivi nome e cognome.'; end if;
  if length(v_first) > 60 or length(v_last) > 60 then raise exception 'Nome o cognome troppo lunghi.'; end if;
  if jsonb_typeof(p_data->'items') <> 'array' or jsonb_array_length(p_data->'items') = 0 then
    raise exception 'Scegli almeno una maglietta.';
  end if;
  if jsonb_array_length(p_data->'items') > 30 then raise exception 'Troppe righe nell''ordine.'; end if;
  -- L'email è facoltativa: senza, usiamo un indirizzo interno che non viene mai mostrato.
  if v_email = '' then
    v_email := 'ordine-' || encode(gen_random_bytes(6), 'hex') || '@tavolarawear.it';
  end if;

  v_res := public.create_tavolara_order(
    jsonb_build_object('first_name', v_first, 'last_name', v_last, 'email', v_email,
                       'phone', p_data->>'phone',
                       'delivery_address', p_data->>'address', 'delivery_zip', p_data->>'zip',
                       'delivery_city', p_data->>'city', 'delivery_province', upper(coalesce(p_data->>'province', ''))),
    jsonb_build_object('delivery_method', v_method),
    p_data->'items'
  );
  v_token := v_res->'order'->>'order_token';

  -- Stesse regole e stessi aggiornamenti del modulo spedizione personale.
  return public.submit_customer_shipping(v_token, p_data - 'first_name' - 'last_name' - 'items')
         || jsonb_build_object('token', v_token);
end;
$$;

revoke all on function public.get_universal_form() from public;
revoke all on function public.create_customer_order(jsonb) from public;
grant execute on function public.get_universal_form() to anon, authenticated;
grant execute on function public.create_customer_order(jsonb) to anon, authenticated;
