# Sistema de restaurante — Fase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Phase 1 restaurant system: a local server in the restaurant plus a mobile web app for waiters (live floor plan, 3-tap ordering, split kitchen/bar tickets on thermal printers, reservations), and admin/owner screens (menu, shift open/close, cashier, dashboard), fully working without internet.

**Architecture:** One Node.js server on the restaurant PC owns a SQLite database, serves the built React app and a JSON API over the local wifi, pushes change notifications over a WebSocket, and prints ESC/POS tickets over TCP. Phones hold only unsent draft orders and an outbox (localStorage) that retries with idempotency keys. Money math lives in a `shared` package used by both sides.

**Tech Stack:** Node 22, TypeScript 5, npm workspaces, Fastify 5 (`@fastify/websocket`, `@fastify/multipart`, `@fastify/static`), `better-sqlite3`, `sharp`, `iconv-lite`, `qrcode`; React 18 + Vite 6 + React Router 7; Vitest + Testing Library; Playwright for the end-to-end test.

**Spec:** `docs/superpowers/specs/2026-11-15-sistema-restaurante-design.md`

## Global Constraints

- UI language: Spanish. All user-facing text in Spanish; code identifiers in English except domain enums below.
- Money: integer COP, no decimals anywhere. Display format `$ 202.000` (`formatCOP`).
- Prices include tax. Tax kinds: `impoconsumo` 8 % (default), `iva` 19 %, `exento` 0 %. Tax is computed and rounded per line: `base = Math.round(lineTotal / (1 + rate))`, `tax = lineTotal - base`.
- Suggested tip: 10 % of the pre-tax base, `Math.round`, editable/removable.
- Roles: `dueno`, `admin`, `mesero`. `dueno` and `admin` have identical permissions except only `dueno` can create admins.
- Waiters log in with a 4-digit PIN; dueño/admin with username + password.
- Without an open shift, waiters cannot use any order endpoint (`409 TURNO_CERRADO`) and see "Esperando apertura del turno".
- Payments are registered only by dueño/admin (caja). Methods: `efectivo`, `tarjeta`, `transferencia`.
- Reservation occupies its table 2 h for conflict detection; table shows "reservada" from 60 min before start.
- Table colors: libre gris, ocupada verde (with total), reservada amarillo (name + time), precuenta azul.
- Must work with no internet: no CDN assets, no external fonts, no external API calls at runtime.
- Phones are personal: plain HTTP on LAN, no service worker; client entry is the server's fixed IP.
- Every API error body is `{ error: CODE, ...details }` with the CODEs named in this plan.

## Review Focus

1. **Wifi drops during "Enviar"** → the phone retries the same `requestId`; the server returns the original result and prints nothing twice. (Task 8 `send is idempotent`, Task 13 `outbox retries with same requestId`.)
2. **Two waiters send to the same free table at the same moment** → exactly one account is created and both orders land on it. (Task 8 `concurrent first sends share one account`.)
3. **Kitchen printer unplugged** → tickets stay queued, a warning shows on the floor plan, and each ticket prints exactly once when the printer is back. (Task 7 `retries until printer responds`.)
4. **Admin changes a price mid-service** → lines already sent keep their price; open totals do not change. (Task 8 `sent lines keep price after product edit`.)
5. **Product marked agotado while a waiter has it in a draft** → send is rejected with `409 AGOTADO` naming the products, nothing is printed, the draft stays on the phone. (Task 8 `rejects unavailable products`, Task 15 `keeps draft on AGOTADO`.)

---

## File Structure

```
package.json                 workspaces: shared, server, client; scripts: dev, build, test, start
shared/src/types.ts          domain types and enums shared by server and client
shared/src/money.ts          line/account totals, tax, tip, formatCOP
server/src/app.ts            buildApp(deps) – registers plugins and feature routes
server/src/main.ts           production entry (reads env, starts app, backups, print worker)
server/src/db/schema.sql     full schema
server/src/db/db.ts          openDb(path), migrate
server/src/http/errors.ts    AppError, error handler
server/src/http/auth.ts      authenticate / requireRole / requireOpenShift hooks
server/src/realtime.ts       Hub: broadcast(event)
server/src/<feature>/        one folder per feature: service.ts (logic, takes db) + routes.ts
   users/ shift/ menu/ tables/ printing/ orders/ billing/ reservations/ reports/ system/
server/src/cli/setup.ts      creates the dueño account
server/test/helpers.ts       makeTestApp()
client/src/api.ts            fetch wrapper with token + ApiError
client/src/outbox.ts         localStorage outbox with retry
client/src/realtime.ts       useRealtime(): reconnecting WebSocket
client/src/state/session.ts  current user + shift
client/src/screens/          one file per screen
scripts/install-windows.ps1  start server at boot
```

---

### Task 1: Monorepo scaffold and shared money

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `shared/package.json`, `shared/src/types.ts`, `shared/src/money.ts`, `shared/test/money.test.ts`, `.gitignore` (node_modules, dist, data/)

**Interfaces:**
- Produces (`shared/src/types.ts`):
  ```ts
  export type Role = 'dueno' | 'admin' | 'mesero';
  export type PrinterTarget = 'cocina' | 'bar';
  export type TaxKind = 'impoconsumo' | 'iva' | 'exento';
  export type PaymentMethod = 'efectivo' | 'tarjeta' | 'transferencia';
  export type TableKind = 'normal' | 'domicilio_por_pagar' | 'consumo_personal';
  export type TableState = 'libre' | 'ocupada' | 'reservada' | 'precuenta';
  export type AccountStatus = 'abierta' | 'precuenta' | 'pagada' | 'cortesia';
  export interface ModifierRef { name: string; price: number }
  export interface DraftLine { productId: number; qty: number; note: string; modifierIds: number[] }
  export interface PricedLine { unitPrice: number; qty: number; taxKind: TaxKind; modifiers: ModifierRef[]; voided?: boolean }
  export interface Totals { total: number; base: number; tax: number }
  ```
  Entity interfaces (`User`, `Shift`, `Category`, `Product`, `Modifier`, `Table`, `Account`, `OrderLine`, `Payment`, `Reservation`, `Printer`) mirror the schema in Task 2 with camelCase fields.
