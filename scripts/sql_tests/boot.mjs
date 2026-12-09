import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'fs';
import { fileURLToPath } from "url"; const R = fileURLToPath(new URL("../../", import.meta.url));
export async function boot(upTo) {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`create extension if not exists pgcrypto;
   create schema if not exists extensions; create schema if not exists auth;
   create table auth.users(id uuid primary key default gen_random_uuid(), email text);
   create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
   create or replace function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('email', current_setting('request.jwt.claim.email', true)) $$;
   do $$ begin create role anon; exception when others then null; end $$;
   do $$ begin create role authenticated; exception when others then null; end $$;
   create publication supabase_realtime;
   create or replace function extensions.gen_random_bytes(int) returns bytea language sql as $$ select public.gen_random_bytes($1) $$;`);
  const files = [R+"supabase_tavolara_schema.sql", ...fs.readdirSync(R+"supabase/migrations").sort().map(f=>R+"supabase/migrations/"+f)];
  for (const f of files) {
    if (upTo && !upTo(f)) continue;
    try { await db.exec(fs.readFileSync(f,'utf8')); console.log("OK ", f.split('/').pop()); }
    catch(e){ console.log("ERR", f.split('/').pop(), e.message); if (f.includes('20261208')) throw e; }
  }
  return db;
}
if (process.argv[1].endsWith('boot.mjs')) { const db = await boot(); }
