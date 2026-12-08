'use strict';
// Secure uploads: memory storage, size limit, REAL type check by magic bytes, random names,
// saved OUTSIDE /public (served only through the authenticated /uploads route).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { AppError } = require('../utils/validators');

const ROOT = path.join(__dirname, '..', 'uploads');
const mem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

function sniff(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', pdf: false };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', pdf: false };
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return { ext: 'webp', pdf: false };
  if (buf.slice(0, 4).toString() === '%PDF') return { ext: 'pdf', pdf: true };
  return null;
}

/**
 * upload(field, folder, { required, allowPdf }) -> [multer, saver]. After it runs, req.savedFile is
 * 'folder/randomname.ext' (or null when optional and nothing was sent).
 */
function upload(field, folder, { required = false, allowPdf = false } = {}) {
  const run = (req, res, next) => mem.single(field)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return next(new AppError('The file is too large. Maximum size is 2 MB.', 413));
    return next(new AppError('Could not read the uploaded file.'));
  });
  const save = (req, res, next) => {
    req.savedFile = null;
    if (!req.file) return required ? next(new AppError('Please attach a file.')) : next();
    const kind = sniff(req.file.buffer);
    if (!kind || (kind.pdf && !allowPdf)) return next(new AppError(`Only ${allowPdf ? 'JPG, PNG, WebP or PDF' : 'JPG, PNG or WebP'} files are allowed.`));
    const dir = path.join(ROOT, folder);
    fs.mkdirSync(dir, { recursive: true });
    const name = `${crypto.randomBytes(16).toString('hex')}.${kind.ext}`;
    fs.writeFileSync(path.join(dir, name), req.file.buffer);
    req.savedFile = `${folder}/${name}`;
    return next();
  };
  return [run, save];
}

fs.mkdirSync(ROOT, { recursive: true });
module.exports = { upload, ROOT };
