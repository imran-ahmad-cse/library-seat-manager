'use strict';
// Creates the database + tables (idempotent) and inserts demo data when the users table is empty.
//   npm run seed      -> create schema, seed only if empty
//   npm run reset     -> DROP all tables, recreate, seed again
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const db = require('./db');
const D = require('../utils/dateHelpers');
const { DEFAULTS } = require('../services/settingsService');

const DB_NAME = process.env.DB_NAME || 'library_seats';
const TABLES = ['visitors', 'seat_change_requests', 'lost_found', 'faq', 'feedback', 'chat_blocks', 'chat_bans', 'chat_reports', 'chat_messages', 'chat_members', 'chat_rooms', 'doubt_votes', 'doubt_answers', 'doubts', 'holidays', 'notice_reads', 'notice_targets', 'notices', 'complaint_votes', 'complaint_comments', 'complaints', 'fee_adjustments', 'fee_coupon_uses', 'fee_payments', 'invoice_discount_lines', 'fee_invoices', 'student_discounts', 'fee_discounts', 'student_fee_plans', 'fee_plans', 'leave_requests', 'attendance', 'audit_logs', 'settings', 'penalties', 'notifications', 'waitlist', 'bookings', 'seats', 'zones', 'users', 'sessions'];

function conn(withDb) {
  return mysql.createConnection({
    ...db.baseOptions(),
    database: withDb ? DB_NAME : undefined,
    multipleStatements: true,
  });
}

/** Upgrades an older database (from the seat-only version) without losing data. */
async function migrate(c) {
  const [cols] = await c.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users'", [DB_NAME]);
  const have = new Set(cols.map((x) => x.COLUMN_NAME));
  const add = {
    member_no: 'VARCHAR(20) NULL', emergency_contact: 'VARCHAR(100) NULL', guardian_phone: 'VARCHAR(20) NULL',
    must_change_password: 'TINYINT(1) NOT NULL DEFAULT 0', leaderboard_opt: 'TINYINT(1) NOT NULL DEFAULT 0', chat_rules_at: 'DATETIME NULL',
  };
  for (const [name, ddl] of Object.entries(add)) {
    if (!have.has(name)) await c.query(`ALTER TABLE users ADD COLUMN \`${name}\` ${ddl}`);
  }
  await c.query("ALTER TABLE users MODIFY role ENUM('student','staff','admin','mentor') NOT NULL DEFAULT 'student'");
}

async function createSchema({ reset = false } = {}) {
  if (!/^[A-Za-z0-9_]+$/.test(DB_NAME)) throw new Error('DB_NAME may only contain letters, numbers and underscores.');
  const c0 = await conn(false);
  await c0.query(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await c0.end();

  const c = await conn(true);
  if (reset) {
    await c.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of TABLES) await c.query(`DROP TABLE IF EXISTS \`${t}\``);
    await c.query('SET FOREIGN_KEY_CHECKS = 1');
  }
  await c.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  await c.query(fs.readFileSync(path.join(__dirname, 'schema_modules.sql'), 'utf8'));
  await migrate(c);
  await c.end();
}

const code = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(8);
  return [...b].map((x) => chars[x % chars.length]).join('');
};

