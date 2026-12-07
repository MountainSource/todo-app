// Eisenhower-style 3x3 matrix (importance x urgency), shared by todo.js and index.html (served as /matrix.js).
//
// Importance is the item's priority, raised to high when its project is high (a step in a high project is high).
// Anything on Today (pulled, or a goal for today; not a goal merely carried over) is urgency now, until it's done, pushed or taken off Today.
// Otherwise urgency comes from the item's `due` date: overdue or due today = now, due within SOON_WORKDAYS
// working days = soon, anything else (including no due date) = later. A goal's `date` is when it's
// planned, not a deadline, so it doesn't make anything urgent. An `aim` (a soft target; Pull sets one a
// working week out) counts towards urgency too, whichever of due and aim is earlier, but a passed aim
// is never "overdue".
// In the grid: open goals for today or carried over, each project's next step (the first one not waiting
// on someone) plus its high-priority steps, and open loose ends. Only actual work is a card: a step with open
// sub-steps is replaced by them (see projects.js), and a sub-step counts as high when its step is, takes
// the step's due/aim when that's earlier than its own, and is on Today (Now) while its step is. Sub-steps
// are any-order: a pushed one gives way to the next in line. Any step or sub-step you've pulled, whose chase
// date has come, or whose own deadline is within a working week is a card wherever it is in the queue. Left out: anything waiting on someone
// (until its chase date, when it comes back in Now flagged "chase?"),
// a project's later steps and goals planned for later days. Routines due today (or missed and still
// carried over) and not yet ticked are cards too: their importance is the routine's priority, they are always Now
// (they're on Today), and ticking one drops it out of the grid until it's next due.
// Push ("not now, aim for then") moves the aim to the push date, so the item stays in the grid but drops
// to a later column until that date nears; "work on now" skips it until then. pushedDays adds up how far
// its aim has slipped; from STALE_PUSH_DAYS it's flagged as worth chasing or dropping. Pull puts it on Today.
// Cells are numbered 1-8 in the order to work through them. The high-importance, no-near-deadline cell
// ("book a slot") has no number: it gets time booked for it rather than a place in the queue, so "work
// on now" never picks from it. Within a cell, items with a real deadline come first (earliest first: a
// deadline beats any aim, however far it has slipped), then items with neither (oldest first), then items
// with an aim, soonest first (ties in the order the aims were set). So setting aims works as a first pass
// through everything: what's left above the aimed cards still needs one.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schedule'), require('./projects'));
  else root.Matrix = factory(root.Schedule, root.Projects);
})(this, function (Schedule, Projects) {
  const SOON_WORKDAYS = 5; // a working week
  const STALE_PUSH_DAYS = 30; // slipped this far in total: chase it (still wanted?) or drop it
  // What high / normal / low importance mean, shown on the Matrix tab and by `todo.js importance`.
  // High is a checklist; low is a single test; normal is everything else, so it never needs defining.
  const IMPORTANCE_GUIDE = {
    test: 'High if a release, sprint goal or team is stuck until you act, a commitment to a stakeholder is at risk, or your boss or an exec asked for it. Otherwise: would anyone notice if it slipped a month? No → Low. Yes → Normal.',
    high: 'A release, sprint goal or team is blocked until you act; production or a stakeholder commitment is at risk; your boss or an exec asked for it specifically; a personal deadline with real consequences (a bill, a booking, tax).',
    normal: 'The day-to-day delivery work: ticket follow-ups, actions from ceremonies, chasing dependencies, reports and stakeholder updates, 1:1 prep, and anything a colleague is waiting on you for.',
    low: 'Nobody would notice if it slipped a month: tidy-ups, nice-to-haves, tooling tweaks, and most personal projects and purchases unless they have a real deadline.',
  };
  const IMPORTANCE = Schedule.PRIORITIES; // high, normal, low
  const URGENCY = ['now', 'soon', 'later'];
  const CELLS = {
    // High importance with no near deadline (learning, improvement, things your boss wants "at some point")
    // has no number: it isn't in the work order at all, it gets time booked for it instead.
    high: { now: [1, 'Do it now'], soon: [2, 'Next'], later: [null, 'Book a slot for it'] },
    normal: { now: [3, 'Next'], soon: [4, 'Main work'], later: [6, "When there's slack"] },
    low: { now: [5, 'Quick, batch or push back'], soon: [7, 'Batch these'], later: [8, 'Park or delete'] },
  };

  const isWeekend = (d) => [0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay());
  function addWorkdays(date, n) {
    let d = date;
    while (n > 0) { d = Schedule.addDays(d, 1); if (!isWeekend(d)) n--; }
    return d;
  }
  // Next Monday (a week on Monday if today is Monday).
  const nextWeek = (today) => { let d = Schedule.addDays(today, 1); while (new Date(d + 'T00:00:00Z').getUTCDay() !== 1) d = Schedule.addDays(d, 1); return d; };

  // The date urgency counts from: the earlier of the real deadline and the soft aim.
  const urgentBy = (item) => [item.due, item.aim].filter(Boolean).sort()[0];

  // Aim presets for the Aim menu and `--aim`: the end of this week, next week or this month (the last
  // working day), skipping any that would be today or earlier: an aim of today is too strong.
  const weekday = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
  const fridayOf = (d) => Schedule.addDays(d, 5 - (weekday(d) || 7)); // Friday of d's Mon-Sun week
  function lastWorkdayOfMonth(d) {
    const dt = new Date(d + 'T00:00:00Z');
    let last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    while (isWeekend(last)) last = Schedule.addDays(last, -1);
    return last;
  }
  function aimPresets(today) {
    return [
      { key: 'thisweek', label: 'This week', date: fridayOf(today) },
      { key: 'nextweek', label: 'Next week', date: fridayOf(nextWeek(today)) },
      { key: 'thismonth', label: 'This month', date: lastWorkdayOfMonth(today) },
    ].filter((p) => p.date > today);
  }

  function urgencyOf(item, today) {
    // On Today means you've decided to do it now, whatever its dates say. It stays Now until it's done,
    // pushed or taken off Today; its aim is kept, so it drops back to that column if it comes off.
    if (isPulled(item, today)) return 'now';
    if (Projects.chaseDue(item, today)) return 'now'; // waiting, and the day you set to chase it has come
    const by = urgentBy(item);
    if (!by) return 'later';
    if (by <= today) return 'now';
    return by <= addWorkdays(today, SOON_WORKDAYS) ? 'soon' : 'later';
  }

  // What Pull sets: a week out, unless there's already an aim or a deadline sooner than that. A pushed
  // item's aim is just its push date, so pulling it brings the aim back in to a week.
  function aimForPull(item, today) {
    const target = addWorkdays(today, SOON_WORKDAYS);
    const aim = item.pushedUntil && item.pushedUntil > today ? '' : item.aim || '';
    return aim || (item.due && item.due <= target ? '' : target);
  }

  // Pushed and not yet at its push date: still in the grid, but not picked as "work on now".
  const isPushed = (item, today) => !!item.pushedUntil && item.status === 'open' && item.pushedUntil > today;
  // Slipped a month or more in total and not currently waiting out a push: time to chase it or drop it.
  const isStale = (item, today) => (item.pushedDays || 0) >= STALE_PUSH_DAYS && !isPushed(item, today);
  // On Today: a goal for today, or anything pulled (today or earlier) and not yet done. A goal carried over
  // from an earlier day doesn't count unless you pulled it. A pushed card is off Today until its push date.
  const isPulled = (item, today) => item.status === 'open' && !isPushed(item, today)
    && (item.list === 'daily' && item.date === today || !!item.plan && item.plan <= today);

  // Shows wherever it sits in its project's queue, not only when it's the next step: you pulled it onto
  // Today, its chase date has come, or its own deadline is within a working week (or passed). A deadline
  // or chase date hidden behind earlier steps would be missed. A step's deadline doesn't surface all its
  // sub-steps: only an item's own does.
  const surfaces = (item, today) => item.status === 'open' && (isPulled(item, today) || Projects.chaseDue(item, today)
    || (!!item.due && item.due <= addWorkdays(today, SOON_WORKDAYS)));

  // The item's own priority, raised to high when its project is high. Only a high project lifts: normal is
  // every project's default (and what a loose follow-up's "project" reports), so lifting to it would stop
  // a low step or loose end ever being low.
  // A sub-step is lifted the same way by a high parent step.
  function importanceOf(item, projectPriority, parent) {
    return projectPriority === 'high' || (parent && Schedule.priorityOf(parent) === 'high') ? 'high' : Schedule.priorityOf(item);
  }

  // A sub-step counts its parent's due and aim too (whichever is earlier), so a deadline or aim on the step
  // carries to its sub-steps. Computed, never stored.
  const earliest = (a, b) => [a, b].filter(Boolean).sort()[0];
  function effective(item, parent) {
    if (!parent) return item;
    return { ...item, due: earliest(item.due, parent.due), aim: earliest(item.aim, parent.aim) };
  }

  // data: { items, projects } as in todo.json. Returns the 9 cells (grid order and work order), the
  // first thing to work on, and counts of what was left out.
  function build(data, today) {
    const entries = [];
    const left = { waiting: 0, laterSteps: 0 };
    for (const i of data.items) {
      if (i.list === 'daily' && i.status === 'open' && i.date <= today) entries.push({ item: i, importance: Schedule.priorityOf(i) });
    }
    for (const g of Projects.group(data.items.filter((i) => i.list === 'followups'), data.projects, today)) {
      for (const i of g.open) {
        if (Projects.isWaiting(i, today)) { left.waiting++; continue; }
        const parent = g.up.get(i.id);
        // A project's cards: its next step, its high-priority steps, and anything that surfaces on its own.
        const card = !g.key || i === g.next || Schedule.priorityOf(i) === 'high' || surfaces(i, today);
        if (!card) { left.laterSteps++; continue; }
        entries.push({ item: i, group: g, parent, importance: importanceOf(i, g.key ? g.priority : '', parent) });
      }
    }
    // Routines: due today, or a missed occurrence still carried over, and not ticked today.
    const doneToday = new Set((data.routineLog || {})[today] || []);
    for (const r of data.routines || []) {
      if (doneToday.has(r.id)) continue;
      const missed = Schedule.isDue(r, today) ? null : Schedule.missedSince(r, today, data.routineLog || {});
      if (!Schedule.isDue(r, today) && !missed) continue;
      const item = { id: r.id, title: r.title, list: 'routine', status: 'open', priority: Schedule.priorityOf(r), created: r.created };
      entries.push({ item, routine: r, missed, importance: Schedule.priorityOf(r) });
    }
    const grid = [];
    for (const importance of IMPORTANCE) {
      for (const urgency of URGENCY) {
        const [n, action] = CELLS[importance][urgency];
        // score 6 (high, now) down to 2 (low, later); cells on the same diagonal share a band
        const score = 6 - IMPORTANCE.indexOf(importance) - URGENCY.indexOf(urgency);
        // order: position when the grid is stacked into one column (the slot cell goes last)
        grid.push({ n, slot: n === null, order: n ?? 9, action, importance, urgency, score, entries: [] });
      }
    }
    for (const e of entries) {
      if (e.routine) { // always Now: it's on Today, no deadline or aim, can't be pushed or chased
        Object.assign(e, { due: '', aim: '', inherited: false, pulled: true, pulledVia: null, urgency: 'now', overdue: false, aimPassed: false, pushed: false, stale: false, chase: false });
        grid.find((c) => c.importance === e.importance && c.urgency === 'now').entries.push(e);
        continue;
      }
      const eff = effective(e.item, e.parent);
      e.due = eff.due || '';
      e.aim = eff.aim || '';
      e.inherited = !!e.parent && (e.due !== (e.item.due || '') || e.aim !== (e.item.aim || '')); // dates from the parent step
      // A step on Today puts its sub-step cards on Today too (pulledVia: the step, which "off Today" unpulls).
      e.pulled = isPulled(e.item, today) || (!!e.parent && isPulled(e.parent, today));
      e.pulledVia = e.pulled && !isPulled(e.item, today) ? e.parent : null;
      e.urgency = e.pulled ? 'now' : urgencyOf(eff, today);
      e.overdue = !!e.due && e.due < today;
      e.aimPassed = !!e.aim && e.aim < today;
      e.pushed = isPushed(e.item, today);
      e.stale = isStale(e.item, today);
      e.chase = Projects.chaseDue(e.item, today);
      grid.find((c) => c.importance === e.importance && c.urgency === e.urgency).entries.push(e);
    }
    // Within a cell: real deadlines first (earliest first, whatever aims they also have), then cards with
    // neither (still need an aim), then aimed cards, soonest aim first. A deadline beats any aim, however
    // far the aim has slipped. A card back to be chased sorts with the deadlines, by its chase date.
    const hard = (e) => e.due || (e.chase ? e.item.chase : '');
    const rank = (e) => (hard(e) ? 0 : e.aim ? 2 : 1);
    const aimSet = (e) => e.item.aimSet || (e.parent && e.parent.aimSet) || '';
    for (const c of grid) {
      c.entries.sort((a, b) => rank(a) - rank(b)
        || hard(a).localeCompare(hard(b))
        || a.aim.localeCompare(b.aim) || aimSet(a).localeCompare(aimSet(b))
        || a.item.created.localeCompare(b.item.created));
    }
    const ordered = [...grid].sort((a, b) => a.order - b.order);
    // Work on now: the top card of the lowest-numbered cell, skipping anything you've pushed.
    let now = null;
    for (const c of ordered) {
      const e = !c.slot && c.entries.find((x) => !x.pushed);
      if (e) { now = { cell: c, entry: e }; break; }
    }
    return { grid, ordered, slot: grid.find((c) => c.slot), now, left, total: entries.length,
      noAim: entries.filter((e) => !e.routine && !e.aim && !e.due).length, stale: entries.filter((e) => e.stale).length,
      chase: entries.filter((e) => e.chase).length };
  }

  return { SOON_WORKDAYS, IMPORTANCE_GUIDE, IMPORTANCE, URGENCY, urgencyOf, urgentBy, aimForPull, aimPresets, importanceOf, effective, addWorkdays, nextWeek, isPushed, isStale, isPulled, surfaces, STALE_PUSH_DAYS, build };
});
