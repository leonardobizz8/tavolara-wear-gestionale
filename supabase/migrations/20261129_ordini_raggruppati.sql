-- Ordini raggruppati: più ordini (es. amici) che partono in un'unica spedizione.
-- orders.shipping_group contiene il nome del gruppo (di solito la persona che riceve il pacco).
-- NULL = ordine spedito da solo. Lo gestisce solo il gestionale (policy "Admin manage orders").
alter table public.orders add column if not exists shipping_group text;

create index if not exists idx_orders_shipping_group
  on public.orders (shipping_group)
  where shipping_group is not null;