- Produces (`shared/src/money.ts`): `TAX_RATES: Record<TaxKind, number>`, `lineTotal(l: PricedLine): number`, `lineTotals(l: PricedLine): Totals`, `sumTotals(lines: PricedLine[]): Totals` (skips voided), `suggestedTip(base: number): number`, `formatCOP(n: number): string`.

- [ ] **Step 1: Write failing tests** in `shared/test/money.test.ts`:
  ```ts
  const churrasco = { unitPrice: 45000, qty: 2, taxKind: 'impoconsumo', modifiers: [] };
  expect(lineTotal(churrasco)).toBe(90000);
  expect(lineTotals(churrasco)).toEqual({ total: 90000, base: 83333, tax: 6667 });
  expect(lineTotal({ unitPrice: 20000, qty: 2, taxKind: 'iva', modifiers: [{ name: 'queso', price: 3000 }] })).toBe(46000);
  expect(lineTotals({ unitPrice: 10000, qty: 1, taxKind: 'exento', modifiers: [] })).toEqual({ total: 10000, base: 10000, tax: 0 });
  expect(sumTotals([churrasco, { ...churrasco, voided: true }]).total).toBe(90000);
  expect(suggestedTip(83333)).toBe(8333);
  expect(formatCOP(202000)).toBe('$ 202.000');
  expect(formatCOP(0)).toBe('$ 0');
  expect(formatCOP(1500000)).toBe('$ 1.500.000');
  ```
- [ ] **Step 2:** Run `npm test -w shared` → FAIL (module not found).
- [ ] **Step 3:** Create workspace scaffolding (root scripts `test` runs all workspaces) and implement `money.ts`. `formatCOP` uses a manual thousands separator `.` (do not rely on `Intl` locale data).
- [ ] **Step 4:** Run `npm test -w shared` → PASS.
- [ ] **Step 5:** Commit `feat: monorepo scaffold and shared money helpers`.

---

### Task 2: Server skeleton, database, errors, realtime

**Files:**
- Create: `server/package.json`, `server/src/db/schema.sql`, `server/src/db/db.ts`, `server/src/http/errors.ts`, `server/src/realtime.ts`, `server/src/app.ts`, `server/test/helpers.ts`, `server/test/app.test.ts`

**Interfaces:**
- Produces:
  - `openDb(path: string | ':memory:'): Database` — enables WAL + foreign keys, runs `schema.sql` (idempotent `CREATE TABLE IF NOT EXISTS`).
  - `class AppError extends Error { constructor(status: number, code: string, details?: object) }` — the error handler renders `{ error: code, ...details }`.
  - `interface Deps { db: Database; now: () => Date; printerDriver: PrinterDriver; photosDir: string }` (PrinterDriver from Task 7; until then typed as `unknown`).
  - `buildApp(deps: Deps): Promise<FastifyInstance>`; decorates `app.hub: Hub`, `app.deps`.
  - `class Hub { broadcast(type: RealtimeEvent): void }` with `type RealtimeEvent = 'tables' | 'shift' | 'menu' | 'reservations' | 'printers'`; WebSocket at `GET /ws` sends `{"type": "<event>"}`.
  - `makeTestApp(opts?: { now?: Date })` → `{ app, db, clock: { set(d: Date) }, driver: FakeDriver, as(role: Role): { get, post, put, del } }` — `as()` creates a user of that role and returns inject helpers carrying its token (fill in once Task 3 exists).

**Schema (`schema.sql`)** — tables and the columns later tasks rely on:
`users(id, name, role, username UNIQUE NULL, pin_hash NULL, password_hash NULL, active)`,
`sessions(token PK, user_id, created_at)`,
`shifts(id, opened_by, opened_at, closed_at NULL, closed_by NULL, cash_base)`,
`categories(id, name, sort, target, photo_path NULL)`,
`products(id, category_id, code UNIQUE NULL, name, description, price, tax_kind, photo_path NULL, available, favorite, target_override NULL, sort)`,
`modifiers(id, product_id, name, price)`,
`tables(id, name, x, y, multiple, kind, active)`,
`accounts(id, table_id, name NULL, opened_by, opened_at, status, parent_account_id NULL, shift_id)`,
`order_lines(id, account_id, product_id, name, unit_price, tax_kind, qty, note, modifiers_json, target, added_by, sent_at, voided, voided_by NULL)`,
`sent_requests(request_id PK, response_json, created_at)`,
`payments(id, account_id, shift_id, method, amount, tip, paid_by, paid_at)`,
`printers(id, name, target UNIQUE, host, port DEFAULT 9100)`,
`print_jobs(id, target, payload BLOB, status, attempts, created_at, printed_at NULL)`,
`reservations(id, name, phone, people, table_id, starts_at, note, status, created_by, updated_by, created_at, updated_at)`.
Order lines copy `name`, `unit_price`, `tax_kind`, `target` and modifier names/prices at send time.