async function seedData() {
  const [{ n }] = await db.query('SELECT COUNT(*) AS n FROM users');
  if (n > 0) return false;
  const now = D.nowStr();

  // Users
  const users = [
    ['Library Admin', 'admin@library.com', '9000000001', null, 'Admin@123', 'admin'],
    ['Front Desk Staff', 'staff@library.com', '9000000002', null, 'Staff@123', 'staff'],
    ['Meera Iyer (Mentor)', 'mentor@library.com', '9000000003', null, 'Mentor@123', 'mentor'],
    ['Aarav Sharma', 'aarav@student.com', '9000000011', 'STU-1001', 'Student@123', 'student'],
    ['Diya Verma', 'diya@student.com', '9000000012', 'STU-1002', 'Student@123', 'student'],
    ['Kabir Singh', 'kabir@student.com', '9000000013', 'STU-1003', 'Student@123', 'student'],
  ];
  const ids = [];
  for (const [name, email, phone, sid, pw, role] of users) {
    const res = await db.query(
      "INSERT INTO users (name, email, phone, student_id, password_hash, role, status, must_change_password, created_at, updated_at) VALUES (?,?,?,?,?,?, 'active', 1, ?, ?)",
      [name, email, phone, sid, bcrypt.hashSync(pw, 10), role, now, now],
    );
    await db.query('UPDATE users SET member_no = ? WHERE id = ?', [`LIB-${String(res.insertId).padStart(5, '0')}`, res.insertId]);
    ids.push(res.insertId);
  }
  const students = ids.slice(3);

  // Zones and about 60 seats
  const zones = [
    { name: 'Quiet Zone', desc: 'Silent individual study', quiet: 1, rows: 4, cols: 6, socket: 0 },
    { name: 'Group Zone', desc: 'Discussion allowed', quiet: 0, rows: 3, cols: 5, socket: 1 },
    { name: 'Computer Zone', desc: 'Desktop computers and power sockets', quiet: 0, rows: 3, cols: 7, socket: 1 },
  ];
  for (const z of zones) {
    const zr = await db.query('INSERT INTO zones (name, description, is_quiet, created_at) VALUES (?,?,?,?)', [z.name, z.desc, z.quiet, now]);
    const values = [];
    for (let r = 0; r < z.rows; r += 1) {
      for (let c = 1; c <= z.cols; c += 1) {
        const socket = z.socket ? 1 : (c % 2 === 0 ? 1 : 0);
        const win = c === 1 || c === z.cols ? 1 : 0;
        values.push([zr.insertId, `${String.fromCharCode(65 + r)}${c}`, r, c, socket, win, z.quiet, 'active', now]);
      }
    }
    await db.query('INSERT INTO seats (zone_id, label, row_no, col_no, has_socket, near_window, is_quiet, status, created_at) VALUES ?', [values]);
  }
  // One blocked and one reserved seat so the colour legend is visible straight away
  await db.query("UPDATE seats SET status = 'blocked', status_reason = 'Broken chair' WHERE zone_id = 1 AND label = 'D6'");
  await db.query("UPDATE seats SET status = 'reserved', status_reason = 'Reserved for visiting faculty' WHERE zone_id = 2 AND label = 'A1'");

  // Settings
  for (const [k, v] of Object.entries(DEFAULTS)) {
    await db.query('INSERT INTO settings (key_name, `value`) VALUES (?, ?)', [k, v]);
  }

  // Sample bookings: ten days of history for the reports...
  const seatRows = await db.query("SELECT id FROM seats WHERE status = 'active' ORDER BY id");
  const slots = [['06:00', '12:00'], ['12:00', '18:00'], ['18:00', '23:00']];
  const insert = (userId, seatId, day, [s, e], status) => {
    const st = `${D.fmtDate(day)} ${s}:00`;
    const en = `${D.fmtDate(day)} ${e}:00`;
    const done = status === 'completed';
    if (day < new Date() && ['completed', 'no_show'].includes(status)) {
      const late = done && (userId + day.getDate()) % 6 === 0;
      db.query(
        "INSERT IGNORE INTO attendance (user_id, att_date, status, in_time, out_time, minutes, source, created_at, updated_at) VALUES (?,?,?,?,?,?, 'auto', ?, ?)",
        [userId, D.fmtDate(day), done ? (late ? 'late' : 'present') : 'absent', done ? st : null, done ? en : null, done ? (new Date(en.replace(' ', 'T')) - new Date(st.replace(' ', 'T'))) / 60000 : 0, st, st],
      );
    }
    return db.query(
      `INSERT INTO bookings (code, user_id, seat_id, start_time, end_time, status, checked_in_at, checked_out_at, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [code(), userId, seatId, st, en, status, done ? st : null, done ? en : null, userId, st, st],
    );
  };
  for (let d = 1; d <= 30; d += 1) {
    const day = new Date();
    day.setDate(day.getDate() - d);
    for (let i = 0; i < students.length; i += 1) {
      const seat = seatRows[(d * 5 + i * 7) % seatRows.length].id;
      const status = (d + i) % 7 === 0 ? 'no_show' : ((d + i) % 11 === 0 ? 'cancelled' : 'completed');
      await insert(students[i], seat, day, slots[(d + i) % 3], status);
      const seat2 = seatRows[(d * 3 + i * 11 + 1) % seatRows.length].id;
      await insert(students[i], seat2, day, slots[(d + i + 1) % 3], 'completed');
    }
  }
  // ...and a few upcoming ones
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  await insert(students[0], seatRows[2].id, tomorrow, slots[0], 'booked');
  await insert(students[1], seatRows[8].id, tomorrow, slots[1], 'booked');
  const hour = new Date().getHours();
  if (hour >= 5 && hour <= 20) {
    const st = D.fmtDateTime(new Date(new Date().setHours(hour + 1, 0, 0, 0)));
    const en = D.fmtDateTime(new Date(new Date().setHours(hour + 2, 0, 0, 0)));
    await db.query(
      "INSERT INTO bookings (code, user_id, seat_id, start_time, end_time, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,'booked',?,?,?)",
      [code(), students[2], seatRows[14].id, st, en, students[2], now, now],
    );
  }
  await seedModules({ admin: ids[0], staff: ids[1], mentor: ids[2], students }, now);
  return true;
}

/** Demo data for fees, discounts, complaints, notices, doubts and chat. */
async function seedModules(u, now) {
  const feeService = require('../services/feeService');
  const addDays = (n) => D.fmtDate(new Date(Date.now() + n * 864e5));
  const actor = { id: u.admin, role: 'admin', name: 'Library Admin' };
  const q = (sql, p) => db.query(sql, p);

  // --- fee plans and discounts
  const monthly = (await q("INSERT INTO fee_plans (name, amount, cycle, shift_label, registration_fee, deposit, late_fee_type, late_fee_amount, late_grace_days, created_at) VALUES ('Monthly Full Day', 1200, 'monthly', 'Full day', 200, 500, 'flat', 100, 3, ?)", [now])).insertId;
  const yearly = (await q("INSERT INTO fee_plans (name, amount, cycle, shift_label, registration_fee, deposit, late_fee_type, late_fee_amount, late_grace_days, created_at) VALUES ('Yearly Full Day', 12000, 'yearly', 'Full day', 0, 500, 'per_day', 20, 5, ?)", [now])).insertId;
  await q("INSERT INTO fee_discounts (name, kind, dtype, value, plan_id, status, approval, created_by, created_at) VALUES ('Yearly plan 10% off', 'plan', 'percent', 10, ?, 'active', 'approved', ?, ?)", [yearly, u.admin, now]);
  await q("INSERT INTO fee_discounts (name, kind, dtype, value, early_days, status, approval, created_by, created_at) VALUES ('Early payment 5% off', 'early', 'percent', 5, 5, 'active', 'approved', ?, ?)", [u.admin, now]);
  await q("INSERT INTO fee_discounts (name, kind, dtype, value, min_cycles, plan_id, status, approval, created_by, created_at) VALUES ('Pay 6 months, get 5% off', 'advance', 'percent', 5, 6, ?, 'active', 'approved', ?, ?)", [monthly, u.admin, now]);
  await q("INSERT INTO fee_discounts (name, kind, dtype, value, code, is_public, valid_to, per_student_limit, status, approval, created_by, created_at) VALUES ('Festival offer 10%', 'coupon', 'percent', 10, 'FESTIVE10', 1, ?, 1, 'active', 'approved', ?, ?)", [addDays(30), u.admin, now]);
  const sch = (await q("INSERT INTO fee_discounts (name, kind, dtype, value, status, approval, created_by, created_at) VALUES ('Scholarship INR 200', 'student', 'flat', 200, 'active', 'approved', ?, ?)", [u.admin, now])).insertId;
  await q("INSERT INTO student_discounts (discount_id, user_id, once, reason, status, created_by, approved_by, created_at) VALUES (?,?,1,'Merit scholarship','approved',?,?,?)", [sch, u.students[2], u.admin, u.admin, now]);

  // --- invoices: one overdue, one with the yearly discount (part-paid), one with the scholarship
  await feeService.assignPlan({ user: u.students[0], plan_id: monthly, start_date: addDays(-20), cycles: 1 }, actor, null);
  const y = await feeService.assignPlan({ user: u.students[1], plan_id: yearly, start_date: addDays(10), cycles: 1 }, actor, null);
  await feeService.assignPlan({ user: u.students[2], plan_id: monthly, start_date: addDays(3), cycles: 1 }, actor, null);
  await feeService.recordPayment({ invoiceId: y.invoiceId, amount: 5000, method: 'cash', actor, ip: null });

  // --- attendance: one approved leave
  await q("INSERT INTO leave_requests (user_id, from_date, to_date, reason, status, reviewed_by, created_at) VALUES (?,?,?,?, 'approved', ?, ?)", [u.students[0], addDays(5), addDays(6), 'Family function', u.staff, now]);
  await q("INSERT IGNORE INTO attendance (user_id, att_date, status, source, note, created_at, updated_at) VALUES (?,?, 'leave', 'manual', 'Approved leave', ?, ?), (?,?, 'leave', 'manual', 'Approved leave', ?, ?)", [u.students[0], addDays(5), now, now, u.students[0], addDays(6), now, now]);

  // --- complaints in every status
  const hrs = (h) => D.fmtDateTime(new Date(Date.now() + h * 3600e3));
  const complaints = [
    ['ac', 'urgent', 'AC not cooling in Quiet Zone', 'The AC has been blowing warm air since morning. Very hard to study.', 'open', null, hrs(2), null, null],
    ['wifi', 'normal', 'Wi-Fi drops every few minutes', 'The Wi-Fi keeps disconnecting in the Computer Zone.', 'assigned', u.staff, hrs(40), null, null],
    ['furniture', 'high', 'Wobbly table in Group Zone', 'Table E2 shakes when I write.', 'in_progress', u.staff, hrs(10), null, null],
    ['cleanliness', 'low', 'Dustbin overflowing near entrance', 'Needs cleaning every evening.', 'resolved', u.staff, hrs(-20), hrs(-30), 5],
    ['noise', 'normal', 'Loud conversations near window seats', 'Some people talk loudly in the Quiet Zone.', 'closed', u.staff, hrs(-60), hrs(-100), 4],
    ['safety', 'high', 'Loose wire near socket', 'The socket near B3 has a loose cover.', 'reopened', u.staff, hrs(-3), null, null],
  ];
  for (let i = 0; i < complaints.length; i += 1) {
    const c = complaints[i];
    const r = await q('INSERT INTO complaints (user_id, category, priority, title, description, anonymous, status, assigned_to, sla_due, resolved_at, rating, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [u.students[i % 3], c[0], c[1], c[2], c[3], i === 4 ? 1 : 0, c[4], c[5], c[6], c[7], c[8], now, now]);
    if (c[5]) await q("INSERT INTO complaint_comments (complaint_id, user_id, body, kind, created_at) VALUES (?,?,?, 'reply', ?), (?,?,?, 'internal', ?)", [r.insertId, u.staff, 'We are looking into this.', now, r.insertId, u.staff, 'Call the technician on Monday.', now]);
  }

  // --- notices
  const notice = (title, body, type, pinned, ack, pubOffsetH, expireDays) => q(
    'INSERT INTO notices (title, body, ntype, pinned, publish_at, expires_at, ack_required, notified, created_by, created_at) VALUES (?,?,?,?,?,?,?,1,?,?)',
    [title, body, type, pinned, hrs(pubOffsetH), expireDays ? addDays(expireDays) + ' 23:59:00' : null, ack, u.admin, now]);
  await notice('Library rules updated', 'Please read the new rules on silence, seat holding and check-in times. Seats are released if you do not check in on time.\nDetails: see Rules & FAQ.', 'important', 1, 1, -48, 60);
  await notice('AC maintenance today', 'The AC in the Quiet Zone will be serviced from 2 PM to 4 PM. Please use the Group Zone during this time.', 'urgent', 0, 0, -1, 2);
  await notice('Mock test this Sunday', 'A free mock test will be held at 10 AM in the Group Zone. All students are welcome.', 'exam', 0, 0, -24, 10);
  await notice('Fee reminder', 'Monthly fees are due by the 5th. Pay early with the UPI QR and save with the early-payment discount.', 'fee', 0, 0, -72, 20);
  await notice('Book fair next month', 'A small book fair will be held in the lobby. Details soon.', 'event', 0, 0, 24, 40);
  await q("INSERT INTO holidays (hdate, title, htype, created_by, created_at) VALUES (?, 'Diwali', 'closed', ?, ?)", [addDays(14), u.admin, now]);
  await q("INSERT INTO holidays (hdate, title, htype, open_time, close_time, created_by, created_at) VALUES (?, 'Exam week (short hours)', 'special', '08:00', '20:00', ?, ?)", [addDays(21), u.admin, now]);

  // --- doubts with answers
  const doubts = [
    ['Maths', 'How do I integrate x squared times e to the x?', 'I get stuck after the first step. Is integration by parts the right method?', 0],
    ['Physics', 'Difference between speed and velocity?', 'My teacher says they are different but I cannot picture it.', 1],
    ['Chemistry', 'Why does the periodic table have 18 groups?', 'Is it because of electron configuration?', 2],
    ['Biology', 'What is the role of mitochondria?', 'Please explain in simple words.', 0],
    ['English', 'Active and passive voice tips', 'How can I convert long sentences quickly?', 1],
    ['Reasoning', 'Shortcut for series questions', 'Any trick to find the missing number faster?', 2],
    ['Computer', 'What is the difference between RAM and ROM?', 'Both are memory, right?', 0],
    ['General Studies', 'How to remember the Fundamental Rights?', 'There are so many articles.', 1],
  ];
  for (let i = 0; i < doubts.length; i += 1) {
    const d = doubts[i];
    const r = await q('INSERT INTO doubts (user_id, title, body, subject, created_at, updated_at) VALUES (?,?,?,?,?,?)', [u.students[d[3]], d[1], d[2], d[0], now, now]);
    if (i < 6) {
      const a1 = await q('INSERT INTO doubt_answers (doubt_id, user_id, body, created_at) VALUES (?,?,?,?)', [r.insertId, u.students[(d[3] + 1) % 3], 'Try breaking the problem into small steps. Write down what is given and what you need to find, then apply the rule step by step.', now]);
      if (i < 3) {
        const a2 = await q('INSERT INTO doubt_answers (doubt_id, user_id, body, verified_by, created_at) VALUES (?,?,?,?,?)', [r.insertId, u.mentor, 'Here is the clean method: identify the formula, substitute the values, and check the units. Practise 3 similar questions to remember it.', u.mentor, now]);
        await q('UPDATE doubts SET accepted_answer_id = ? WHERE id = ?', [i === 0 ? a2.insertId : a1.insertId, r.insertId]);
        await q('INSERT IGNORE INTO doubt_votes (answer_id, user_id) VALUES (?,?)', [a2.insertId, u.students[(d[3] + 1) % 3]]);
      }
    }
  }

  // --- chat rooms and messages
  const rooms = [['Maths', 'Doubts and tricks in maths'], ['Physics', 'Physics discussion'], ['General', 'Everything else'], ['Library Help', 'Questions about the library']];
  for (const [name, desc] of rooms) {
    const r = await q("INSERT INTO chat_rooms (kind, name, description, created_at) VALUES ('room', ?, ?, ?)", [name, desc, now]);
    const lines = [[u.students[0], `Hi everyone! Anyone revising ${name} today?`], [u.students[1], 'Yes, I am at the Quiet Zone till 6.'], [u.mentor, 'Post your doubts here or in the Doubts section. I will check in the evening.'], [u.students[2], 'Thanks mentor!']];
    for (const [uid, body] of lines) await q('INSERT INTO chat_messages (room_id, user_id, body, created_at) VALUES (?,?,?,?)', [r.insertId, uid, body, now]);
  }

  // --- small extras
  await q("INSERT INTO faq (question, answer, sort_order) VALUES ('How do I book a seat?', 'Open Book Seat, pick a date and slot, choose a green seat and tap Confirm Booking.', 1), ('What if I am late?', 'Check in within the grace period after your start time, or the seat is released and you get a no-show strike.', 2), ('How do I pay fees?', 'Open Fees, tap Pay now, scan the UPI QR, then enter the UTR and upload the screenshot. The team verifies it.', 3), ('Silence rule', 'Please keep the Quiet Zone silent. Use the Group Zone for discussions.', 4), ('Can I get a different seat?', 'Yes. Use Seat Change in the menu and the team will review your request.', 5)");
  await q("INSERT INTO lost_found (user_id, kind, title, description, created_at) VALUES (?, 'found', 'Black umbrella', 'Found near the entrance shelf.', ?), (?, 'lost', 'Blue notebook', 'Maths notes, lost in the Group Zone.', ?)", [u.staff, now, u.students[0], now]);
  await q("INSERT INTO feedback (user_id, ftype, message, created_at) VALUES (?, 'suggestion', 'Please keep the library open on Sundays during exam season.', ?)", [u.students[1], now]);
  await q("INSERT INTO visitors (name, phone, purpose, whom, in_time, created_by) VALUES ('Rakesh Kumar', '9000011111', 'Admission enquiry', 'Front desk', ?, ?)", [now, u.staff]);
}

/** Called by server.js on every start: make sure the schema exists and seed an empty database. */
async function initDatabase({ reset = false } = {}) {
  await createSchema({ reset });
  const seeded = await seedData();
  if (seeded) console.log('[db] demo data created (admin@library.com / Admin@123)');
  return seeded;
}

module.exports = { initDatabase };

if (require.main === module) {
  const reset = process.argv.includes('--reset');
  initDatabase({ reset })
    .then((seeded) => {
      console.log(reset ? 'Database reset.' : 'Database ready.', seeded ? 'Demo data inserted.' : 'Existing data kept.');
      return db.pool.end();
    })
    .catch((err) => {
      console.error('Seed failed:', err.message);
      process.exit(1);
    });
}
