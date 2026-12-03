'use strict';
// MySQL connection pool + small helpers used by every service.
require('dotenv').config();
const mysql = require('mysql2/promise');

/**
 * Connection settings shared by the pool and the seed script.
 * MySQL 8 logs in with caching_sha2_password. Over a plain (non-TLS) connection the driver refuses to
 * fetch the server's RSA key unless allowPublicKeyRetrieval is on. We turn it on automatically only for
 * a local database (localhost / 127.0.0.1). For a remote database use TLS (DB_SSL=true) instead.
 *   DB_SSL=true                  -> encrypted connection (recommended for remote servers)
 *   DB_ALLOW_PUBLIC_KEY=true|false -> override the automatic behaviour
 */
function baseOptions() {
  const host = process.env.DB_HOST || 'localhost';
  const opts = {
    host,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
  };
  if (process.env.DB_SSL === 'true') {
    opts.ssl = { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' };
  }
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(host);
  const flag = process.env.DB_ALLOW_PUBLIC_KEY;
  if (flag === 'true' || (flag === undefined && isLocal)) opts.allowPublicKeyRetrieval = true;
  return opts;
}

const pool = mysql.createPool({
  ...baseOptions(),
  database: process.env.DB_NAME || 'library_seats',
  waitForConnections: true,
  connectionLimit: 10,
  charset: 'utf8mb4',
  dateStrings: true, // DATETIME columns come back as 'YYYY-MM-DD HH:mm:ss' strings (no timezone surprises)
});

/** Run a query on the pool and return the rows (or the result header for INSERT/UPDATE). */
async function query(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

/** Run a query on a transaction connection when given, otherwise on the pool. */
async function run(conn, sql, params = []) {
  if (conn) {
    const [rows] = await conn.query(sql, params);
    return rows;
  }
  return query(sql, params);
}

/** Run fn(conn) inside a transaction; commits on success, rolls back on any error. */
async function tx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* ignore rollback failure */ }
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { pool, query, run, tx, baseOptions };
