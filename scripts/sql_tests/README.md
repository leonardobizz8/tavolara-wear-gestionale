# Test della migrazione ordini (Postgres reale in locale, senza Supabase)

```bash
cd scripts/sql_tests && npm init -y && npm i @electric-sql/pglite && node t.mjs
```
Applica schema + migrazioni e verifica stati indipendenti, incassi idempotenti, validazioni,
notifiche una-sola-volta, permessi ed eliminazione (41 controlli).
