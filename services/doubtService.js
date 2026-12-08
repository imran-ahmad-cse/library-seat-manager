'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const settingsService = require('./settingsService');
const notifications = require('./notificationService');
const audit = require('./auditService');

const SUBJECTS = ['Maths', 'Physics', 'Chemistry', 'Biology', 'English', 'Reasoning', 'General Studies', 'Computer', 'Other'];
const MOD = ['admin', 'staff', 'mentor'];

async function list({ subject = '', filter = '', q = '', page = 1, perPage = 12 }, user) {
  const where = ['d.hidden = 0']; const p = [];
  if (SUBJECTS.includes(subject)) { where.push('d.subject = ?'); p.push(subject); }
  if (filter === 'unanswered') where.push('(SELECT COUNT(*) FROM doubt_answers a WHERE a.doubt_id = d.id AND a.hidden = 0) = 0');
  if (filter === 'solved') where.push('d.accepted_answer_id IS NOT NULL');
  if (filter === 'mine') { where.push('d.user_id = ?'); p.push(user.id); }
  if (q) { where.push('(d.title LIKE ? OR d.body LIKE ?)'); p.push(`%${q}%`, `%${q}%`); }
  const w = where.join(' AND ');
  const [{ n }] = await db.query(`SELECT COUNT(*) AS n FROM doubts d WHERE ${w}`, p);
  const rows = await db.query(
    `SELECT d.id, d.title, d.subject, d.accepted_answer_id, d.created_at, u.name AS author,
            (SELECT COUNT(*) FROM doubt_answers a WHERE a.doubt_id = d.id AND a.hidden = 0) AS answers,
            (SELECT COUNT(*) FROM doubt_answers a WHERE a.doubt_id = d.id AND a.hidden = 0 AND a.verified_by IS NOT NULL) AS verified
       FROM doubts d JOIN users u ON u.id = d.user_id WHERE ${w} ORDER BY d.id DESC LIMIT ? OFFSET ?`, [...p, perPage, (page - 1) * perPage]);
  return { rows, total: n, pages: Math.max(Math.ceil(n / perPage), 1) };
}

async function create(user, d, image, ip) {
  const title = String(d.title || '').trim(); const body = String(d.body || '').trim();
  if (title.length < 5 || title.length > 150) throw new AppError('Title must be 5-150 characters.');
  if (body.length < 10 || body.length > 4000) throw new AppError('Describe your doubt (10-4000 characters).');
  if (!SUBJECTS.includes(d.subject)) throw new AppError('Choose a subject.');
  const now = D.nowStr();
  const r = await db.query('INSERT INTO doubts (user_id, title, body, subject, image, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', [user.id, title, body, d.subject, image || null, now, now]);
  await audit.log({ userId: user.id, action: 'doubt_posted', entity: 'doubt', entityId: r.insertId, ip });
  return r.insertId;
}

async function get(id, user) {
  const [d] = await db.query('SELECT d.*, u.name AS author FROM doubts d JOIN users u ON u.id = d.user_id WHERE d.id = ?', [id]);
  if (!d || (d.hidden && !MOD.includes(user.role))) return null;
  const answers = await db.query(
    `SELECT a.*, u.name AS author, u.role AS author_role, v.name AS verifier,
            (SELECT COUNT(*) FROM doubt_votes x WHERE x.answer_id = a.id) AS votes,
            (SELECT COUNT(*) FROM doubt_votes x WHERE x.answer_id = a.id AND x.user_id = ?) AS voted
       FROM doubt_answers a JOIN users u ON u.id = a.user_id LEFT JOIN users v ON v.id = a.verified_by
      WHERE a.doubt_id = ? ${MOD.includes(user.role) ? '' : 'AND a.hidden = 0'} ORDER BY (a.id = ?) DESC, (a.verified_by IS NOT NULL) DESC, votes DESC, a.id`, [user.id, id, d.accepted_answer_id || 0]);
  const S = await settingsService.getSettings();
  const mins = (new Date() - D.parseDT(d.created_at)) / 60000;
  return { ...d, answers, canEdit: d.user_id === user.id && mins <= S.doubt_edit_minutes, editMinutes: S.doubt_edit_minutes };
}

async function answer(user, doubtId, body, ip) {
  const text = String(body || '').trim();
  if (text.length < 3 || text.length > 4000) throw new AppError('Write your answer (3-4000 characters).');
  const [d] = await db.query('SELECT id, user_id, title, hidden FROM doubts WHERE id = ?', [doubtId]);
  if (!d || d.hidden) throw new AppError('Doubt not found.', 404);
  const r = await db.query('INSERT INTO doubt_answers (doubt_id, user_id, body, created_at) VALUES (?,?,?,?)', [doubtId, user.id, text, D.nowStr()]);
  if (d.user_id !== user.id) await notifications.create(d.user_id, 'info', 'New answer to your doubt', d.title, `/doubts/${doubtId}`);
  await audit.log({ userId: user.id, action: 'doubt_answered', entity: 'doubt', entityId: doubtId, ip });
  return r.insertId;
}

