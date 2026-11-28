-- Codici sconto "amici": 5 € in meno su ogni maglietta (30 € -> 25 €).
-- Nuovo tipo di sconto 'per_item' (valore × numero di magliette), oltre a 'fixed' e 'percentage'.

-- 1) create_tavolara_order: calcolo dello sconto per maglietta
do $do$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.create_tavolara_order(jsonb,jsonb,jsonb)'::regprocedure);
  if position('per_item' in v_def) = 0 then
    v_def := replace(v_def,
      $a$v_disc_amt := case when v_disc.discount_type = 'percentage'$a$,
      $b$v_disc_amt := case when v_disc.discount_type = 'per_item'
                         then round(v_disc.discount_value * v_qty, 2)
                         when v_disc.discount_type = 'percentage'$b$);
    if position('per_item' in v_def) = 0 then raise exception 'create_tavolara_order: punto di modifica non trovato'; end if;
    execute v_def;
  end if;
end
$do$;

-- 2) Messaggio di conferma del codice
create or replace function public.validate_discount_code(p_code text)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public'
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
    'message', case d.discount_type
      when 'per_item' then format('Codice amici: %s € in meno su ogni maglietta!', to_char(d.discount_value, 'FM999990.00'))
      when 'percentage' then format('Sconto del %s%% applicato!', to_char(d.discount_value, 'FM990'))
      else format('Sconto di %s € applicato con successo!', to_char(d.discount_value, 'FM999990.00')) end
  );
end;
$$;

-- 3) Il modulo universale passa il codice sconto
do $do$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.create_customer_order(jsonb)'::regprocedure);
  if position('discount_code' in v_def) = 0 then
    v_def := replace(v_def,
      $a$jsonb_build_object('delivery_method', v_method),$a$,
      $b$jsonb_build_object('delivery_method', v_method, 'discount_code', p_data->>'discount_code'),$b$);
    if position('discount_code' in v_def) = 0 then raise exception 'create_customer_order: punto di modifica non trovato'; end if;
    v_def := replace(v_def, $a$p_data - 'first_name' - 'last_name' - 'items')$a$,
                            $b$p_data - 'first_name' - 'last_name' - 'items' - 'discount_code')$b$);
    execute v_def;
  end if;
end
$do$;

-- 4) I codici amici
insert into public.discount_codes (code, discount_type, discount_value, is_active, usage_count, max_uses)
values ('ANDRE', 'per_item', 5, true, 0, null),
       ('BIZ', 'per_item', 5, true, 0, null),
       ('BOLOGNA', 'per_item', 5, true, 0, null),
       ('IMOLA', 'per_item', 5, true, 0, null),
       ('ZORRO', 'per_item', 5, true, 0, null)
on conflict (code) do update set discount_type = excluded.discount_type,
  discount_value = excluded.discount_value, is_active = true, updated_at = now();

-- 5) Decisione finale: il codice amici è TAVOLARA5 (5 € in meno a maglietta); gli altri restano disattivati.
update public.discount_codes set discount_type = 'per_item', discount_value = 5, is_active = true, updated_at = now()
where code = 'TAVOLARA5';
update public.discount_codes set is_active = false, updated_at = now()
where code in ('ANDRE', 'BIZ', 'BOLOGNA', 'IMOLA', 'ZORRO');
