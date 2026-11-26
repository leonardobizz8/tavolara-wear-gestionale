-- =============================================================================
-- Compatibilità con il modulo ordini pubblicato su tavolarawear.it/ordina (2026-11-26)
-- Il sito genera numeri ordine TW-YYYYMMDD-XXXXXXXX (8 caratteri) e li mostra al
-- cliente nella causale: il database deve conservarli identici.
-- Il carrello del sito consente fino a 99 pezzi per riga.
-- =============================================================================
do $mig$
declare
  v_src text;
begin
  select pg_get_functiondef('public.create_tavolara_order(jsonb,jsonb,jsonb)'::regprocedure) into v_src;
  v_src := replace(v_src, $r$'^TW-[0-9]{8}-[0-9A-F]{4}$'$r$, $r$'^TW-[0-9]{8}-[0-9A-F]{4,8}$'$r$);
  v_src := replace(v_src, 'v_item.quantity > 20', 'v_item.quantity > 99');
  v_src := replace(v_src, $r$if v_qty > 20 then raise exception 'Massimo 20 capi per ordine'; end if;$r$,
                          $r$if v_qty > 200 then raise exception 'Massimo 200 capi per ordine'; end if;$r$);
  if v_src not like '%[0-9A-F]{4,8}%' or v_src not like '%> 99%' or v_src not like '%v_qty > 200%' then
    raise exception 'Sostituzione non riuscita: funzione diversa da quella attesa';
  end if;
  execute v_src;
end
$mig$;
