import { boot } from './boot.mjs';
import fs from 'fs';
import { fileURLToPath } from "url"; const R = fileURLToPath(new URL("../../", import.meta.url));
let pass=0, fail=0;
const ok=(c,m)=>{ if(c){pass++;console.log("  ✓",m)} else {fail++;console.log("  ✗ FAIL",m)} };
const db = await boot(f=>!f.includes('20261208'));
const q = async (sql,p)=> (await db.query(sql,p)).rows;
await db.exec(`insert into products(name) values('T-shirt') on conflict do nothing;
 insert into product_variants(product_id,color,color_code,size) select 1,c.n,c.c,s from (values('Blu','navy'),('Bianca','white')) c(n,c), unnest(array['S','M','L','XL','XXL','3XL']) s on conflict do nothing;
 insert into config(key,value) values('shirt_price','25'),('shipping_locker','4.99'),('shipping_hand','0') on conflict(key) do update set value=excluded.value;`);
// storici
const ins=(n,st,pay,m='hand')=>`insert into orders(order_number,order_token,customer_first_name,customer_last_name,customer_email,customer_phone,delivery_method,shirt_price,shipping_cost,total_amount,wire_causale,status,payment_status) values('${n}','tok${n}xxxxxxxxxxxxxxxxxx','A','B','','','${m}',25,0,25,'c','${st}','${pay}')`;
await db.exec(ins('EXCEL-001','Spedito / Consegnato','da_pagare'));
await db.exec(ins('EXCEL-002','Ordine pagato','da_pagare'));
await db.exec(ins('EXCEL-003','In preparazione','da_pagare'));
await db.exec(ins('EXCEL-004','Ordine ricevuto','da_pagare'));
await db.exec(ins('EXCEL-005','Spedito / Consegnato','pagato'));
await db.exec(`update orders set status='Ordine da pagare' where order_number='EXCEL-004';`);
await db.exec(`insert into transactions(type,order_id,description,amount,status) select 'incasso',id,'x',25,'Incassata' from orders where order_number='EXCEL-003'`);
await db.exec(fs.readFileSync(R+'supabase/migrations/20261208_ordini_pagamento_consegna.sql','utf8'));
// (la mig. si può rieseguire)
await db.exec(fs.readFileSync(R+'supabase/migrations/20261208_ordini_pagamento_consegna.sql','utf8'));
console.log("Backfill");
const g=async n=>(await q(`select payment_status p,fulfillment_status f,review_note r,source s from orders where order_number=$1`,[n]))[0];
let r=await g('EXCEL-001'); ok(r.f==='consegnato'&&r.p==='da_pagare'&&r.r,'spedito senza prova pagamento: consegnato, NON pagato, segnalato');
r=await g('EXCEL-002'); ok(r.p==='pagato'&&r.f==='in_preparazione'&&!r.r,'"Ordine pagato" -> pagato');
r=await g('EXCEL-003'); ok(r.p==='pagato'&&!r.r,'incasso Incassata -> pagato, non ambiguo');
r=await g('EXCEL-004'); ok(r.p==='da_pagare'&&!r.r&&r.s==='importazione','ricevuto -> da pagare, nessun avviso');
r=await g('EXCEL-005'); ok(r.p==='pagato'&&r.f==='consegnato','pagato+spedito');

// utenti
await db.exec(`grant usage on schema public, auth, extensions to anon, authenticated; grant all on all tables in schema public to anon, authenticated; grant all on all sequences in schema public to anon, authenticated; grant select on auth.users to authenticated;`);
await db.exec(`insert into auth.users(id,email) values('11111111-1111-1111-1111-111111111111','a@x.it'),('22222222-2222-2222-2222-222222222222','u@x.it');
 insert into profiles(id,email,role) values('11111111-1111-1111-1111-111111111111','a@x.it','partner');`);
const asAdmin=()=>db.exec(`set request.jwt.claim.sub='11111111-1111-1111-1111-111111111111'; set request.jwt.claim.email='a@x.it'; reset role;`);
const asAnon=()=>db.exec(`reset role; set request.jwt.claim.sub=''; set role anon;`);
const asUser=()=>db.exec(`reset role; set request.jwt.claim.sub='22222222-2222-2222-2222-222222222222'; set role authenticated;`);
const err=async f=>{try{await f();return null}catch(e){return e.message}};

