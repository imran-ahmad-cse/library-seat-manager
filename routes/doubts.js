'use strict';
const express = require('express');
const { requireLogin } = require('../middleware/auth');
const { wrap } = require('../middleware/errorHandler');
const { upload } = require('../middleware/upload');
const { AppError } = require('../utils/validators');
const { ok } = require('../utils/respond');
const svc = require('../services/doubtService');

const student = express.Router();
const api = express.Router();
const num = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Not found.', 404); return parseInt(v, 10); };
const go = (to, fn) => wrap(async (req, res) => {
  let dest = typeof to === 'function' ? to(req) : to;
  try { const m = await fn(req, res); if (typeof m === 'string' && m.startsWith('/')) dest = m; else if (m) req.flash('success', m); } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); }
  res.redirect(dest);
});

student.get('/doubts', requireLogin, wrap(async (req, res) => {
  const f = { subject: String(req.query.subject || ''), filter: String(req.query.filter || ''), q: String(req.query.q || '').trim().slice(0, 60), page: Math.max(parseInt(req.query.page, 10) || 1, 1) };
  const data = await svc.list(f, req.session.user);
  res.render('doubts/index', { title: 'Doubts', ...data, f, page: f.page, subjects: svc.SUBJECTS, qs: new URLSearchParams({ subject: f.subject, filter: f.filter, q: f.q }).toString() });
}));

student.get('/doubts/new', requireLogin, (req, res) => res.render('doubts/new', { title: 'Ask a doubt', subjects: svc.SUBJECTS }));

student.post('/doubts', requireLogin, ...upload('image', 'doubts'), wrap(async (req, res) => {
  try { const id = await svc.create(req.session.user, req.body, req.savedFile, req.ip); req.flash('success', 'Your doubt is posted. Others can now answer it.'); res.redirect(`/doubts/${id}`); }
  catch (e) { if (!e.expose) throw e; res.status(422).render('doubts/new', { title: 'Ask a doubt', subjects: svc.SUBJECTS, old: req.body, errors: { form: e.message } }); }
}));

student.get('/doubts/:id', requireLogin, wrap(async (req, res) => {
  const d = await svc.get(num(req.params.id), req.session.user);
  if (!d) throw new AppError('Doubt not found.', 404);
  res.render('doubts/view', { title: d.title, d, subjects: svc.SUBJECTS, canMod: svc.MOD.includes(req.session.user.role), canVerify: ['admin', 'mentor'].includes(req.session.user.role) });
}));

const here = (req) => `/doubts/${req.params.id}`;
student.post('/doubts/:id/answer', requireLogin, go(here, async (req) => { await svc.answer(req.session.user, num(req.params.id), req.body.body, req.ip); return 'Answer posted.'; }));
student.post('/doubts/:id/accept/:aid', requireLogin, go(here, async (req) => { await svc.accept(req.session.user, num(req.params.id), num(req.params.aid), req.ip); return 'Marked as the accepted answer.'; }));
student.post('/doubts/:id/edit', requireLogin, go(here, async (req) => { await svc.edit(req.session.user, num(req.params.id), req.body); return 'Doubt updated.'; }));
student.post('/doubts/:id/delete', requireLogin, go('/doubts', async (req) => { await svc.hideDoubt(req.session.user, num(req.params.id), req.ip); return 'Doubt removed.'; }));
student.post('/doubts/answers/:aid/verify', requireLogin, wrap(async (req, res) => {
  try { const did = await svc.verify(req.session.user, num(req.params.aid), req.ip); req.flash('success', 'Verification updated.'); res.redirect(`/doubts/${did}`); }
  catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); res.redirect('/doubts'); }
}));
student.post('/doubts/answers/:aid/hide', requireLogin, wrap(async (req, res) => {
  try { const did = await svc.hideAnswer(req.session.user, num(req.params.aid), req.ip); req.flash('success', 'Answer visibility changed.'); res.redirect(`/doubts/${did}`); }
  catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); res.redirect('/doubts'); }
}));

api.post('/answers/:aid/vote', wrap(async (req, res) => { const r = await svc.vote(req.session.user, num(req.params.aid)); ok(res, r.voted ? 'Vote added.' : 'Vote removed.', r); }));

module.exports = { student, api };
