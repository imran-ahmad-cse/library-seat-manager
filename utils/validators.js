'use strict';
const { validationResult } = require('express-validator');

/** An error whose message is safe to show to the user. */
class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

/** Turn express-validator results into { field: 'first message' } for form re-rendering. */
function errorMap(req) {
  const result = validationResult(req);
  const map = {};
  if (!result.isEmpty()) {
    result.array().forEach((e) => { if (!map[e.path]) map[e.path] = e.msg; });
  }
  return map;
}

/** Throw an AppError with the first validation message, if any. */
function assertValid(req) {
  const map = errorMap(req);
  const first = Object.values(map)[0];
  if (first) throw new AppError(first, 422);
}

module.exports = { AppError, errorMap, assertValid };
