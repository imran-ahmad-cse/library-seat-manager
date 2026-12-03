# Library Seat Management System

Web app where students book library seats by date and time slot, check in with a QR code, and admins/staff manage the layout, bookings, users and reports.
**Stack:** Node.js 18+, Express, **MySQL**, EJS, Bootstrap 5.3 (CDN), Bootstrap Icons, Chart.js, vanilla JS. Mobile-first and fully responsive (phone bottom-nav, bottom-sheet seat panel, scrollable zone tabs, responsive tables).

## Quick start
1. Install **Node.js 18+** and **MySQL 5.7+ / 8.x** (or MariaDB 10.5+) and make sure MySQL is running.
2. In this folder:
   ```bash
   npm install
   cp .env.example .env      # Windows: copy .env.example .env
   # edit .env -> DB_USER, DB_PASSWORD, SESSION_SECRET
   npm run seed              # creates the database, tables and demo data
   npm start                 # http://localhost:3000
   ```
   `npm start` also creates the database/tables automatically if they are missing, so `npm run seed` is optional.
   `npm run reset` drops all tables and re-seeds (**deletes everything**).
   The MySQL user needs CREATE rights the first time; if you pre-create an empty database yourself, grant the user full rights on it.

## Default logins (change them after first login)
| Role | Email | Password |
|---|---|---|
| Admin | admin@library.com | Admin@123 |
| Staff | staff@library.com | Staff@123 |
| Students | aarav@student.com, diya@student.com, kabir@student.com | Student@123 |

## Features
**Students:** register/login, profile + password change, dashboard (current/next booking, library occupancy bar: green, red above 90%), seat map (date, slot or custom hours, zone tabs, socket/window/quiet filters, live refresh every 10 s, colour legend), booking confirmation with QR code, My bookings (active/upcoming/past, cancel, extend, check in/out), waitlist with in-app notification, notifications bell, QR/code check-in (10 min before start until 15 min after).
**Staff:** dashboard, bookings manager (search, filter, pagination, manual booking, cancel, check in/out), live occupancy.
**Admin:** everything above plus layout manager (zones, bulk seat creation, block/reserve seats), users (approve, suspend, role, reset penalties), penalties, reports (peak hours, no-show rate per student, zone usage, date range, CSV export), settings.

## Colour system (Bootstrap contextual colours)
Success/green = available, checked-in, confirmations · Danger/red = booked, cancel, no-show, errors · Warning/yellow = reserved, pending, reminders · Primary/blue = selected seat, navbar, actions · Secondary/grey = blocked, completed · Info/light blue = waitlist, tips.
Icons accompany every status so meaning never depends on colour alone. Dark mode toggle is in the navbar (`data-bs-theme`, saved in localStorage).
**Change colours:** override Bootstrap variables at the top of `public/css/custom.css`, e.g. `:root { --bs-primary: #6610f2; --bs-primary-rgb: 102,16,242; }`, or swap the Bootstrap CDN link for a Bootswatch theme in `views/partials/header.ejs`.

## Business rules (all in `services/`)
- **No double booking:** the booking runs in a transaction that locks the user and seat rows, checks overlaps, and a unique index on `(seat_id, start_time, active_key)` is a second safety net.
- A user cannot overlap their own bookings, exceed max hours/day, book in the past (a slot in progress starts "now") or beyond max advance days, or book outside opening hours.
- **Auto-release (cron, every minute):** not checked in within the grace period -> `no_show`, seat freed, strike added, next waitlisted student notified.
- **Strikes:** after N strikes (default 3) the student is banned for D days (default 3); the dashboard and seat map show a red alert with the expiry.
- **Overstay:** booking ended without check-out -> auto-completed and all admins/staff get an alert.
- **Reminders:** 15 minutes before start, and a "check in now" warning ~5 minutes before release.
- **Audit log:** logins, bookings, cancellations, check-ins, penalties, layout, user and settings changes are written to `audit_logs`.
- **Extend** adds `extend_minutes` (default 60) only if the seat's next slot is free and limits allow it.

## Settings (Admin -> Settings)
Opening hours, time slots (add/rename/remove), custom hourly ranges on/off, sign-up approval, max hours per day, max advance days, grace period (15), early check-in (10), strikes before ban (3), ban length (3 days), extension length (60). Stored in the `settings` table; changes apply immediately.

## Folder structure
```
server.js              app entry (session, security, routes, scheduler)
config/                db.js (MySQL pool), schema.sql, seed.js
middleware/            auth.js, roles.js, csrf.js, errorHandler.js
routes/                auth, student, admin, api (+ seats.js, bookings.js)
services/              bookingService, seatService, penaltyService, notificationService,
                       settingsService, reportService, auditService
jobs/scheduler.js      node-cron: auto-release, overstay, reminders
views/                 EJS pages, views/admin/*, views/partials/*
public/                css/custom.css, js/{app,seatmap,admin,checkin,theme}.js, img/
utils/                 dateHelpers, validators, qr, respond, viewHelpers
```