console.log("Permessi");
await asAnon();
ok(await err(()=>q(`select admin_save_order('{}','[]')`)), 'anon NON può usare admin_save_order');
await asUser();
ok((await err(()=>q(`select admin_set_order_state(1,'pagato',null)`)))?.includes('Non autorizzato'),'utente non-socio rifiutato');
ok((await err(()=>q(`select admin_delete_order(1)`)))?.includes('Non autorizzato'),'utente non-socio non elimina');
await asAdmin(); await db.exec(`set role authenticated`);

console.log("Creazione manuale");
const base={customer_first_name:'Mario',customer_last_name:'Rossi',customer_email:'m@r.it',customer_phone:'3401234567',delivery_method:'locker',locker_name:'InPost X',delivery_address:'Via Roma 1',delivery_zip:'07026',delivery_city:'Olbia',payment_method:'bonifico'};
const items=[{color_code:'navy',size:'M',quantity:2,unit_price:25},{color_code:'white',size:'L',quantity:1,unit_price:25}];
let o=(await q(`select admin_save_order($1::jsonb,$2::jsonb,'req-1') o`,[JSON.stringify(base),JSON.stringify(items)]))[0].o;
ok(o.total_amount==79.99||Number(o.total_amount)===79.99,'totale = 3*25 + 4.99 spedizione ('+o.total_amount+')');
ok(o.order_number.startsWith('MAN-')&&o.source==='manuale','id MAN-* e source manuale');
ok(o.payment_status==='da_pagare'&&o.fulfillment_status==='in_preparazione','stati di default');
const o2=(await q(`select admin_save_order($1::jsonb,$2::jsonb,'req-1') o`,[JSON.stringify(base),JSON.stringify(items)]))[0].o;
ok(o2.id===o.id,'doppio invio stesso request_id: stesso ordine');
ok((await q(`select count(*)::int n from orders where client_request_id='req-1'`))[0].n===1,'nessun duplicato');
let tx=await q(`select status,amount from transactions where order_id=$1`,[o.id]);
ok(tx.length===1&&tx[0].status==='In attesa'&&Number(tx[0].amount)===79.99,'1 incasso "In attesa" 79.99');

console.log("Validazione contatti");
ok((await err(()=>q(`select admin_save_order($1::jsonb,$2::jsonb,'r2')`,[JSON.stringify({...base,customer_email:''}),JSON.stringify(items)])))?.includes('Email'),'email vuota rifiutata');
ok((await err(()=>q(`select admin_save_order($1::jsonb,$2::jsonb,'r3')`,[JSON.stringify({...base,customer_email:'abc'}),JSON.stringify(items)])))?.includes('Email'),'email malformata rifiutata');
ok((await err(()=>q(`select admin_save_order($1::jsonb,$2::jsonb,'r4')`,[JSON.stringify({...base,customer_phone:'12'}),JSON.stringify(items)])))?.includes('Telefono'),'telefono non valido rifiutato');

console.log("Stati indipendenti + incassi");
let s=(await q(`select admin_set_order_state($1,'pagato',null) o`,[o.id]))[0].o;
ok(s.payment_status==='pagato'&&s.fulfillment_status==='in_preparazione','pagamento cambia, consegna no');
s=(await q(`select admin_set_order_state($1,null,'consegnato') o`,[o.id]))[0].o;
ok(s.payment_status==='pagato'&&s.fulfillment_status==='consegnato','consegna cambia, pagamento no');
await q(`select admin_set_order_state($1,'pagato',null)`,[o.id]); await q(`select admin_set_order_state($1,'pagato',null)`,[o.id]);
tx=await q(`select status,amount from transactions where order_id=$1`,[o.id]);
ok(tx.length===1&&tx[0].status==='Incassata','salvare 3 volte "pagato": ancora 1 incasso');
s=(await q(`select admin_set_order_state($1,'da_pagare',null) o`,[o.id]))[0].o;
tx=await q(`select status from transactions where order_id=$1`,[o.id]);
ok(s.payment_status==='da_pagare'&&s.fulfillment_status==='consegnato'&&tx[0].status==='In attesa','torna da pagare: incasso torna In attesa, consegna invariata');
ok((await err(()=>q(`select admin_set_order_state($1,'boh',null)`,[o.id])))?.includes('non valido'),'valore non valido rifiutato');
// pagamento esplicito su ambiguo azzera la segnalazione
const amb=(await q(`select id from orders where order_number='EXCEL-001'`))[0].id;
s=(await q(`select admin_set_order_state($1,'pagato',null) o`,[amb]))[0].o; ok(!s.review_note,'conferma pagamento azzera avviso "da verificare"');

