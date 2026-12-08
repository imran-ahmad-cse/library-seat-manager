'use strict';
// SQL fragments deciding which notices a user may see (published, not expired, audience match).
// visible(alias) uses the placeholders listed by visibleParams(user, now), in the same order.
function visible(a) {
  return `(${a}.is_deleted = 0 AND ${a}.publish_at <= ? AND (${a}.expires_at IS NULL OR ${a}.expires_at > ?) AND (
    ${a}.audience = 'all'
    OR (${a}.audience = 'role' AND ${a}.audience_value = ?)
    OR (${a}.audience = 'selected' AND EXISTS (SELECT 1 FROM notice_targets t WHERE t.notice_id = ${a}.id AND t.user_id = ?))
    OR (${a}.audience = 'overdue' AND EXISTS (SELECT 1 FROM fee_invoices i WHERE i.user_id = ? AND i.status = 'overdue'))
    OR (${a}.audience = 'zone' AND EXISTS (SELECT 1 FROM bookings b JOIN seats s ON s.id = b.seat_id
          WHERE b.user_id = ? AND s.zone_id = CAST(${a}.audience_value AS UNSIGNED) AND b.start_time >= ?))
  ))`;
}
function visibleParams(u, now, monthAgo) {
  const back = monthAgo || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10) + ' 00:00:00';
  return [now, now, u.role, u.id, u.id, u.id, back];
}
module.exports = { visible, visibleParams };
