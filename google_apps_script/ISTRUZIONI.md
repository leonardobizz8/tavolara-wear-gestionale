# Collegare il foglio Google al modulo "Spedizione e pagamento"

Quando un cliente compila il modulo, il gestionale scrive da solo nel foglio:
telefono, indirizzo, CAP, città, provincia, tipo di spedizione e pagamento scelto.
Per farlo servono 4 passaggi, da fare una volta sola (circa 10 minuti).

## 1. Trasforma l'Excel in Foglio Google
Il file su Drive oggi è un `.xlsx`: Google non permette agli script di modificarlo.
1. Apri il file su Google Drive.
2. **File → Salva come Fogli Google**. Si crea una copia (stesso nome, senza `.xlsx`).
3. D'ora in poi lavorate **solo su questa copia**. L'`.xlsx` vecchio rinominatelo
   (es. "VECCHIO – non usare") così nessuno lo modifica per sbaglio.
4. Condividi la copia: **Chiunque abbia il link → Visualizzatore** (serve al gestionale per leggerla).

## 2. Incolla lo script
1. Nel nuovo Foglio Google: **Estensioni → Apps Script**.
2. Cancella tutto quello che c'è e incolla il contenuto di `TavolaraOrdini.gs`.
3. Nella riga `var SECRET = '...'` metti una parola segreta lunga a tua scelta
   (es. 30 lettere e numeri a caso). Tienila: serve al punto 4.
4. Salva (icona dischetto).

## 3. Pubblica lo script come App web
1. In alto a destra **Esegui il deployment → Nuovo deployment**.
2. Tipo: **App web**.
   - Esegui come: **Me**
   - Chi ha accesso: **Chiunque**
3. **Esegui il deployment** e autorizza con il tuo account Google
   (Google mostra un avviso "app non verificata": è il tuo script, scegli *Avanzate → Vai a…*).
4. Copia l'**URL dell'app web** (finisce con `/exec`).

## 4. Collega il gestionale
Su Vercel → progetto → **Settings → Environment Variables** aggiungi:

| Nome | Valore |
|---|---|
| `GOOGLE_SHEET_WEBHOOK_URL` | l'URL `/exec` del punto 3 |
| `GOOGLE_SHEET_WEBHOOK_SECRET` | la parola segreta del punto 2 |

Poi fai **Redeploy**. Per provarlo in locale mettile anche nel tuo `.env`.

Infine nel gestionale, in Impostazioni → Excel / Google Drive, incolla il **link del nuovo
Foglio Google** al posto di quello vecchio, così la sincronizzazione legge il file giusto.

## Cosa scrive e cosa no
- Scrive solo nelle righe del cliente (trovate con "N. ordine").
- Se mancano, aggiunge in fondo le colonne **Pagamento scelto** e **Note cliente**.
- **Non** tocca mai le celle con formule né la colonna "Pagamento ricevuto":
  quella la segnate voi quando arrivano i soldi.
- Se lo script non risponde, il cliente non se ne accorge: i dati restano comunque nel gestionale.