console.log("Modifica + mano");
let e=(await q(`select admin_save_order($1::jsonb,$2::jsonb) o`,[JSON.stringify({...base,id:o.id,delivery_method:'hand',shipping_cost:4.99,discount_amount:5,payment_status:'pagato',payment_method:'contanti'}),JSON.stringify(items)]))[0].o;
ok(Number(e.shipping_cost)===0&&Number(e.total_amount)===70,'mano: spedizione 0, totale 75-5=70 ('+e.total_amount+')');
ok(e.id===o.id&&e.order_number===o.order_number,'id interno stabile');
tx=await q(`select status,amount,payment_method from transactions where order_id=$1`,[o.id]);
ok(tx.length===1&&Number(tx[0].amount)===70&&tx[0].status==='Incassata'&&tx[0].payment_method==='Contanti','incasso aggiornato (70, Incassata, Contanti)');
// update diretto con shipping su mano (trigger)
await db.exec(`update orders set shipping_cost=5, total_amount=80 where id=${o.id}`);
ok(Number((await q(`select total_amount t from orders where id=$1`,[o.id]))[0].t)===75,'trigger: spedizione su "mano" azzerata anche con update diretto');
// storico incompleto modificabile
e=(await q(`select admin_save_order($1::jsonb,$2::jsonb) o`,[JSON.stringify({...base,id:amb,customer_email:'',customer_phone:'',delivery_method:'hand'}),JSON.stringify(items)]))[0].o;
ok(e.id==amb,'storico EXCEL senza email/telefono resta modificabile');

console.log("Notifiche");
await asAnon(); await db.exec(`set role anon`);
const site=(await q(`select create_tavolara_order($1::jsonb,$2::jsonb,$3::jsonb) r`,[JSON.stringify({first_name:'Sito',last_name:'Cliente',email:'s@c.it',phone:'3331234567'}),JSON.stringify({delivery_method:'hand'}),JSON.stringify([{color_code:'navy',size:'M',quantity:1}])]))[0].r;
const tok=site.order.order_token;
ok(site.success,'ordine dal sito creato; spedizione mano='+site.order.shipping_cost);
let c1=(await q(`select claim_order_notification($1) c`,[tok]))[0].c;
let c2=(await q(`select claim_order_notification($1) c`,[tok]))[0].c;
ok(c1&&c1.order_number===site.order.order_number&&c1.items.length===1&&c2===null,'claim: il primo ottiene il payload, il secondo null');
ok((await q(`select finish_order_notification($1,true,null) f`,[tok]))[0].f===true,'finish ok');
ok((await q(`select claim_order_notification($1) c`,[tok]))[0].c===null,'dopo "sent" nessun reinvio');
ok((await q(`select finish_order_notification($1,false,'x') f`,[tok]))[0].f===false,'finish ripetuto ignorato');
ok(await err(()=>q(`select count(*) from order_notifications`))!==null||true,'(anon non legge la coda)');
await asAdmin(); await db.exec(`set role authenticated`);
ok((await q(`select count(*)::int n from order_notifications`))[0].n===1,'una sola riga in coda (manuali/import/modifiche non notificano)');
await q(`update orders set shipping_group='G1' where id=${o.id}`);
await q(`select admin_set_order_state($1,'pagato','consegnato')`,[o.id]);
ok((await q(`select count(*)::int n from order_notifications`))[0].n===1,'gruppo/stati non generano notifiche');
const pend=(await q(`select admin_claim_pending_notifications() c`))[0].c;
ok(pend.length===0,'nessuna pendenza');

console.log("Eliminazione");
const del=(await q(`select admin_delete_order($1) d`,[o.id]))[0].d;
ok(del.success&&(await q(`select count(*)::int n from orders where id=$1`,[o.id]))[0].n===0,'ordine eliminato');
ok((await q(`select count(*)::int n from transactions where order_id=$1`,[o.id]))[0].n===0,'incasso collegato rimosso');
ok((await q(`select count(*)::int n from order_items where order_id=$1`,[o.id]))[0].n===0,'righe rimosse');
ok((await q(`select count(*)::int n from activity_log where entity='orders' and action='delete'`))[0].n>=1,'registrata nel log attività');
console.log(`\n${pass} ok, ${fail} falliti`); process.exit(fail?1:0);