- [ ] **Step 1:** Tests in `server/test/app.test.ts`: `GET /api/health` → `200 {ok:true}`; a route throwing `new AppError(409,'X',{a:1})` → `409 {error:'X',a:1}`; opening a WebSocket client to `/ws` then calling `app.hub.broadcast('tables')` delivers `{"type":"tables"}`; `openDb(':memory:')` twice on the same file path does not throw.
- [ ] **Step 2:** Run `npm test -w server` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(server): skeleton, schema, errors, realtime hub`.

---

### Task 3: Users, login and roles

**Files:**
- Create: `server/src/users/service.ts`, `server/src/users/routes.ts`, `server/src/http/auth.ts`, `server/src/cli/setup.ts`, `server/test/users.test.ts`

**Interfaces:**
- Produces:
  - Hashing with Node `crypto.scrypt` (salted); no native deps.
  - `POST /api/login` body `{ userId: number, pin: string }` (waiter) or `{ username, password }` (dueño/admin) → `{ token, user: { id, name, role } }`; wrong credentials → `401 CREDENCIALES`.
  - `GET /api/login/waiters` (no auth) → `[{ id, name }]` active waiters, for the tap-your-name login screen.
  - `POST /api/logout`, `GET /api/me`.
  - Hooks: `authenticate` (Bearer token → `req.user`, else `401 NO_AUTENTICADO`), `requireRole(...roles)` (else `403 SIN_PERMISO`).
  - Admin endpoints (dueño/admin): `GET/PUT /api/users`; `POST /api/users` with `{ name, role }` (+ `username`, `password` for admin/dueño). **Waiters are registered with name only:** the server generates the PIN with `generatePin(db): string` — random 4 digits via `crypto.randomInt`, unique among active waiters, excluding trivial PINs (all-same digits like `1111`, and the sequences `0123`, `1234`, `2345`, `3456`, `4567`, `5678`, `6789`, `9876`, `8765`, `7654`, `6543`, `5432`, `4321`, `3210`). Response includes `pin` in plaintext **only on creation**. `POST /api/users/:id/reset-pin` → `{ pin }` with a new generated PIN. `POST /api/users/:id/print-pin` prints a small ticket "Nombre / PIN" to the `bar` printer (body `{ pin }`, since PINs are stored hashed). Only `dueno` may create role `admin` or `dueno`. Empty name → `400 NOMBRE_INVALIDO`.
  - CLI: `npm run setup -w server -- --name "Nombre" --username dueno --password <x>` creates the first dueño if none exists.

- [ ] **Step 1:** Tests: admin creates waiter `{name:'Santiago', role:'mesero'}` → 201 with `pin` matching `/^\d{4}$/`; that waiter logs in with it → token works on `/api/me`; wrong PIN → 401; `GET /api/users` never returns `pin`; `reset-pin` returns a different PIN and the old one stops working; `generatePin` with `crypto.randomInt` stubbed to return `1234` then `4821` returns `4821`; stubbed to return an existing waiter's PIN then another → returns the other; admin creating an `admin` → 403, dueño → 201; mesero calling `POST /api/users` → 403; deactivated user's token stops working.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; complete `makeTestApp().as(role)`. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(server): users, PIN/password login, roles`.

---

### Task 4: Shift open/close and the open-shift guard

**Files:**
- Create: `server/src/shift/service.ts`, `server/src/shift/routes.ts`, `server/test/shift.test.ts`
- Modify: `server/src/http/auth.ts` (add `requireOpenShift`)

**Interfaces:**
- Produces:
  - `currentShift(db): Shift | null`.
  - `GET /api/shift` (any logged-in) → `{ shift: Shift | null }`.
  - `POST /api/shift/open` (dueño/admin) `{ cashBase: number }` → Shift; already open → `409 TURNO_ABIERTO`. Broadcast `shift`.
  - `POST /api/shift/close` (dueño/admin) → if any account with status `abierta`/`precuenta` exists on a table whose kind ≠ `domicilio_por_pagar`: `409 MESAS_ABIERTAS { tables: string[] }`; else sets `closed_at` and returns `{ shift, summary }` (summary from `shiftSummary` in Task 11; until then return `{ shift }`). Broadcast `shift`.
  - `requireOpenShift` hook: if no open shift → `409 TURNO_CERRADO` (applies to all roles on order/billing endpoints).

- [ ] **Step 1:** Tests: open twice → 409; mesero opening → 403; close with open account on "MESA 5" → 409 with `tables: ['MESA 5']`; close with only a "Domicilio por pagar" open account → 200; a route guarded by `requireOpenShift` returns 409 `TURNO_CERRADO` before opening and 200 after.
- [ ] **Step 2–4:** FAIL → implement → PASS (accounts table rows can be inserted directly in the test).
- [ ] **Step 5:** Commit `feat(server): shift open/close and guard`.

---

### Task 5: Menu — categories, products, modifiers, photos

**Files:**
- Create: `server/src/menu/service.ts`, `server/src/menu/routes.ts`, `server/src/menu/photos.ts`, `server/test/menu.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/menu` (any logged-in) → `{ categories: Category[], products: Product[], modifiers: Modifier[] }` sorted by `sort`; products include `photoUrl` (`/photos/<id>.webp?v=<mtime>` or null) and `effectiveTarget`.
  - Dueño/admin CRUD: `POST/PUT/DELETE /api/categories` `{ name, sort, target }`; `POST/PUT/DELETE /api/products` `{ categoryId, code=null, name, description, price, taxKind='impoconsumo', available=true, favorite=false, targetOverride=null, sort }`; `POST/PUT/DELETE /api/products/:id/modifiers` `{ name, price }`. `price` must be an integer ≥ 0 (`400 PRECIO_INVALIDO`). Deleting a category with products → `409 CATEGORIA_CON_PRODUCTOS`. Duplicate non-null `code` → `409 CODIGO_REPETIDO`. Categories also accept a photo (`POST /api/categories/:id/photo`, same processing, 200×200) and expose `photoUrl`.
  - `POST /api/products/:id/photo` multipart field `photo` → `sharp` resize to fit 600×600, WebP quality 80, saved to `${photosDir}/<id>.webp`; non-image → `400 IMAGEN_INVALIDA`. Static route `/photos/*`.
  - Every change broadcasts `menu`.

