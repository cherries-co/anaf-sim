# anaf-sim

Local simulator of ANAF's e-Factura API, its OAuth2 login and the VAT-registry lookup.
It has an admin console, plus a read-only SPV page per company that you can give to a customer.

- Nothing is built in. Companies, SPV users and OAuth apps come from a config file, the console, or the invoices you upload.
- Messages, downloads and companies come from the uploaded XML: seller, buyer, lines and totals.
- Wire formats follow ANAF's swagger files and live captures, error texts and typos included.

## Run

```bash
cp anaf-sim.example.json anaf-sim.json   # edit: your companies, users, app
npm ci
npm start                                # http://localhost:3003
```

Docker:

```bash
docker build -t anaf-sim .
docker run -p 3003:3003 -v "$PWD/anaf-sim.json:/config/anaf-sim.json:ro" -v anaf-sim-data:/data anaf-sim
```

Requires Node 26, which runs the `.ts` sources directly. State is one SQLite file.

## Configuration

| Env                        | Default                                                      | Meaning                                                                 |
| -------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `ANAF_SIM_PORT`            | `3003`                                                       | HTTP port                                                               |
| `ANAF_SIM_DATABASE`        | `data/anaf-sim.db`                                           | SQLite file                                                             |
| `ANAF_SIM_CONFIG`          | `./anaf-sim.json`, then `/config/anaf-sim.json` (if present) | Config file path; when set, the file must exist                         |
| `ANAF_SIM_CONFIG_JSON`     | —                                                            | The config inline, instead of a file                                    |
| `ANAF_SIM_ADMIN_PASSWORD`  | — (console open)                                             | Protects the console and `/api/admin/*`. Never the ANAF API or `/spv/*` |
| `ANAF_SIM_PUBLIC_URL`      | request origin                                               | Origin used in SPV links and connection hints                           |
| `ANAF_SIM_ANAF_PUBLIC_URL` | `https://webservicesp.anaf.ro`                               | Real ANAF public services, used for validation and the PDF              |

The config file (`anaf-sim.example.json`) has these keys:

- **`companies`**: `cui`, `name`, `vatPayer`, `registrationNumber`, `address`, `city`, `county`, `postalCode`, `iban`.
- **`users`**: `id`, `name`, `cuis`. These are the SPV users, each with the CUIs they hold SPV rights for.
- **`apps`**: `name`, `clientId`, `clientSecret`, `redirectUris`. These are the OAuth apps, with fixed credentials.
- **`settings`**: the console's settings.

The config is re-applied at every start. Entries declared in it are read-only in the console.

## Connect an app

```
ANAF_ENVIRONMENT=simulator
ANAF_LOGIN_BASE_URL=http://localhost:3003
ANAF_EFACTURA_BASE_URL=http://localhost:3003/prod/FCTEL/rest
ANAF_VAT_LOOKUP_URL=http://localhost:3003/PlatitorTvaRest/api/v9/ws/tva
ANAF_CLIENT_ID=<apps[].clientId>
ANAF_CLIENT_SECRET=<apps[].clientSecret>
```

**Connect** in the app opens the simulator's certificate page: pick an SPV user there.
For headless tests, add `identity_id=<user id>` to the authorize URL.

## What it does

