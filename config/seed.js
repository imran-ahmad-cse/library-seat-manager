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
const TABLES = ['audit_logs', 'settings', 'penalties', 'notifications', 'waitlist', 'bookings', 'seats', 'zones', 'users', 'sessions'];

function conn(withDb) {
  return mysql.createConnection({
    ...db.baseOptions(),
    database: withDb ? DB_NAME : undefined,
    multipleStatements: true,
  });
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
    ['Aarav Sharma', 'aarav@student.com', '9000000011', 'STU-1001', 'Student@123', 'student'],
    ['Diya Verma', 'diya@student.com', '9000000012', 'STU-1002', 'Student@123', 'student'],
    ['Kabir Singh', 'kabir@student.com', '9000000013', 'STU-1003', 'Student@123', 'student'],
  ];
  const ids = [];
  for (const [name, email, phone, sid, pw, role] of users) {
    const res = await db.query(
      "INSERT INTO users (name, email, phone, student_id, password_hash, role, status, created_at, updated_at) VALUES (?,?,?,?,?,?, 'active', ?, ?)",
      [name, email, phone, sid, bcrypt.hashSync(pw, 10), role, now, now],
    );
    ids.push(res.insertId);
  }
  const students = ids.slice(2);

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
    return db.query(
      `INSERT INTO bookings (code, user_id, seat_id, start_time, end_time, status, checked_in_at, checked_out_at, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [code(), userId, seatId, st, en, status, done ? st : null, done ? en : null, userId, st, st],
    );
  };
  for (let d = 1; d <= 10; d += 1) {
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
  return true;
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