- [ ] **Step 1:** Tests: create category `{name:'Bebidas', target:'bar'}` and product with no override → `effectiveTarget:'bar'`; override `'cocina'` → `'cocina'`; price `12.5` → 400; mesero POST → 403; delete non-empty category → 409; upload a 1200×800 PNG fixture → stored file is WebP with width ≤ 600; upload a text file → 400.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): menu management with photos and modifiers`.

---

### Task 6: Tables and floor state

**Files:**
- Create: `server/src/tables/service.ts`, `server/src/tables/routes.ts`, `server/test/tables.test.ts`

**Interfaces:**
- Consumes: `sumTotals` (Task 1).
- Produces:
  - Dueño/admin: `POST/PUT/DELETE /api/tables` `{ name, x, y, multiple=false, kind='normal' }` (x, y are grid cells, integers); `PUT /api/tables/layout` `[{ id, x, y }]` in one transaction. Deleting a table with an open account → `409 MESA_CON_CUENTA` (soft delete via `active=0`).
  - `floorState(db, now: Date): FloorTable[]` where `FloorTable = Table & { state: TableState; total: number; accounts: { id, name, status, total, openedBy }[]; reservation: { name, startsAt } | null }`. State precedence: `precuenta` (any account in precuenta) > `ocupada` (any open account) > `reservada` (Task 10 provides `upcomingReservation(db, tableId, now)`; until then null) > `libre`. `total` = sum of open accounts' `sumTotals(...).total`.
  - `GET /api/floor` (any logged-in) → `FloorTable[]`.
  - Broadcast `tables` on any change.
  - Seed helper used by setup CLI: creates the Loggro-like defaults — MESA 1–20, T 2, and special tables Caja, Domicilio, Domicilio por pagar (`kind:'domicilio_por_pagar'`), Mesa extra (`multiple:true`), Consumo personal (`kind:'consumo_personal'`); Caja, Domicilio and Domicilio por pagar are `multiple:true`.

- [ ] **Step 1:** Tests: new table → state `libre`, total 0; with an open account holding a 45000×2 line → `ocupada`, total 90000; account in precuenta → `precuenta`; layout update moves two tables atomically; delete with open account → 409; seed creates 26 tables and `Mesa extra.multiple === true`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): tables, layout and floor state`.

---

### Task 7: Printing — ESC/POS tickets and resilient print queue

**Files:**
- Create: `server/src/printing/escpos.ts`, `server/src/printing/tickets.ts`, `server/src/printing/queue.ts`, `server/src/printing/tcpDriver.ts`, `server/src/printing/fakeDriver.ts`, `server/src/printing/routes.ts`, `server/test/printing.test.ts`

**Interfaces:**
- Produces:
  - `interface PrinterDriver { send(host: string, port: number, data: Buffer): Promise<void> }`; `TcpDriver` (connect, write, end; reject after 3000 ms); `FakeDriver` (records `{host, port, data}[]`, `failFor(host)` / `recover(host)` to simulate outages).
  - `tickets.ts` (text encoded with `iconv-lite` `cp858`, 42 columns, ends with cut `GS V 66 0`):
    - `renderComanda(c: { kind: 'pedido' | 'anulacion'; table: string; account: string | null; waiter: string; at: Date; items: { qty: number; name: string; note: string; modifiers: string[] }[] }): Buffer` — header `PEDIDO` or `*** ANULACION ***`, `MESA 5`, waiter, `HH:mm`; each item `2 x Churrasco`, modifiers indented `  + queso`, note indented `  >> sin cebolla`; double-height item lines.
    - `renderPrebill(...)`, `renderReceipt(...)` — lines with prices, base, impuesto, propina sugerida/pagada, total, all via `formatCOP`.
    - `renderShiftSummary(summary)` — for Task 11.
  - `enqueuePrint(db, target: PrinterTarget, payload: Buffer): number`.
  - `startPrintWorker(deps, hub, { intervalMs = 2000 }): { stop(), tick(): Promise<void> }` — for each pending job in id order, sends to the printer configured for its target; success → `done`; failure → `attempts+1`, keep pending, mark target offline; jobs for an offline printer keep their order. Exposes `printerStatus(): Record<PrinterTarget, 'ok' | 'sin_conexion' | 'sin_configurar'>`; broadcasts `printers` on status change.
  - Dueño/admin: `GET/PUT /api/printers` `{ target, name, host, port }`; `POST /api/printers/:target/test` prints a test ticket. Any logged-in: `GET /api/printers/status`.

- [ ] **Step 1:** Tests: `renderComanda` output (decoded cp858) contains `MESA 5`, `2 x Churrasco`, `  + queso`, `  >> sin cebolla`, `Ñ` round-trips in "Piña colada"; anulación header present. Queue: driver fails for kitchen host → after `tick()` job is pending with `attempts:1` and status `sin_conexion`; `recover` + `tick()` → printed exactly once and status `ok`; two jobs print in enqueue order; a job for an unconfigured target stays pending with status `sin_configurar`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): ESC/POS tickets and retrying print queue`.

---

### Task 8: Orders — send, comandas by destination, void, move, prebill

**Files:**
- Create: `server/src/orders/service.ts`, `server/src/orders/routes.ts`, `server/test/orders.test.ts`

**Interfaces:**
- Consumes: `currentShift`, `requireOpenShift`, `enqueuePrint`, `renderComanda`, `renderPrebill`, menu tables.
- Produces (all behind `authenticate` + `requireOpenShift`):
  - `POST /api/orders/send` body `{ requestId: string (uuid), tableId: number, accountId?: number, accountName?: string, lines: DraftLine[] }` → `{ accountId, lineIds: number[] }`.
    - Runs in one `db.transaction`. First looks up `sent_requests[requestId]`; if present returns the stored response and does nothing else.
    - Account resolution: if `accountId` given, it must be open on that table (`409 CUENTA_CERRADA`). Else for a non-multiple table: reuse its open/precuenta account or create one (`opened_by` = sender). For a multiple table without `accountId`: create a new account named `accountName` (required: `400 NOMBRE_CUENTA`).
    - Any product with `available=0` → `409 AGOTADO { products: string[] }`, nothing saved.
    - Copies product name, price, tax kind, target and modifier name/price into each line; `added_by` = sender; `sent_at` = now. Sending to a `precuenta` account sets it back to `abierta`.
    - Groups new lines by target and enqueues one comanda per target.
    - Broadcasts `tables`.
  - `GET /api/accounts/:id` → account with lines and `Totals`.
  - `POST /api/lines/:id/void` (dueño/admin) → marks voided, enqueues an `anulacion` comanda to the line's target.
  - `POST /api/accounts/:id/move` `{ toTableId }` → target table must be free or `multiple` (`409 MESA_OCUPADA`); `opened_by` unchanged.
  - `POST /api/accounts/:id/prebill` → status `precuenta`, enqueue `renderPrebill` to `bar`.

- [ ] **Step 1:** Tests:
  - `splits comanda by target`: send Churrasco (cocina) + Limonada (bar) → one job per target; kitchen ticket lacks "Limonada".
  - `send is idempotent`: same `requestId` twice → same response, lines count unchanged, print jobs unchanged.
  - `concurrent first sends share one account`: two different waiters' requests to a free normal table via `Promise.all` → one account, both lines on it, `opened_by` = first committed.
  - `rejects unavailable products`: product set `available=0` → 409 `AGOTADO` with its name; no lines, no jobs.
  - `sent lines keep price after product edit`: send at 45000, change product price to 50000 → account total still 90000 for qty 2.
  - `multiple table needs account name`: Domicilio without `accountName` → 400; two sends with names → two accounts.
  - Mesero voiding → 403; admin voiding → line excluded from totals, anulación job queued.
  - Move to occupied normal table → 409; to Mesa extra → OK.
  - Prebill → floor state `precuenta`; another send → back to `ocupada`.
  - With shift closed → 409 `TURNO_CERRADO`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): order sending, comandas, voids, moves, prebill`.

