import { html, raw, type SafeHtml } from './html.ts'

const STYLES = `
:root {
  --bg: #f4f6f9; --surface: #fff; --text: #172033; --muted: #5d6b82; --line: #e2e7ef; --line-strong: #cfd6e2;
  --accent: #1d4f91; --accent-soft: #e8f0fb; --ok: #12784a; --ok-soft: #e3f5ec; --bad: #b42318; --bad-soft: #fdecea;
  --pending: #9a6700; --pending-soft: #fff4d6; --in: #5b3cc4; --in-soft: #efeafd; --radius: 10px;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: var(--text); background: var(--bg); }
a { color: var(--accent); text-decoration: none; } a:hover { text-decoration: underline; }
header.top { background: #0f2a4d; color: #fff; }
header.top .inner { max-width: 1280px; margin: 0 auto; padding: 0 24px; display: flex; align-items: center; gap: 28px; height: 54px; }
header.top .brand { font-weight: 700; letter-spacing: .2px; color: #fff; display: flex; align-items: center; gap: 8px; }
header.top .brand small { font-weight: 500; opacity: .7; }
header.top nav { display: flex; gap: 4px; flex: 1; }
header.top nav a { color: #c9d6ea; padding: 6px 12px; border-radius: 6px; }
header.top nav a:hover { color: #fff; background: rgba(255,255,255,.08); text-decoration: none; }
header.top nav a.active { color: #fff; background: rgba(255,255,255,.14); }
header.top .right { color: #c9d6ea; font-size: 13px; }
header.top .right a { color: #c9d6ea; }
main { max-width: 1280px; margin: 0 auto; padding: 24px; }
h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 0 0 12px; } h3 { font-size: 14px; margin: 0 0 8px; }
.subtitle { color: var(--muted); margin: 0 0 20px; }
.page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
.page-head .actions { display: flex; gap: 8px; flex-wrap: wrap; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 18px 20px; margin-bottom: 18px; }
.card.flush { padding: 0; overflow: hidden; }
.card.flush > h2 { padding: 16px 20px 0; }
.grid { display: grid; gap: 18px; } .grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); } .grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px; }
.stat { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 12px 16px; }
.stat .value { font-size: 22px; font-weight: 700; } .stat .label { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .4px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: 12px; text-transform: uppercase; letter-spacing: .4px; color: var(--muted); font-weight: 600; background: #f9fafc; }
tr:last-child td { border-bottom: none; }
tbody tr.link:hover { background: #f6f9fe; cursor: pointer; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.nowrap { white-space: nowrap; }
.mono { font-family: var(--mono); font-size: 12.5px; }
.muted { color: var(--muted); } .small { font-size: 12px; }
.pill { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; border: 1px solid transparent; }
.pill-ok { color: var(--ok); background: var(--ok-soft); } .pill-bad { color: var(--bad); background: var(--bad-soft); }
.pill-pending { color: var(--pending); background: var(--pending-soft); } .pill-in { color: var(--in); background: var(--in-soft); }
.pill-out { color: var(--accent); background: var(--accent-soft); } .pill-neutral { color: var(--muted); background: #eef1f5; }
.pill-config { color: #475467; background: #eef1f5; border-color: var(--line-strong); }
dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; }
dl.facts dt { color: var(--muted); } dl.facts dd { margin: 0; word-break: break-word; }
.button, button { display: inline-flex; align-items: center; gap: 6px; font: inherit; font-weight: 600; font-size: 13px; padding: 7px 14px; border-radius: 7px; border: 1px solid var(--line-strong); background: var(--surface); color: var(--text); cursor: pointer; text-decoration: none; }
.button:hover, button:hover { background: #f3f6fa; text-decoration: none; }
.button.primary, button.primary { background: var(--accent); border-color: var(--accent); color: #fff; } .button.primary:hover, button.primary:hover { background: #173f74; }
.button.danger, button.danger { color: var(--bad); border-color: #f1c0bb; } .button.small, button.small { padding: 3px 10px; font-size: 12px; }
form.inline { display: inline; }
label { display: block; font-weight: 600; font-size: 13px; margin-bottom: 4px; }
input[type=text], input[type=number], input[type=password], input[type=url], select, textarea { font: inherit; width: 100%; padding: 7px 10px; border: 1px solid var(--line-strong); border-radius: 7px; background: #fff; }
textarea { font-family: var(--mono); font-size: 12.5px; }
::placeholder { color: #a3adbd; }
td.request { overflow-wrap: anywhere; }
.field { margin-bottom: 12px; } .field .hint { color: var(--muted); font-size: 12px; margin-top: 3px; }
.form-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.check { display: flex; align-items: center; gap: 8px; font-weight: 500; }
pre.code { background: #0f1b2d; color: #dbe6f6; padding: 14px 16px; border-radius: 8px; overflow: auto; max-height: 560px; font: 12px/1.55 var(--mono); margin: 0; white-space: pre; }
.notice { padding: 10px 14px; border-radius: 8px; margin-bottom: 16px; border: 1px solid; }
.notice.info { background: var(--accent-soft); border-color: #c4d7f2; } .notice.warn { background: var(--pending-soft); border-color: #f0d68a; }
.notice.bad { background: var(--bad-soft); border-color: #f1c0bb; } .notice.ok { background: var(--ok-soft); border-color: #b5e2c9; }
ul.errors { margin: 0; padding-left: 18px; } ul.errors li { margin-bottom: 6px; font-family: var(--mono); font-size: 12.5px; }
details summary { cursor: pointer; font-weight: 600; } details[open] summary { margin-bottom: 10px; }
.empty { padding: 28px; text-align: center; color: var(--muted); }
.filters { display: flex; gap: 10px; align-items: end; flex-wrap: wrap; padding: 14px 20px; border-bottom: 1px solid var(--line); }
.filters .field { margin: 0; min-width: 180px; }
.timeline { list-style: none; margin: 0; padding: 0; } .timeline li { padding: 4px 0 4px 18px; position: relative; }
.timeline li::before { content: ""; position: absolute; left: 3px; top: 12px; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }
.copy { display: flex; gap: 8px; } .copy input { font-family: var(--mono); font-size: 12px; }
.invoice { background: #fff; }
.invoice .doc-head { display: flex; justify-content: space-between; gap: 20px; border-bottom: 2px solid var(--text); padding-bottom: 14px; margin-bottom: 16px; }
.invoice .doc-title { font-size: 20px; font-weight: 700; } .invoice .doc-number { font-size: 15px; }
.invoice .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 18px; }
.invoice .party h3 { text-transform: uppercase; font-size: 11px; letter-spacing: .6px; color: var(--muted); margin-bottom: 4px; }
.invoice .party .name { font-weight: 700; font-size: 15px; margin-bottom: 4px; }
.invoice .totals { margin-left: auto; width: min(100%, 380px); margin-top: 12px; }
.invoice .totals td { border: none; padding: 4px 0; } .invoice .totals tr.grand td { font-weight: 700; font-size: 15px; border-top: 2px solid var(--text); padding-top: 8px; }
.invoice .section { margin-top: 18px; }
.banner { background: #fff4d6; color: #5c4400; border-bottom: 1px solid #f0d68a; padding: 8px 24px; text-align: center; font-size: 13px; }
.login { max-width: 420px; margin: 80px auto; }
.user-option { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
.user-option:last-child { border-bottom: none; }
@media (max-width: 900px) { .grid-2, .grid-3, .stats, .invoice .parties { grid-template-columns: 1fr; } }
`

