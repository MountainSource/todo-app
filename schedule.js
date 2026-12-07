// Priorities and repeat schedules, shared by store.js (CLI/server) and index.html (served as /schedule.js).
//
// Routine repeat (absent = every day, which is how routines started out):
//   { every: 'week', days: [1, 4] }        Mon + Thu (0 = Sun .. 6 = Sat)
//   { every: 'month', day: 7 }             7th; 29-31 fall back to the month's last day
//   { every: 'days', n: 14, from: date }   every 14 days counting from `from`
//   `from` (YYYY-MM-DD) is optional on week/month: nothing is due before it.
// Dates are local calendar dates as YYYY-MM-DD; maths is done in UTC so DST never shifts a day.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Schedule = factory();
})(this, function () {
  const PRIORITIES = ['high', 'normal', 'low'];
  const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  const priorityOf = (x) => (PRIORITIES.includes(x && x.priority) ? x.priority : 'normal');
  // Sort key: high first, low last; Array.sort is stable so existing order is kept within a level.
  const byPriority = (a, b) => PRIORITIES.indexOf(priorityOf(a)) - PRIORITIES.indexOf(priorityOf(b));

  const parse = (d) => new Date(d + 'T00:00:00Z');
  const fmt = (dt) => dt.toISOString().slice(0, 10);
  const addDays = (d, n) => { const dt = parse(d); dt.setUTCDate(dt.getUTCDate() + n); return fmt(dt); };
  const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);

  // Accepts loose input from the CLI or page and returns a stored repeat object, or null for every day.
  // `today` anchors an "every N days" repeat that has no `from`.
  function normalizeRepeat(input, today) {
    if (!input || input === 'day' || input.every === 'day') return null;
    const every = input.every;
    const from = input.from === undefined || input.from === '' ? undefined : String(input.from);
    if (from !== undefined && !DATE.test(from)) throw new Error(`from must be YYYY-MM-DD, got "${from}"`);
    if (every === 'week') {
      const raw = Array.isArray(input.days) ? input.days : String(input.days || '').split(/[\s,]+/).filter(Boolean);
      const days = [...new Set(raw.map((d) => {
        const n = /^\d$/.test(String(d)) ? Number(d) : DAY_NAMES.indexOf(String(d).slice(0, 3).toLowerCase());
        if (!(n >= 0 && n <= 6)) throw new Error(`unknown weekday "${d}" (use mon,tue,... or 0-6)`);
        return n;
      }))].sort();
      if (!days.length) throw new Error('weekly repeat needs at least one weekday');
      return from ? { every, days, from } : { every, days };
    }
    if (every === 'month') {
      const day = Number(input.day);
      if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('monthly repeat needs a day of the month, 1-31');
      return from ? { every, day, from } : { every, day };
    }
    if (every === 'days') {
      const n = Number(input.n);
      if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error('"every N days" needs N between 1 and 365');
      return { every, n, from: from || today };
    }
    throw new Error(`unknown repeat "${every}" (use day, week, month or days)`);
  }

  function isDue(routine, date) {
    const r = routine.repeat;
    if (!r) return true;
    if (r.from && date < r.from) return false;
    const dt = parse(date);
    if (r.every === 'week') return r.days.includes(dt.getUTCDay());
    if (r.every === 'month') {
      const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
      return dt.getUTCDate() === Math.min(r.day, last);
    }
    if (r.every === 'days') { const n = diffDays(r.from, date); return n >= 0 && n % r.n === 0; }
    return false;
  }

  // First due date on or after `date` (within a year), or null.
  function nextDue(routine, date) {
    for (let i = 0; i <= 366; i++) { const d = addDays(date, i); if (isDue(routine, d)) return d; }
    return null;
  }

  // A non-daily occurrence that was missed carries over (like an open dated goal) until it is ticked
  // or the next occurrence arrives. Ticking it logs it under today. Returns the missed date or null.
  function missedSince(routine, today, routineLog) {
    if (!routine.repeat || isDue(routine, today)) return null;
    const created = new Date(routine.created).toLocaleDateString('en-CA');
    for (let i = 1; i <= 366; i++) {
      const d = addDays(today, -i);
      if (d < created) return null;
      if ((routineLog[d] || []).includes(routine.id)) return null;
      if (isDue(routine, d)) return d;
    }
    return null;
  }

  const ordinal = (n) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
  function describe(routine) {
    const r = routine.repeat;
    if (!r) return 'Every day';
    if (r.every === 'week') {
      const key = r.days.join('');
      if (key === '12345') return 'Weekdays';
      if (key === '0123456') return 'Every day';
      return 'Weekly · ' + r.days.map((d) => DAY_NAMES[d][0].toUpperCase() + DAY_NAMES[d].slice(1)).join(', ');
    }
    if (r.every === 'month') return `Monthly · ${ordinal(r.day)}`;
    if (r.every === 'days') return r.n === 1 ? 'Every day' : `Every ${r.n} days`;
    return '';
  }

  return { PRIORITIES, DAY_NAMES, priorityOf, byPriority, normalizeRepeat, isDue, nextDue, missedSince, describe, addDays };
});