---

### Task 9: Billing — split accounts and charging at caja

**Files:**
- Create: `server/src/billing/service.ts`, `server/src/billing/routes.ts`, `server/test/billing.test.ts`

**Interfaces:**
- Consumes: Task 8 accounts/lines, `sumTotals`, `suggestedTip`, `renderReceipt`.
- Produces (behind `requireOpenShift`):
  - `POST /api/accounts/:id/split` (any logged-in) `{ moves: { lineId: number; qty: number }[], name?: string }` → `{ newAccountId }`. Creates a sibling account on the same table (`parent_account_id` = source, `opened_by` = source's, name default `"<source name or table> (2)"`). A move with `qty` < line qty splits the line into two rows (same sent_at/price); `qty` > line qty → `400 CANTIDAD_INVALIDA`; moving everything → `400 CUENTA_VACIA`. Voided lines cannot move.
  - `POST /api/accounts/:id/charge` (dueño/admin) `{ payments: { method, amount }[], tip: number }` → `{ receiptJobId }`. Requires `sum(amounts) === total + tip` (`400 PAGO_NO_CUADRA { expected }`). Inserts payment rows (tip stored on the first row) with the current shift id; status `pagada`; enqueues receipt to `bar`; broadcasts `tables`.
  - Account on a `consumo_personal` table: `charge` with `payments: []` and `tip: 0` sets status `cortesia` (no payment rows).
  - `GET /api/accounts/:id/bill` → `{ lines, totals, suggestedTip }`.
  - `POST /api/accounts/:id/receipt/reprint` (dueño/admin) → re-enqueues the receipt of a `pagada` account to `bar` with header `COPIA`; account not paid → `409 CUENTA_NO_PAGADA`.

- [ ] **Step 1:** Tests: 3 cervezas (qty 3) move qty 1 → original line qty 2, new account line qty 1, totals sum to original; move qty 4 → 400; move all → 400; charge 90000 + tip 8333 with `[{efectivo:50000},{tarjeta:48333}]` → 200, table `libre`; mismatched sum → 400 with `expected: 98333`; mesero charge → 403; reprint of a paid account enqueues a ticket containing `COPIA`, reprint of an unpaid one → 409; consumo personal → status `cortesia`; charging one of two split accounts leaves table `ocupada`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): split bills and charging`.

---

### Task 10: Reservations

**Files:**
- Create: `server/src/reservations/service.ts`, `server/src/reservations/routes.ts`, `server/test/reservations.test.ts`
- Modify: `server/src/tables/service.ts` (use `upcomingReservation`)

**Interfaces:**
- Produces (any logged-in role; no shift required):
  - `GET /api/reservations?from=YYYY-MM-DD&to=YYYY-MM-DD` → active + arrived reservations in range, ordered by `startsAt`, with `createdByName`, `tableName`.
  - `POST /api/reservations` `{ name, phone, people, tableId, startsAt (ISO local), note? , force?: boolean }`; validation: name non-empty, people ≥ 1, phone digits/spaces/+ only (`400 DATOS_INVALIDOS { fields }`). Conflict = another `activa` reservation on the same table with `|Δstart| < 2h` → `409 CHOQUE { conflicts: Reservation[] }` unless `force`.
  - `PUT /api/reservations/:id` (same conflict rule, excludes itself), `POST /api/reservations/:id/cancel`, `POST /api/reservations/:id/arrived` (requires open shift; status `llego`; creates an empty open account on the table opened by the caller if none exists).
  - `upcomingReservation(db, tableId, now): { name, startsAt } | null` — `activa` with `startsAt - 60min ≤ now < startsAt + 30min`.
  - Track `created_by`/`updated_by`; broadcast `reservations` and `tables`.

- [ ] **Step 1:** Tests: create 19:00 Mesa 5; another at 20:30 same table → 409 `CHOQUE`; at 21:00 → 201; at 20:30 with `force` → 201; floor at 18:05 shows Mesa 5 `reservada` with name, at 17:55 `libre`, at 19:31 `libre`; mesero can create (201); cancel removes from conflict checks; arrived → table `ocupada`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): reservations with conflicts and floor integration`.

---

### Task 11: Reports, dashboard and shift summary

**Files:**
- Create: `server/src/reports/service.ts`, `server/src/reports/routes.ts`, `server/test/reports.test.ts`
- Modify: `server/src/shift/routes.ts` (close returns summary and prints it to `bar`)

**Interfaces:**
- Produces:
  - `salesReport(db, filter: { shiftId?: number; from?: string; to?: string; waiterId?: number }): SalesReport` where `SalesReport = { total, base, tax, tips, accounts, avgTicket, byWaiter: { waiterId, name, total, tips, accounts }[], byProduct: { name, qty, total }[] (top 20 by total), byCategory: { name, total }[], byMethod: Record<PaymentMethod, number>, courtesy: { accounts, total } }`. Sales = accounts with status `pagada`, attributed to the shift/date of their payment and to `opened_by`. Cortesía is excluded from all sales numbers and reported only in `courtesy`.
  - `GET /api/reports/sales?shift=current|<id>&from&to` — dueño/admin see all; mesero always gets `waiterId = self` (any `waiterId` param ignored).
  - `shiftSummary(db, shiftId) = salesReport(...) & { cashBase, expectedCash: cashBase + byMethod.efectivo + cash tips, pendingDomicilios: { name, total }[] }`.