const htmlDocument = (title: string, body: SafeHtml, refreshSeconds?: number): SafeHtml =>
  html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        ${refreshSeconds ? html`<meta http-equiv="refresh" content="${refreshSeconds}" />` : ''}
        <title>${title}</title>
        <style>
          ${raw(STYLES)}
        </style>
      </head>
      <body>
        ${body}
        <script>
          ${raw(`document.addEventListener('click', (event) => {
          const row = event.target.closest('tr[data-href]')
          if (row && !event.target.closest('a, button, form')) location.href = row.dataset.href
          const copy = event.target.closest('[data-copy]')
          if (copy) { navigator.clipboard.writeText(document.getElementById(copy.dataset.copy).value); copy.textContent = 'Copied' }
        })`)}
        </script>
      </body>
    </html>`

export type ConsoleSection = 'invoices' | 'companies' | 'users' | 'apps' | 'log' | 'settings'

const sections: [ConsoleSection, string, string][] = [
  ['invoices', 'Invoices', '/'],
  ['companies', 'Companies', '/companies'],
  ['users', 'SPV users', '/users'],
  ['apps', 'Apps & tokens', '/apps'],
  ['log', 'API log', '/log'],
  ['settings', 'Settings', '/settings'],
]

export const consolePage = (options: {
  title: string
  section: ConsoleSection
  body: SafeHtml
  refreshSeconds?: number
  signedIn: boolean
}): SafeHtml =>
  htmlDocument(
    `${options.title} · anaf-sim`,
    html`<header class="top">
        <div class="inner">
          <a class="brand" href="/">anaf-sim <small>ANAF e-Factura simulator</small></a>
          <nav>
            ${sections.map(
              ([key, label, href]) =>
                html`<a href="${href}" class="${key === options.section ? 'active' : ''}">${label}</a>`,
            )}
          </nav>
          <div class="right">${options.signedIn ? html`<a href="/logout">Sign out</a>` : ''}</div>
        </div>
      </header>
      <main>${options.body}</main>`,
    options.refreshSeconds,
  )

/** Pages a non-admin sees: the certificate login and the per-company SPV view. */
export const publicPage = (options: {
  title: string
  body: SafeHtml
  refreshSeconds?: number
  headerRight?: SafeHtml | string
}): SafeHtml =>
  htmlDocument(
    options.title,
    html`<div class="banner">
        Simulator ANAF e-Factura — mediu de test. Documentele de aici <strong>nu</strong> ajung la ANAF.
      </div>
      <header class="top">
        <div class="inner">
          <span class="brand">SPV <small>Spațiul Privat Virtual · simulare</small></span>
          <nav></nav>
          <div class="right">${options.headerRight ?? ''}</div>
        </div>
      </header>
      <main>${options.body}</main>`,
    options.refreshSeconds,
  )