## REST API (JSON `{ success, message, data }`, CSRF header `X-CSRF-Token`)
`GET /api/seats?date=&slot=&zone=` · `POST /api/bookings` · `POST /api/bookings/:id/{cancel|extend|checkin|checkout}` · `POST /api/bookings/checkin-code` · `POST /api/waitlist` · `GET /api/notifications` · `POST /api/notifications/read` · `GET /api/admin/stats` · `GET /api/admin/reports?from=&to=`

## Security
helmet + CSP, bcrypt-hashed passwords (`bcryptjs`), sessions stored in MySQL, CSRF token on every POST, login rate limit (10 / 15 min), parameterised SQL only, express-validator on forms, output escaped by EJS, CSV formula-injection guard. Set `COOKIE_SECURE=true` behind HTTPS. Never run production with the demo passwords.

## Deploy
**VPS (Ubuntu):** install Node 18+, MySQL; create a DB user (`CREATE USER 'lib'@'localhost' IDENTIFIED BY '...'; GRANT ALL ON library_seats.* TO 'lib'@'localhost';` plus `GRANT CREATE ON *.* ...` if you want auto-create); copy project, `npm ci --omit=dev`, fill `.env` (`NODE_ENV=production`, strong `SESSION_SECRET`, `BASE_URL=https://your-domain`, `COOKIE_SECURE=true`); run with `pm2 start server.js --name library`; put Nginx + Let's Encrypt in front (proxy to port 3000). HTTPS is also required for camera QR scanning on phones.
**Render / Railway:** Render has no MySQL, so create a managed MySQL (Railway, Aiven, PlanetScale-compatible, etc.), create the empty database there, set the `DB_*` env vars on a Node web service (build `npm install`, start `npm start`), and set `BASE_URL`, `SESSION_SECRET`, `COOKIE_SECURE=true`. Run only **one** instance (the scheduler runs inside the app).
Server time zone matters: slots use the server's local time. Set `TZ` (e.g. `TZ=Asia/Kolkata`) on the host.

## How to test (checklist)
1. **Book a seat:** log in as aarav@student.com -> Book a seat -> pick a green seat -> Confirm -> QR page appears.
2. **Double-booking attempt:** open the same slot as diya@student.com in another browser/private window, select the seat Aarav booked: it shows red/disabled. To force it, select the seat in window 2 *before* booking in window 1, then book in window 1 and confirm in window 2: red toast "just booked by someone else".
3. **Check-in window:** book a custom slot starting about 30 minutes from now; Check in -> "opens at ..." error; after the window opens it succeeds.
4. **Auto-release:** make a booking starting now (slot in progress), do not check in, wait grace period + 1 min (set grace to 1 min in Settings to test quickly): status becomes No-show, strike notification arrives, seat turns green.
5. **Ban after strikes:** repeat step 4 three times (or set strikes to 1): red "Booking suspended" alert appears and booking is refused. Admin -> Penalties -> Remove.
6. **Waitlist:** as admin block or book every seat in a zone for a slot; as a student the page shows "This time is full" -> Join waitlist; cancel one booking -> the student gets a bell notification.
7. **Overstay:** check in, set the booking end time soon via a short custom slot, do not check out: after end, booking auto-completes and admin gets a red alert.
8. **Admin layout edit:** Admin -> Layout -> New zone -> Add seats (prefix A, 2 rows, 5 columns) -> click a seat -> Block with a reason -> it shows grey on the student seat map.
9. **Mobile:** open Chrome DevTools device mode (375 px): bottom navigation, bottom-sheet confirm panel, scrollable tabs.

## Possible upgrades
Online payments (Razorpay/Stripe) and paid plans · SMS/WhatsApp/email notifications · native mobile app / PWA push · per-seat QR codes · entrance display screen · Redis cache + WebSockets for instant updates · SSO with college login · analytics exports to Excel/PDF · multi-branch support.

## Troubleshooting
- `caching_sha2_password ... RSA public key`: fixed automatically for localhost. For a remote MySQL set `DB_SSL=true` in `.env` (or `DB_ALLOW_PUBLIC_KEY=true` only on a trusted network).
- `ER_ACCESS_DENIED_ERROR`: wrong `DB_USER`/`DB_PASSWORD` in `.env`.
- `ECONNREFUSED`: MySQL is not running or `DB_HOST`/`DB_PORT` is wrong.
- `Generated column` / `CHECK` errors: use MySQL 5.7+ or MariaDB 10.5+.
- Scripts/styles missing: the UI loads Bootstrap, icons and Chart.js from the jsDelivr CDN, so it needs internet access (or vendor those files into `public/`).
