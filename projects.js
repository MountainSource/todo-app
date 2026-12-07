// Groups follow-ups into projects, shared by todo.js (CLI) and index.html (served as /projects.js).
//
// An item's project is its `project` field when set, otherwise it comes from the title (or link):
//   "Anchor SSO 08: create secrets"        -> "Anchor SSO"   (a numbered series)
//   "IWSUP-7714 Teign Awaab: raise PR"     -> "IWSUP-7714"   (a Jira key in the title, else in the link)
// Anything else is a loose end (key ''). Within a project, steps keep the order they were added in,
// and the next step is the first open one that isn't waiting on someone else. Waiting lasts until the
// item's chase date: from then it needs you again (to chase), so it counts as not waiting.
// Projects are ordered by their own priority (todo.json "projects"), never by their steps', so ticking
// a step doesn't move its project.
//
// Sub-steps (epic -> task -> sub-task): a follow-up with `parent` (an item id) is a sub-step of that item,
// one level only. It belongs to its parent's project whatever its own title says. The work order is the
// steps in order with each parent replaced by its open sub-steps (also in the order added), so the next
// step is the first open sub-step of the first open step. Sub-steps are any-order: Push one and the next
// in line takes over; Pull one and it's on Today (and the Matrix) wherever it is in the queue. A parent with open sub-steps isn't itself work;
// once they're all done it is again ("tick it off?"): parents are only ever ticked by hand. A sub-step whose
// parent has gone is a plain step again.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schedule'));
  else root.Projects = factory(root.Schedule);
})(this, function (Schedule) {
  const SERIES = /^(.+?) (\d{1,3}): /;
  const TICKET = /IWSUP-\d+/;

  // byId: id -> item, so a sub-step can take its parent's project.
  function projectOf(item, byId) {
    const parent = item.parent && byId && byId.get(item.parent);
    if (parent && !parent.parent) return projectOf(parent);
    if (item.project) return item.project;
    const series = item.title.match(SERIES);
    if (series) return series[1];
    const ticket = item.title.match(TICKET) || (item.link || '').match(TICKET);
    return ticket ? ticket[0] : '';
  }

  // "IWSUP-7714" reads better as "IWSUP-7714 Teign Awaab" when a title says what it is.
  function labelFor(key, items) {
    if (!TICKET.test(key)) return key;
    for (const i of items) {
      if (i.title.startsWith(key + ' ') && i.title.includes(':')) return i.title.slice(0, i.title.indexOf(':')).trim();
    }
    return key;
  }

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // The title without the project prefix it repeats, e.g. "Raise PR" or "08 · Create secrets". A sub-step
  // drops a "X:" prefix that its parent's title already says ("IWSUP-8009 App re-sizing: orders ..." under
  // "Staging 01: IWSUP-8009 App re-sizing" -> "Orders ...").
  function stepTitle(item, group) {
    const t = item.title;
    const parent = group && group.up && group.up.get(item.id);
    if (parent) {
      const colon = t.indexOf(':');
      if (colon > 0 && parent.title.includes(t.slice(0, colon).trim())) return cap(t.slice(colon + 1).trim()) || t;
    }
    if (!group || !group.key) return t;
    for (const p of [group.label, group.key]) if (t.startsWith(p + ':')) return cap(t.slice(p.length + 1).trim()) || t;
    const s = t.match(SERIES);
    if (s && s[1] === group.key) return `${s[2]} · ${cap(t.slice(s[0].length))}`;
    return t;
  }

  // Waiting on someone, and not yet at its chase date (no chase date: waiting until the flag is cleared).
  // Without `today` the chase date is ignored.
  const chaseDue = (item, today) => !!item.waiting && !!today && !!item.chase && item.chase <= today && item.status === 'open';
  const isWaiting = (item, today) => !!item.waiting && !chaseDue(item, today);
  // Pushed ("not now, aim for then") and not yet at its push date. Same rule as Matrix.isPushed.
  const isPushed = (item, today) => !!item.pushedUntil && !!today && item.status === 'open' && item.pushedUntil > today;

  // Sub-steps of each parent among items (a sub-step of a sub-step, or of a missing item, is a plain step).
  function nest(items) {
    const byId = new Map(items.map((i) => [i.id, i]));
    const up = new Map(); // child id -> parent item
    const kids = new Map(); // parent id -> its sub-steps, in the order added
    for (const i of items) {
      const p = i.parent && byId.get(i.parent);
      if (!p || p.parent || p === i) continue;
      up.set(i.id, p);
      if (!kids.has(p.id)) kids.set(p.id, []);
      kids.get(p.id).push(i);
    }
    for (const list of kids.values()) list.sort((a, b) => a.created.localeCompare(b.created));
    return { byId, up, kids };
  }

  // items: follow-ups, archived ones included so the done counts stay complete; meta: todo.json "projects".
  // Returns projects with open work by project priority, then oldest next step first; loose ends last.
  //   items  every item in the project, sub-steps included     steps  the top-level steps, in order
  //   kids   parent id -> its sub-steps                        up     sub-step id -> its parent
  //   open   open work in work order: open steps, each parent replaced by its open sub-steps (a parent
  //          whose sub-steps are all done is work again: tick it off)
  //   openSteps  steps with open work (open, or with an open sub-step)   done/total  steps done / all steps
  function group(items, meta = {}, today = '') {
    const { byId, up, kids } = nest(items);
    const byKey = new Map();
    for (const i of items) {
      const k = projectOf(i, byId);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(i);
    }
    const groups = [...byKey].map(([key, all]) => {
      all.sort((a, b) => a.created.localeCompare(b.created));
      if (!key) all.sort(Schedule.byPriority);
      const steps = all.filter((i) => !up.has(i.id));
      const openKids = (i) => (kids.get(i.id) || []).filter((k) => k.status === 'open');
      const open = steps.flatMap((s) => (openKids(s).length ? openKids(s) : s.status === 'open' ? [s] : []));
      const openSteps = steps.filter((s) => s.status === 'open' || openKids(s).length);
      const ticket = all.find((i) => /\/browse\//.test(i.link || ''));
      // Sub-steps can be done in any order, so one you've pushed gives way to the one after it (a pushed
      // top-level step still holds its place: steps are a sequence). If every sub-step is pushed or
      // waiting, the next step is the following step's, and failing that the first pushed one.
      const yields = (i) => isWaiting(i, today) || (up.has(i.id) && isPushed(i, today));
      return {
        key,
        label: key ? labelFor(key, all) : 'Loose ends',
        items: all,
        steps,
        kids,
        up,
        open,
        openSteps,
        done: steps.length - openSteps.length,
        total: steps.length,
        next: open.find((i) => !yields(i)) || open.find((i) => !isWaiting(i, today)) || open[0] || null,
        priority: Schedule.priorityOf(meta[key]),
        waiting: [...new Set(open.filter((i) => isWaiting(i, today)).map((i) => i.waiting))],
        link: ticket ? ticket.link : '',
      };
    });
    // Ordered by the step the next one belongs to, so nesting a new sub-step doesn't move its project.
    const since = (g) => (g.next ? (up.get(g.next.id) || g.next).created : '');
    const rank = (g) => (!g.open.length ? 4 : !g.key ? 3 : Schedule.PRIORITIES.indexOf(g.priority));
    return groups.sort((a, b) => rank(a) - rank(b) || since(a).localeCompare(since(b)));
  }

  // "3/17": sub-steps done of all, or '' for an item without sub-steps.
  function progress(item, kids) {
    const list = kids.get(item.id) || [];
    return list.length ? `${list.filter((k) => k.status === 'done').length}/${list.length}` : '';
  }

  // When an item's sub-steps are of several types (code change, PR, CR, deploy, Jira admin for each of a
  // set of services), how far each kind has got: [{type, label, done, total}] in the order they first
  // appear, else []. The label is what the titles of that type share after "name: " ("Raise PR"), else the type.
  function stages(item, kids) {
    const list = kids.get(item.id) || [];
    const byType = new Map();
    for (const k of list) { if (!byType.has(k.type)) byType.set(k.type, []); byType.get(k.type).push(k); }
    if (byType.size < 2) return [];
    const tail = (k) => (k.title.includes(': ') ? k.title.slice(k.title.indexOf(': ') + 2).replace(/\s*\(.*\)\s*$/, '').trim() : '');
    return [...byType].map(([type, ks]) => {
      const shared = tail(ks[0]) && ks.every((k) => tail(k) === tail(ks[0])) ? cap(tail(ks[0])) : type;
      return { type, label: shared, done: ks.filter((k) => k.status === 'done').length, total: ks.length };
    });
  }

  // "2/5" for a checklist, or ''.
  const checkProgress = (item) => (item.checklist && item.checklist.length ? `${item.checklist.filter((c) => c.done).length}/${item.checklist.length}` : '');

  return { projectOf, stepTitle, group, nest, progress, stages, checkProgress, isWaiting, isPushed, chaseDue };
});