- [ ] **Step 1:** Tests: two waiters with paid accounts 98333 (incl. tip 8333) and 50000 → `byWaiter` totals 90000 and 50000 (tip separate), `tips` 8333; mesero request returns only own row; cortesía 20000 → not in total, in `courtesy`; `expectedCash` with cashBase 200000 and 50000 cash → 250000 (+ tip if paid in cash); close shift response includes summary and enqueues a ticket.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): sales reports and shift summary`.

---

### Task 12: Production entry, backups, server info, install

**Files:**
- Create: `server/src/main.ts`, `server/src/system/backup.ts`, `server/src/system/routes.ts`, `server/test/system.test.ts`, `scripts/install-windows.ps1`, `README.md` (replace)

**Interfaces:**
- Produces:
  - `main.ts`: env `PORT=80` (fallback 8080), `DATA_DIR=./data`; serves `client/dist` with SPA fallback; starts print worker and daily backup.
  - `backupNow(db, dir, now): string` — `db.backup()` to `${dir}/backup-YYYY-MM-DD.sqlite`, keeps newest 30. Scheduled at start and every 24 h.
  - `GET /api/server-info` (dueño/admin) → `{ urls: string[] }` from non-internal IPv4 interfaces (`http://<ip>:<port>`), used for the QR.
  - `scripts/install-windows.ps1`: registers a Scheduled Task "Restaurante" running `npm start` at system startup with restart on failure.
  - README (Spanish): install Node, `npm ci`, `npm run build`, `npm run setup -w server -- ...`, set a fixed IP on the router, configure printers, open the QR on phones.

- [ ] **Step 1:** Tests: `backupNow` creates a readable file; with 31 existing backups the oldest is deleted; `server-info` returns at least one `http://` URL (mock `os.networkInterfaces`).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): production entry, backups, install script`.

---

### Task 13: Client foundation — API, realtime, outbox, login, waiting screen

**Files:**
- Create: `client/package.json`, `client/vite.config.ts` (dev proxy `/api`, `/ws`, `/photos` → `localhost:8080`), `client/index.html`, `client/src/main.tsx`, `client/src/api.ts`, `client/src/realtime.ts`, `client/src/outbox.ts`, `client/src/state/session.ts`, `client/src/screens/Login.tsx`, `client/src/screens/WaitingShift.tsx`, `client/src/App.tsx`, `client/src/theme.css`, `client/test/outbox.test.ts`, `client/test/login.test.tsx`

**Interfaces:**
- Produces:
  - `api<T>(method, path, body?): Promise<T>`; throws `ApiError { status, code, details }`; network failure throws `NetworkError`. Token in `localStorage['token']`; 401 clears it and routes to login.
  - `useRealtime(types: RealtimeEvent[], onEvent: () => void)` — reconnects with backoff (1 s → max 5 s) forever; on reconnect fires `onEvent` (to refetch). `useConnection(): 'online' | 'offline'`.
  - `outbox`: `enqueue(req: SendRequest): void`, `pending(): SendRequest[]`, `flush(): Promise<void>` (FIFO; on `NetworkError` stop and retry later; on `ApiError` remove the item and report it via `onRejected(req, err)`), auto-flush every 3 s and on reconnect. `SendRequest` = Task 8 body plus `tableName`.
  - `useSession()` → `{ user, shift, login, logout }`; shift refetched on `shift` event.
  - Routing: no token → Login; mesero with no open shift → WaitingShift ("Esperando apertura del turno"); otherwise `/mesas`. Dueño/admin always enter (they open the shift).
  - Login screen: grid of waiter name buttons → 4-digit keypad (auto-submit on 4th digit); link "Administrador" → username/password form.
  - `theme.css`: CSS variables for the four table colors; large touch targets (min 48 px).

- [ ] **Step 1:** Tests: outbox keeps item and same `requestId` after `NetworkError`, sends it on next flush; `ApiError` removes it and calls `onRejected`; items survive a reload (re-import module with same localStorage). Login: tapping a waiter then 4 digits calls `POST /api/login` with `{userId, pin}`; wrong PIN shows "PIN incorrecto" and clears keypad.
- [ ] **Step 2–4:** FAIL → implement → PASS (`npm test -w client`).
- [ ] **Step 5:** Commit `feat(client): api, realtime, outbox, login and waiting screen`.

---

### Task 14: Floor plan screen

**Files:**
- Create: `client/src/screens/FloorPlan.tsx`, `client/src/components/TableTile.tsx`, `client/src/components/Header.tsx`, `client/test/floorplan.test.tsx`

**Interfaces:**
- Consumes: `GET /api/floor`, `GET /api/printers/status`, `useRealtime(['tables','printers','reservations'])`, `outbox.pending()`.
- Produces: route `/mesas`. Tables placed on a CSS grid by `x`,`y`; tile shows name, color by state, `formatCOP(total)` when > 0, reservation `name · HH:mm` when reservada. Tap → `/mesas/:id` (multiple tables first show an account picker: existing accounts + "Nueva cuenta" asking for a name). Header: menu (Mesas, Reservas, Mis ventas / Dashboard, Caja and Administración for dueño/admin), red banner "Impresora de cocina sin conexión" when status is `sin_conexion`, offline badge "Sin conexión con el servidor", and "N pedidos pendientes de envío" when outbox non-empty.

- [ ] **Step 1:** Tests (mock api): ocupada tile has class `estado-ocupada` and shows `$ 202.000`; reservada tile shows `Laura · 19:00`; printer `sin_conexion` shows banner text; a `tables` realtime event triggers refetch.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(client): live floor plan`.

---

### Task 15: Order screen (the 3-tap flow)

