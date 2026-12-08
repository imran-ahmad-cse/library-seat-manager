# Smart Library Management Platform

One platform for a self-study library: **seat booking, attendance, fees with discounts, complaints, notices and holidays, doubt forum and live chat**, with an admin/staff back office.
Stack: Node.js 18+, Express, **MySQL**, EJS, Bootstrap 5.3 (CDN), Bootstrap Icons, Chart.js, Socket.IO, vanilla JS.
Mobile-first: on phones the feature buttons move from the top bar to a **scrollable bottom bar** with a **More** sheet; on desktop there is a collapsible left sidebar.

## Quick start
1. Install **Node.js 18+** and **MySQL 5.7+/8** (or MariaDB 10.5+), start MySQL.
2. In this folder:
   ```bash
   npm install
   cp .env.example .env     # then edit DB_USER, DB_PASSWORD, SESSION_SECRET
   npm run seed             # creates the database, tables and demo data
   npm start                # http://localhost:3000
   ```
   `npm start` also creates the database/tables if missing. `npm run reset` drops every table and re-seeds (deletes all data).
   **Upgrading from the seat-only version?** Run `npm install` and `npm start`: new tables and columns are added automatically and your data is kept (demo data for the new modules is only added to an empty database; use `npm run reset` if you want it).
   MySQL 8 login (caching_sha2_password) works automatically for `localhost`; for a remote DB set `DB_SSL=true`.

## Demo logins (every seeded account must change its password at first login)
| Role | Email | Password |
|---|---|---|
| Admin | admin@library.com | Admin@123 |
| Staff | staff@library.com | Staff@123 |
| Mentor | mentor@library.com | Mentor@123 |
| Students | aarav@student.com, diya@student.com, kabir@student.com | Student@123 |

## Modules
- **Seat booking:** zones, live seat map (10 s refresh), slots or custom hours, filters, waitlist, extend/cancel, layout manager, no double booking (row locks + unique index), auto-release, strikes then temporary ban, overstay alert, reminders.
- **Optional QR check-in** (Settings -> *QR check-in mode*): `off` = the "I'm here" button and staff only; `optional` (default) = QR, typed code, button or staff; `required` = students must scan/type the code.
- **Attendance:** automatic from check-in/out (present, late, absent via nightly close-out, leave), staff bulk marking with mandatory reason, leave requests with approval, student calendar + percentage + streak + low-attendance alert, monthly report, opt-in leaderboard, CSV export.
- **Fees:** plans (monthly to yearly, one-time), invoices generated automatically before the due date, late fees, partial payments, cash/UPI/bank/cheque recorded by staff, student **UPI QR + UTR + screenshot** (always verified by a person, never auto-approved), numbered PDF receipts, reminders, dues list, ledger, waivers/refunds with reason, reports.
- **Discounts:** plan, student (scholarship/merit/referral), advance (pay N cycles), early-payment, coupon codes, seasonal. Calculated only on the server in integer paise. Stacking OFF by default (best single discount wins); when ON the total is capped at *max total discount %*. Never below zero. Staff limit with admin approval above it, reason always required, every line stored on the invoice, receipts show the savings.
- **Complaints:** categories, priority, photo, anonymous-to-students, workflow open -> assigned -> in progress -> resolved -> closed (+ reopened within 7 days), public replies and internal notes, SLA targets with escalation, rating (1-2 stars reopens), duplicate hint with "me too".
- **Notices:** pinned, scheduled, expiring, audience targeting (everyone, role, zone, overdue fees, selected students), attachments, read/acknowledge tracking with reminders, urgent red banner. **Holiday calendar** blocks bookings and auto-cancels existing ones.
- **Doubts and chat:** doubt forum (answers, upvotes, accepted, mentor-verified, hide), subject rooms and direct messages (Socket.IO with typing, online count, replies, pictures, unread counters, polling fallback), rate limit, blocked words, report, mute/ban, moderation queue, chat rules to accept, user blocking.
- **Extras:** feedback box, editable Rules & FAQ, ID card PDF, visitor log, lost & found, seat-change requests, daily staff digest, CSV exports, audit log.

## Colours
success = available/paid/present/resolved, danger = booked/overdue/absent/urgent/errors, warning = reserved/late/pending, primary = selected/actions, secondary = blocked/closed, info = tips/waitlist/chat. Icons accompany every status. Change the palette by overriding Bootstrap variables at the top of `public/css/custom.css` (for example `--bs-primary`). Dark mode toggle in the top bar.