async function vote(user, answerId) {
  const [a] = await db.query('SELECT id, user_id FROM doubt_answers WHERE id = ? AND hidden = 0', [answerId]);
  if (!a) throw new AppError('Answer not found.', 404);
  if (a.user_id === user.id) throw new AppError('You cannot vote for your own answer.', 409);
  const ins = await db.query('INSERT IGNORE INTO doubt_votes (answer_id, user_id) VALUES (?,?)', [answerId, user.id]);
  if (!ins.affectedRows) await db.query('DELETE FROM doubt_votes WHERE answer_id = ? AND user_id = ?', [answerId, user.id]);
  const [c] = await db.query('SELECT COUNT(*) AS n FROM doubt_votes WHERE answer_id = ?', [answerId]);
  return { votes: c.n, voted: !!ins.affectedRows };
}

async function accept(user, doubtId, answerId, ip) {
  const [d] = await db.query('SELECT * FROM doubts WHERE id = ?', [doubtId]);
  if (!d || d.user_id !== user.id) throw new AppError('Only the person who asked can accept an answer.', 403);
  const [a] = await db.query('SELECT id, user_id FROM doubt_answers WHERE id = ? AND doubt_id = ? AND hidden = 0', [answerId, doubtId]);
  if (!a) throw new AppError('Answer not found.', 404);
  await db.query('UPDATE doubts SET accepted_answer_id = ?, updated_at = ? WHERE id = ?', [answerId, D.nowStr(), doubtId]);
  if (a.user_id !== user.id) await notifications.create(a.user_id, 'success', 'Your answer was accepted', d.title, `/doubts/${doubtId}`);
  await audit.log({ userId: user.id, action: 'doubt_accepted', entity: 'doubt', entityId: doubtId, ip });
}

async function verify(user, answerId, ip) {
  if (!['admin', 'mentor'].includes(user.role)) throw new AppError('Only mentors and admins can verify answers.', 403);
  const [a] = await db.query('SELECT a.id, a.user_id, a.doubt_id, a.verified_by, d.title FROM doubt_answers a JOIN doubts d ON d.id = a.doubt_id WHERE a.id = ?', [answerId]);
  if (!a) throw new AppError('Answer not found.', 404);
  const unverify = !!a.verified_by;
  await db.query('UPDATE doubt_answers SET verified_by = ? WHERE id = ?', [unverify ? null : user.id, answerId]);
  if (!unverify && a.user_id !== user.id) await notifications.create(a.user_id, 'success', 'A mentor verified your answer', a.title, `/doubts/${a.doubt_id}`);
  await audit.log({ userId: user.id, action: unverify ? 'answer_unverified' : 'answer_verified', entity: 'answer', entityId: answerId, ip });
  return a.doubt_id;
}

async function hideDoubt(user, id, ip) {
  const [d] = await db.query('SELECT * FROM doubts WHERE id = ?', [id]);
  if (!d) throw new AppError('Doubt not found.', 404);
  const own = d.user_id === user.id;
  if (!own && !MOD.includes(user.role)) throw new AppError('You cannot remove this doubt.', 403);
  if (own && !MOD.includes(user.role)) {
    const S = await settingsService.getSettings();
    if ((new Date() - D.parseDT(d.created_at)) / 60000 > S.doubt_edit_minutes) throw new AppError(`You can only delete your doubt within ${S.doubt_edit_minutes} minutes of posting.`, 409);
  }
  await db.query('UPDATE doubts SET hidden = 1 WHERE id = ?', [id]);
  await audit.log({ userId: user.id, action: 'doubt_hidden', entity: 'doubt', entityId: id, ip });
}

async function hideAnswer(user, id, ip) {
  if (!MOD.includes(user.role)) throw new AppError('Only staff and mentors can hide answers.', 403);
  const [a] = await db.query('SELECT doubt_id FROM doubt_answers WHERE id = ?', [id]);
  if (!a) throw new AppError('Answer not found.', 404);
  await db.query('UPDATE doubt_answers SET hidden = 1 - hidden WHERE id = ?', [id]);
  await audit.log({ userId: user.id, action: 'answer_hidden', entity: 'answer', entityId: id, ip });
  return a.doubt_id;
}

async function edit(user, id, d) {
  const x = await get(id, user);
  if (!x || !x.canEdit) throw new AppError('You can only edit your doubt for a short time after posting.', 409);
  const title = String(d.title || '').trim(); const body = String(d.body || '').trim();
  if (title.length < 5 || body.length < 10) throw new AppError('Title and description are too short.');
  await db.query('UPDATE doubts SET title = ?, body = ?, updated_at = ? WHERE id = ?', [title.slice(0, 150), body.slice(0, 4000), D.nowStr(), id]);
}

module.exports = { SUBJECTS, MOD, list, create, get, answer, vote, accept, verify, hideDoubt, hideAnswer, edit };