**Files:**
- Create: `client/src/screens/OrderScreen.tsx`, `client/src/components/ProductGrid.tsx`, `client/src/components/LineEditor.tsx`, `client/src/state/draft.ts`, `client/test/order.test.tsx`

**Interfaces:**
- Consumes: `GET /api/menu`, `GET /api/accounts/:id`, `outbox`.
- Produces: route `/mesas/:tableId` (`?cuenta=<id>` or `?nueva=<name>`).
  - Layout top→bottom: sticky header (table name, account total, **Enviar (n)** button); sticky search bar placeholder "Buscar producto (nombre, categoría, código)"; "★ Favoritos" row (products with `favorite`); horizontally scrollable category tabs with category photo; product grid (photo thumbnail, name, price). No accordion / full-menu scroll: one category visible at a time.
  - Search: `searchProducts(menu, query): Product[]` in `client/src/state/search.ts` — normalize both sides (lowercase, strip accents with `normalize('NFD')`), split query into words, a product matches when **every** word is a substring of `code + ' ' + name + ' ' + categoryName`; exact code match ranks first, then name-starts-with, then the rest alphabetically. While the query is non-empty the grid shows results from all categories; tapping a result adds +1 and keeps the query; ✕ clears it.
  - Tap product → +1 in draft (badge shows qty). Long-press (500 ms) or tapping the draft line → `LineEditor` (qty −/+, note, modifiers checklist with prices). Unavailable products greyed and not tappable.
  - Draft per table persisted in `localStorage['draft:<tableId>:<accountKey>']` (`useDraft`).
  - Enviar → builds `SendRequest` with a new `crypto.randomUUID()`, `outbox.enqueue`, clears draft, navigates back to `/mesas`. If later rejected with `AGOTADO`, restores the draft lines to that table and shows "Agotado: <names>"; `TURNO_CERRADO` → restores draft and shows the waiting screen.
  - Below the grid: already-sent lines (read-only) with total; buttons **Precuenta**, **Dividir cuenta**, **Mover**.

- [ ] **Step 1:** Tests: tapping "Churrasco" twice → button reads `Enviar (2)`; search "pina" finds "Piña colada"; search "asados" lists the products of category "Asados al carbón"; search "205" puts the product with code `205` first; search "chur term" matches "Churrasco término medio" (multi-word); tapping a search result twice → `Enviar (2)` and the query stays; tapping Enviar enqueues one request with `lines: [{productId, qty: 2, note:'', modifierIds: []}]` and navigates to `/mesas`; adding modifier "queso" in LineEditor sends its id; `keeps draft on AGOTADO`: simulated rejection restores the draft and shows "Agotado: Churrasco".
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(client): fast order screen with drafts and modifiers`.

---

### Task 16: Split, move, prebill and caja screens

**Files:**
- Create: `client/src/screens/SplitBill.tsx`, `client/src/screens/Caja.tsx`, `client/src/screens/ChargeAccount.tsx`, `client/test/billing.test.tsx`

**Interfaces:**
- Consumes: Task 8 and 9 endpoints.
- Produces:
  - `/mesas/:tableId/dividir`: two columns (cuenta original / cuenta nueva); tap a line moves 1 unit; "Mover todo" per line; confirm calls `split`.
  - Move dialog: list of free or multiple tables → `move`.
  - `/caja` (dueño/admin): list of open and precuenta accounts (precuenta first); tap → `/caja/:accountId`: lines, base, impuesto, total, tip field prefilled with `suggestedTip` (buttons 10 %, 0 %, edit), payment rows (method + amount; "Resto" fills the remainder), **Cobrar** enabled only when payments equal total + tip; consumo personal shows **Registrar cortesía**. Button **Imprimir cuenta** (calls `prebill`, so the customer can review the bill before paying). After charging, a confirmation with **Reimprimir recibo** (calls `receipt/reprint`); `/caja` also lists today's paid accounts with the same reprint button. Void button per line (dueño/admin) with confirm.
- [ ] **Step 1:** Tests: split moving 1 of 3 cervezas calls `split` with `{moves:[{lineId, qty:1}]}`; charge screen for total 90000 shows tip 8333 and enables Cobrar only after payments sum 98333; consumo personal shows "Registrar cortesía"; "Imprimir cuenta" calls `prebill`; "Reimprimir recibo" on a paid account calls `receipt/reprint`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(client): split, move and caja screens`.

---

### Task 17: Reservations calendar

**Files:**
- Create: `client/src/screens/Reservations.tsx`, `client/src/components/ReservationForm.tsx`, `client/test/reservations.test.tsx`

**Interfaces:**
- Consumes: Task 10 endpoints, `useRealtime(['reservations'])`.
- Produces: route `/reservas`. Month view (grid with count per day; days with reservations highlighted) and day view (list by hour: `19:00  Mesa 5  Laura · 4p` with tap-to-call `tel:` link). "+ Nueva reserva" form: nombre, teléfono, personas, mesa (select), fecha, hora, nota. On `CHOQUE` show "La Mesa 5 ya tiene reserva a las 19:00 (Laura)" with **Reservar igual** (resend with `force`) and **Cambiar mesa**. Edit, cancel (confirm), "Llegó".
- [ ] **Step 1:** Tests: month view shows `2` on a day with two reservations; submitting the form posts the fields with `startsAt` `2026-11-20T19:00`; on 409 `CHOQUE` the warning text appears and "Reservar igual" resends with `force: true`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(client): reservations calendar`.

---

### Task 18: Administration screens

**Files:**
- Create: `client/src/screens/admin/MenuAdmin.tsx`, `client/src/screens/admin/TablesAdmin.tsx`, `client/src/screens/admin/PrintersAdmin.tsx`, `client/src/screens/admin/UsersAdmin.tsx`, `client/src/screens/admin/ShiftAdmin.tsx`, `client/test/admin.test.tsx`

**Interfaces:**
- Consumes: Tasks 3, 4, 5, 6, 7, 11, 12 endpoints; `qrcode` to draw `server-info` URL.
- Produces (dueño/admin only, under `/admin`):
  - Menú: categories (name, order, destino Cocina/Bar) and products (name, description, price, tax select, category, available toggle, favorite toggle, destino override, photo upload from camera/gallery via `<input type="file" accept="image/*" capture>`), modifiers per product.
  - Mesas: edit mode with drag-and-drop on the grid → `PUT /api/tables/layout`; add/rename/delete; flags múltiple and tipo.
  - Impresoras: Cocina and Bar/Caja host+port, "Imprimir prueba", live status.
  - Usuarios: list; **Registrar mesero** asks only the name, then shows the assigned PIN in large digits once ("Entrégale este PIN a Santiago: 4821") with **Imprimir** (calls `print-pin`); **Nuevo PIN** per waiter (confirm, then same display); create admin (dueño only); deactivate.
  - Datos del restaurante (Task 21 endpoints): nombre, NIT, dirección, teléfono, pie de recibo, logo upload with preview of how the ticket header will look.
  - Turno: **Abrir turno** with base de caja; **Cerrar turno** shows `MESAS_ABIERTAS` list if rejected, otherwise the summary; QR code with the server URL for waiters' phones.
- [ ] **Step 1:** Tests: creating a product posts `price` as integer from input "45.000"; registering waiter "Santiago" posts `{name:'Santiago', role:'mesero'}` and displays the returned PIN `4821`; close shift 409 lists "MESA 5"; mesero navigating to `/admin` is redirected to `/mesas`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(client): administration screens`.