## Folder structure
```
server.js           app, security, sessions, Socket.IO, route mounting
config/             db.js, schema.sql, schema_modules.sql, seed.js (also migrates old databases)
middleware/         auth, roles, csrf, upload (magic-byte checks), errorHandler
routes/             auth, student, admin, api, files and one file per module
services/           business rules (booking, attendance, fees, discounts, complaints, notices, doubts, chat ...)
sockets/chat.js     real-time chat events
jobs/scheduler.js   every minute: auto-release, reminders, scheduled notices; daily: invoices, overdue, reminders, attendance close-out, escalation, chat purge
utils/menu.js       ONE menu definition for sidebar, bottom bar and More sheet
views/ public/      EJS pages and static JS/CSS     uploads/  private files (not public)
```

## How the important rules work
- **Slots in progress:** booking a slot that already started begins "now".
- **Grace period:** not checked in within *grace minutes* -> `no_show`, seat released, strike; after N strikes a temporary ban.
- **Late** in attendance = checked in more than *late minutes* after the start.
- **Invoices:** created *invoice lead days* before the due date. Early-payment and coupon discounts are applied when a payment is approved, using the date the student paid.
- **Payment review:** the reviewer sees what the student claims, what the system expects, discounts, UTR duplicates and the screenshot. Accepted money is capped at the amount due.
- **Uploads:** JPG/PNG/WebP (+PDF where allowed), 2 MB, real type checked, random names, stored outside `public`, served only to the owner or staff.
- **Forms with files** send the CSRF token in the URL (`?_csrf=`) because the body is not parsed yet; other forms use a hidden field and `fetch` uses the `X-CSRF-Token` header.

## Deployment
**VPS:** Node 18+, MySQL, `npm ci --omit=dev`, `.env` with `NODE_ENV=production`, strong `SESSION_SECRET`, `BASE_URL=https://your-domain`, `COOKIE_SECURE=true`, `TZ`; run with `pm2 start server.js`; put Nginx + HTTPS in front and **enable WebSocket upgrade** (`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`). HTTPS is also needed for camera QR scanning.
**Free hosting (Render + TiDB Cloud):** create a TiDB Starter database (host, port 4000, user with prefix, `DB_SSL=true`), a Render Web Service (`npm install` / `npm start`) with the same variables. Free servers sleep after ~15 minutes idle, so the auto-release and reminders pause; ping `/login` every 10 minutes (cron-job.org) and run only one instance. Chat falls back to polling if WebSockets are unavailable.
Security checklist: change all demo passwords, set the real **UPI ID** in Settings (demo is `demo@upi`), `COOKIE_SECURE=true` on HTTPS, set `TZ`, back up the database, restrict who gets the admin role.

## How to test
1. **Seat:** log in as Aarav, book a seat, see QR. Open a second browser as Diya and try the same seat: red / "just booked".
2. **QR modes:** Settings -> QR check-in mode: try `off` (no QR/scanner), `optional`, `required` (button hidden).
3. **Attendance:** check in, check out; Staff -> Attendance -> mark all present with a reason; Student -> Ask for leave; staff approves.
4. **Invoices:** Staff -> Fees -> Plans & assign; check the first invoice and the discount lines. Aarav has an overdue invoice with a late fee.
5. **UPI payment:** as Diya open Fees -> Pay now, scan/copy the UPI ID, enter a 12+ character UTR and a screenshot; as staff open Fees, approve (receipt PDF) or reject with a reason; try the same UTR twice.
6. **Discounts:** coupon `FESTIVE10` (valid, then used twice, wrong plan), early payment before and after the deadline, stacking off vs on (Settings), staff discount above the limit needs admin approval (Discounts page), invoice never negative, QR amount follows the discounted total, Reports -> Fees.
7. **Complaints:** raise as Aarav (same category/seat triggers "similar complaint"), assign and reply as staff (add an internal note), resolve, rate 1 star (reopens), set grace/SLA to a tiny value to see escalation.
8. **Notices:** publish a scheduled and an urgent notice, an important one with acknowledgement; check read counts and "remind". Add a holiday on a day with a booking: it is cancelled and the seat map shows the banner.
9. **Doubts:** post, answer, upvote, accept, mentor verify. **Chat:** two browsers (two students), type, reply, picture, report, then mentor -> Moderation -> delete and mute; block the websocket (DevTools offline) to see polling mode.
10. **Mobile (360 px):** bottom bar scrolls sideways, active item stays in view, More opens the sheet, seat panel is a bottom sheet.

## Future upgrades
Payment gateway with automatic confirmation, SMS/WhatsApp/email, PWA push, parent portal, AI doubt assistant, biometric/RFID attendance, multi-branch, per-seat QR codes, entrance display.

## Troubleshooting
`ER_ACCESS_DENIED_ERROR`: wrong DB user/password. `ECONNREFUSED`: MySQL not running. Chat shows "Offline mode": WebSockets blocked, polling still works. The UI loads Bootstrap, icons, Chart.js and the QR scanner from the jsDelivr CDN, so it needs internet unless you vendor them into `public/`.