| Endpoint                                                                   | Behaviour                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /anaf-oauth2/v1/authorize`                                            | Certificate picker (or `identity_id`) → `302 redirect_uri?code&state`. Only registered redirect URIs are accepted.                                                                                                         |
| `POST /anaf-oauth2/v1/token`                                               | Basic or body client auth. `authorization_code` (60 s, single use) and `refresh_token`. A refresh **rotates**: the old pair dies at once. JWT tokens, 90 days / 365 days.                                                  |
| `POST /{prod,test}/FCTEL/rest/upload`, `uploadb2c`                         | Answers like ANAF: SPV rights per CIF, parameter checks, 10 MB limit, SAX-style XML errors, `ExecutionStatus` envelope.                                                                                                    |
| `GET …/stareMesaj`                                                         | `in prelucrare` until the processing delay passes, then `ok` / `nok` + `id_descarcare`. `XML cu erori nepreluat de sistem` only when forced by a fault.                                                                    |
| `GET …/listaMesajeFactura`, `listaMesajePaginatieFactura`                  | The seller gets `FACTURA TRIMISA` (`id` = `id_descarcare`). A Romanian buyer gets `FACTURA PRIMITA` with its own `id`. A rejection gives `ERORI FACTURA`. `id_solicitare` = upload index; `data_creare` is Bucharest time. |
| `GET …/descarcare`                                                         | ZIP holding `semnatura_<index>.xml` + `<index>.xml`. On `ok` the second file is the uploaded bytes verbatim; on `nok` it is the `mesajEroriFactuta` error XML.                                                             |
| `POST /prod/FCTEL/rest/validare/{FACT1,FCN}`, `transformare/…`             | Passed through to ANAF's real public services. `validare` falls back to local checks when ANAF is unreachable.                                                                                                             |
| `POST /PlatitorTvaRest/api/v9/ws/tva` (also `/api/PlatitorTvaRest/v9/tva`) | v9 VAT lookup over the simulator's companies; 404 when none is found, as ANAF does.                                                                                                                                        |

**Processing** waits for the delay, then:

1. Rejects an invoice whose seller (for `autofactura`, its buyer) is not the uploading `cif`. This check is marked `[anaf-sim]`.
2. Rejects a duplicate (same seller, number and issue date as an accepted invoice) with ANAF's message. Of two copies, the earlier upload wins.
3. Validates the invoice:
   - `anaf` (default): ANAF's real validator, so you get ANAF's own error messages.
   - `local`: structural checks only, marked `[anaf-sim]`.
   - `none`: accepts everything.
4. Posts the messages and, for accepted invoices, records seller and buyer as companies.

A buyer message (`standard=RASP`) is accepted only from the invoice's buyer.

Quotas follow ANAF's published limits; you can turn them off in Settings.

**Faults** are armed in Settings or with `POST /api/admin/faults {"kind": …}`. Each fires once, on the next call that would otherwise succeed:

- `upload-rejected`, `upload-http-500`: the upload is refused and not recorded
- `upload-lost-response`: the upload is recorded and processed normally (messages, `descarcare`), but the client gets HTTP 502 instead of its `index_incarcare`
- `nok`, `xml-errors`
- `stuck`: the upload stays `in prelucrare` until the faults are cleared
- `token-rejected`, `rate-limited`

## Console (`/`)

- **Invoices:** seller → buyer, number, total and status. Each detail page shows:
  - the invoice laid out from the XML
  - the ANAF record and the SPV messages
  - every API call made for that invoice
  - the raw XML, the ZIP, and ANAF's own PDF
- **Companies:** each with its SPV mailbox and its SPV link.
- **Other pages:** SPV users, apps and live tokens (revocable), the API log with request and response bodies, and settings (faults and reset).

**Reset** deletes invoices, messages, tokens and the log, plus the companies, users and apps not in the config. It keeps settings, the upload/download numbering (an index the ERP still holds never names another invoice), and config entries with their SPV links.

## SPV link (`/spv/<token>`)

- One per company: read-only, in Romanian, no login.
- Shows the invoices the company sent (any status) and received (accepted), and its SPV message list.
- Each invoice can be opened, viewed as ANAF's PDF, or downloaded as XML or ZIP.
- To cut off old copies of the link, regenerate it from the company page.

## Public deployment

- Set `ANAF_SIM_ADMIN_PASSWORD`. Console sessions live on the server: Sign out or a password change ends them. Ten wrong passwords in 15 minutes lock that address out for the rest of the window.
- Console forms, the admin API and the certificate picker refuse requests a browser sent from another site.
- Bodies over 12 MB (console: 1 MB) are refused unread. The body of an upload without a valid token is never stored.
- Calls relayed to ANAF's public services share `ANAF_SIM_ANAF_RELAY_PER_MINUTE`, and PDFs are cached per document.

## Admin API (same access as the console)

| Method & path                                  | Purpose                                          |
| ---------------------------------------------- | ------------------------------------------------ |
| `GET /api/admin/state`                         | Settings, faults, companies, users, apps         |
| `PATCH /api/admin/settings`                    | Change settings                                  |
| `POST /api/admin/companies`                    | Add a company                                    |
| `POST /api/admin/users`                        | Add an SPV user                                  |
| `POST /api/admin/apps`                         | Add an OAuth app                                 |
| `DELETE /api/admin/{users,apps,companies}/:id` | Remove one not declared in the config            |
| `POST /api/admin/faults`                       | Arm a fault                                      |
| `DELETE /api/admin/faults`                     | Clear faults                                     |
| `POST /api/admin/process`                      | Finish every pending upload now                  |
| `GET /api/admin/uploads/:index`                | An upload, its XML, parsed document and messages |
| `POST /api/admin/reset`                        | Reset (see Console above)                        |

## Develop

```bash
npm run dev        # node --watch
npm test           # vitest, in-process, no network
npm run typecheck
```
