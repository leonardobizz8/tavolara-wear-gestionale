-- Il modulo clienti offre solo locker InPost o consegna a mano (niente spedizione a casa).
-- Il cliente lascia il suo indirizzo (via + civico, CAP, città, provincia) e sceglie
-- un locker InPost vicino: il locker finisce in orders.locker_name
-- ("InPost <codice> — <descrizione>, <via>, <CAP> <città>"), l'indirizzo del cliente
-- in delivery_address / delivery_zip / delivery_city / delivery_province.
-- Il gestionale può ancora registrare a mano ordini 'home' (vincolo della tabella invariato).
do $do$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.submit_customer_shipping(text, jsonb)'::regprocedure);
  if position('Scegli tra locker InPost e consegna a mano' in v_def) = 0 then
    v_def := replace(v_def,
      $a$if v_method not in ('home', 'locker', 'hand') then
    raise exception 'Scegli come ricevere le magliette';$a$,
      $b$if v_method not in ('locker', 'hand') then
    raise exception 'Scegli tra locker InPost e consegna a mano';$b$);
    if position('Scegli tra locker InPost e consegna a mano' in v_def) = 0 then
      raise exception 'submit_customer_shipping: punto di modifica non trovato';
    end if;
    v_def := replace(v_def,
      $a$if v_method = 'locker' and v_locker = '' then
      raise exception 'Inserisci il nome del locker o punto di ritiro';$a$,
      $b$if v_prov !~ '^[A-Z]{2}$' then
      raise exception 'Inserisci la sigla della provincia (es. SS)';
    end if;
    if v_addr !~* '\S\s+([0-9]+\w*(/\w+)?|snc)$' then
      raise exception 'Inserisci via e numero civico';
    end if;
    if v_method = 'locker' and v_locker = '' then
      raise exception 'Scegli il locker InPost dove ritirare le magliette';$b$);
    execute v_def;
  end if;
end
$do$;