---

### Task 19: Dashboard

**Files:**
- Create: `client/src/screens/Dashboard.tsx`, `client/test/dashboard.test.tsx`

**Interfaces:**
- Consumes: `GET /api/reports/sales`.
- Produces: route `/ventas`. Filter chips: Turno actual, Hoy, Rango. Stat tiles: Ventas, Cuentas, Ticket promedio, Propinas. Tables/bars (plain CSS bars, no chart library): por mesero, top productos, por categoría, por medio de pago; cortesías aparte. Mesero sees the same screen titled "Mis ventas" (server already filters).
- [ ] **Step 1:** Tests: renders `$ 140.000` total and two waiter rows from a mocked report; mesero title is "Mis ventas".
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(client): sales dashboard`.

---

### Task 20: End-to-end service test

**Files:**
- Create: `e2e/playwright.config.ts`, `e2e/service.spec.ts`, `e2e/start-test-server.ts` (temp `DATA_DIR`, `FakeDriver` exposed at `GET /__test/printed`, seeded menu: Churrasco cocina 45000, Limonada bar 8000, Piña colada bar 18000)

**Interfaces:**
- Consumes: everything. Run with `npm run e2e -- --trace off`.

- [ ] **Step 1:** Write `service.spec.ts` on an iPhone 13 device profile:
  1. Mesero login before shift → sees "Esperando apertura del turno".
  2. Admin (second browser context) opens shift → mesero screen switches to the floor plan without reload.
  3. Mesero: tap MESA 5 → tap Churrasco ×2 → tap Limonada → Enviar; assert **3 taps after opening the table** reached Enviar.
  4. `/__test/printed` has one cocina ticket containing `2 x Churrasco` and one bar ticket with `1 x Limonada`.
  5. Admin floor shows MESA 5 green with `$ 98.000`.
  6. Set the page offline (`context.setOffline(true)` after load), add Piña colada, Enviar → "1 pedidos pendientes de envío"; go online → banner disappears and exactly one new bar ticket printed.
  7. Mesero creates reservation for MESA 12 at now+30 min → floor shows MESA 12 yellow.
  8. Admin charges MESA 5 with suggested tip, efectivo → MESA 5 gris; closes shift → summary shows the waiter's sales.
- [ ] **Step 2:** Run → FAIL until wiring issues are fixed; fix them in the owning task's files.
- [ ] **Step 3:** Run → PASS.
- [ ] **Step 4:** Commit `test: end-to-end service flow`.

---

### Task 21: Restaurant data (name, NIT, logo) on tickets — execute right after Task 12

**Files:**
- Create: `server/src/settings/service.ts`, `server/src/settings/routes.ts`, `server/test/settings.test.ts`
- Modify: `server/src/db/schema.sql` (add `settings(key PK, value)`), `server/src/printing/tickets.ts` (header), callers of `renderPrebill` / `renderReceipt` / `renderShiftSummary`

**Interfaces:**
- Produces:
  - `getRestaurantInfo(db): RestaurantInfo` with `RestaurantInfo = { name: string; nit: string; address: string; phone: string; footer: string; logoUrl: string | null }` (defaults: name `"Mi Restaurante"`, others `""`, footer `"¡Gracias por su visita!"`).
  - `GET /api/restaurant` (no auth — the login screen shows name and logo) → `RestaurantInfo`.
  - `PUT /api/restaurant` (dueño/admin) partial update; name non-empty and ≤ 60 chars, other fields ≤ 120 chars (`400 DATOS_INVALIDOS`). Broadcast `menu`.
  - `POST /api/restaurant/logo` multipart `logo` → stored as `${photosDir}/logo.png` (fit 512×512) and a print version `logo-print.bin`: `sharp` resize to width ≤ 384 px, grayscale, threshold 128, packed into ESC/POS raster `GS v 0` bytes. `400 IMAGEN_INVALIDA` on non-image.
  - `ticketHeader(db): Buffer` — logo raster (if any), then centered bold name, `NIT <nit>` (if set), address, phone. Prebill, receipt and shift summary tickets start with it; receipt and prebill end with `footer`. Comandas do **not** include it (kitchen doesn't need it).
- [ ] **Step 1:** Tests: defaults returned before any update; mesero PUT → 403; admin PUT `{name:'La Brasa', nit:'900.123.456-7'}` then a prebill ticket (decoded cp858) contains `La Brasa` and `NIT 900.123.456-7` and the footer; a comanda does not contain `La Brasa`; uploading a 600×300 PNG produces a raster whose header bytes are `1D 76 30 00` and width bytes encode 48 (384/8); name of 61 chars → 400.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(server): restaurant data and ticket header`.
