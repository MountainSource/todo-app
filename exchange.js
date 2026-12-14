// Moving the list out to Claude and back in.
//
//   exportForClaude(data, today)        a trimmed copy of the open list, with instructions for Claude built in
//   parseImport(text)                   reads what Claude gave back (pasted text or a file), fences and all
//   planImport(current, imported, opts) works out the edits that turn the current list into Claude's version,
//                                       as the same requests the page makes, plus a summary to preview
//   diffLists(from, to)                 what restoring an earlier version would change, for its preview
//
// Edits from an import are ordinary requests (add, edit, tick, delete), so they merge with anything changed
// on another device in the meantime, and the app's own rules (chase dates, sub-steps) still apply.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schedule'), require('./matrix'));
  else root.Exchange = factory(root.Schedule, root.Matrix);
})(typeof self !== 'undefined' ? self : this, function (Schedule, Matrix) {
  const FORMAT = 'todo-export/1';
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const PRIORITIES = ['high', 'normal', 'low'];
  // New work of these types starts as Low: nobody notices if a purchase or a personal project slips a month.
  const LOW_TYPES = ['Purchase', 'Personal Project'];
  const defaultPriority = (type, lowTypes = LOW_TYPES) => (lowTypes.includes(type) ? 'low' : 'normal');

  // Export field -> field in todo.json. Every field is always written ("" when empty) so that on the way back
  // a missing field means "leave it" and "" means "clear it".
  const FIELDS = [
    ['title', 'title'], ['type', 'type'], ['importance', 'priority'], ['due', 'due'], ['aim', 'aim'],
    ['project', 'project'], ['waitingOn', 'waiting'], ['chase', 'chase'], ['link', 'link'], ['notes', 'notes'],
    ['parent', 'parent'], ['checklist', 'checklist'], ['status', 'status'],
  ];
  const DATE_KEYS = ['due', 'aim', 'chase'];
  const LABEL = { title: 'title', type: 'type', priority: 'importance', due: 'due', aim: 'aim', project: 'project', waiting: 'waiting on', chase: 'chase', link: 'link', notes: 'notes', parent: 'sub-step of', checklist: 'checklist', status: 'status', repeat: 'repeats' };
  const DAY_NAMES = Schedule.DAY_NAMES;

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
  const short = (t) => { t = str(t); return t.length > 60 ? t.slice(0, 59) + '…' : t; };
  const pretty = (d) => (DATE.test(d) ? new Date(d + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : d);
  const show = (key, v) => {
    if (key === 'checklist') return `${(v || []).length} line${(v || []).length === 1 ? '' : 's'}`;
    if (key === 'repeat') return Schedule.describe({ repeat: v || undefined });
    if (key === 'notes') return v ? `"${short(v)}"` : 'none';
    const s = str(v);
    if (!s) return 'none';
    return DATE_KEYS.includes(key) ? pretty(s) : s;
  };
  const sameChecklist = (a, b) => JSON.stringify((a || []).map((c) => [c.text, !!c.done])) === JSON.stringify((b || []).map((c) => [c.text, !!c.done]));

  function repeatOut(r) {
    if (!r) return { every: 'day' };
    const out = { ...r };
    if (r.every === 'week') out.days = r.days.map((d) => DAY_NAMES[d]);
    return out;
  }

  const ABOUT = [
    'This is a to-do list exported from my to-do app. Help me reorganise it, then give me back the WHOLE file in exactly this format (one JSON object, same field names), so the app can import it.',
    'Rules for the file you give back:',
    '- Keep every task\'s "id" exactly as it is. A task I should no longer see: set "status": "done" if it is finished, or add "delete": true to remove it. A task you leave out is left unchanged, not deleted.',
    '- New tasks: leave "id" out, or give a made-up one such as "new-1" so other new tasks can name it in "parent".',
    '- "importance": high, normal or low (see importanceGuide).__LOW__',
    '- "type": one of the values in "types".',
    '- "due" is a real deadline; "aim" is my own soft target date. Both YYYY-MM-DD or "". Urgency comes from these: due or aimed today or earlier = now, within a week = soon.',
    '- "waitingOn": who I am waiting for (or ""); "chase": the date to chase them (YYYY-MM-DD).',
    '- "project": a name to group related tasks. "parent": the id of a task this is a sub-step of (one level only; a task with sub-steps cannot itself be a sub-step).',
    '- "checklist": [{ "text": "...", "done": false }].',
    '- "routines" repeat on a schedule. "repeat" is {"every":"day"}, {"every":"week","days":["mon","thu"]}, {"every":"month","day":15} or {"every":"days","n":10,"from":"YYYY-MM-DD"}. Same id/delete rules as tasks.',
    '- "recentlyDone" is for context only and is ignored on import.',
  ].join('\n');

  // The open list, trimmed to what's worth reasoning about: open tasks, routines, the last fortnight's finished work.
  function exportForClaude(data, today) {
    const items = (data.items || []).filter((i) => i.list !== 'daily');
    const open = items.filter((i) => i.status !== 'done');
    const since = Schedule.addDays(today, -14);
    const tasks = open.map((i) => {
      const t = { id: i.id };
      for (const [out, key] of FIELDS) t[out] = key === 'checklist' ? (i.checklist || []).map((c) => ({ text: c.text, done: !!c.done })) : str(i[key]) || (key === 'status' ? 'open' : '');
      if (i.pushedDays) t.slippedDays = i.pushedDays;
      return t;
    });
    const routines = (data.routines || []).map((r) => ({ id: r.id, title: r.title, importance: r.priority || 'normal', repeat: repeatOut(r.repeat) }));
    const recentlyDone = items.filter((i) => i.status === 'done' && i.completed && i.completed.slice(0, 10) >= since)
      .sort((a, b) => b.completed.localeCompare(a.completed))
      .map((i) => ({ title: i.title, type: i.type, project: i.project || '', completed: i.completed.slice(0, 10) }));
    const guide = data.importanceGuide || Matrix.IMPORTANCE_GUIDE || {};
    const lowTypes = data.lowTypes || LOW_TYPES;
    return {
      format: FORMAT,
      about: ABOUT.replace('__LOW__', lowTypes.length ? ` New ${lowTypes.join(' and ')} tasks default to low.` : ''),
      exported: today,
      types: data.types || ['Jira', 'Action', 'People', 'Improvement', 'Learning', 'Personal Project', 'Purchase', 'Other'],
      importanceGuide: { test: guide.test, high: guide.high, normal: guide.normal, low: guide.low },
      tasks,
      routines,
      recentlyDone,
    };
  }

  // Claude's reply as pasted: may be wrapped in ``` fences or have a sentence either side.
  function parseImport(text) {
    text = String(text || '').trim();
    if (!text) throw new Error('Nothing to import: paste Claude\'s reply or choose the file.');
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced) text = fenced[1];
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b < a) throw new Error('Could not find the list in that: it should be one JSON object starting with {.');
    let obj;
    try { obj = JSON.parse(text.slice(a, b + 1)); }
    catch (e) { throw new Error(`That isn't valid JSON (${e.message}). Ask Claude to give back the whole file as JSON only.`); }
    if (!Array.isArray(obj.tasks)) {
      if (Array.isArray(obj.items)) throw new Error('This is a whole todo.json, not an export. To go back to an earlier version, use History.');
      throw new Error('There is no "tasks" list in that. Ask Claude to keep the format of the export.');
    }
    if (obj.routines !== undefined && !Array.isArray(obj.routines)) throw new Error('"routines" should be a list.');
    return obj;
  }

  const truthy = (v) => v === true || v === 'true' || v === 1;

  // opts: { today, newId, route (TodoStore.route, for a dry run), types }
  // Returns { ops, summary } where ops are { method, path, body, what } and summary lists what each does.
  function planImport(current, imported, opts) {
    const today = opts.today;
    const newId = opts.newId;
    const types = opts.types || current.types || ['Jira', 'Action', 'People', 'Improvement', 'Learning', 'Personal Project', 'Purchase', 'Other'];
    const lowTypes = opts.lowTypes || LOW_TYPES;
    const fallbackType = types.includes(opts.defaultType) ? opts.defaultType : types.includes('Other') ? 'Other' : types[0];
    const summary = { added: [], changed: [], ticked: [], reopened: [], deleted: [], routinesAdded: [], routinesChanged: [], routinesDeleted: [], warnings: [], untouched: 0 };
    const items = current.items || [];
    const byId = new Map(items.map((i) => [i.id, i]));
    const routinesById = new Map((current.routines || []).map((r) => [r.id, r]));
    const idMap = new Map(); // made-up id in the import -> real id
    const mentioned = new Set();

    const warn = (t, msg) => summary.warnings.push(`"${short(t.title || t.id || '?')}": ${msg}`);
    const priorityOf = (t) => {
      const p = str(t.importance !== undefined ? t.importance : t.priority).toLowerCase();
      if (!p) return undefined;
      if (PRIORITIES.includes(p)) return p;
      warn(t, `importance "${p}" isn't high, normal or low, so it was ignored`);
      return undefined;
    };
    // The import's value for a todo.json key, or undefined if the import doesn't say (or says something invalid).
    function value(t, key) {
      const out = FIELDS.find(([, k]) => k === key)[0];
      let v;
      if (key === 'priority') return priorityOf(t);
      if (key === 'waiting') v = t.waitingOn !== undefined ? t.waitingOn : t.waiting;
      else v = t[out];
      if (v === undefined || v === null && key !== 'parent') return undefined;
      if (key === 'checklist') {
        if (!Array.isArray(v)) { warn(t, 'checklist should be a list, so it was ignored'); return undefined; }
        return v.map((c) => (typeof c === 'string' ? { text: c.trim(), done: false } : { text: str(c && c.text), done: !!(c && c.done) })).filter((c) => c.text);
      }
      v = str(v);
      if (DATE_KEYS.includes(key) && v && !(DATE.test(v) && v >= '2000')) { warn(t, `${LABEL[key]} "${v}" isn't a YYYY-MM-DD date, so it was ignored`); return undefined; }
      if (key === 'type' && !types.includes(v)) { if (v) warn(t, `type "${v}" isn't one of the app's types, so it was ignored`); return undefined; }
      if (key === 'status') { v = v.toLowerCase(); if (v !== 'open' && v !== 'done') { warn(t, `status "${v}" should be open or done`); return undefined; } }
      if (key === 'title' && !v) { warn(t, 'title was empty, so it was ignored'); return undefined; }
      return v;
    }

    const adds = [], adds2 = [], patches = [], deletes = [];
    const tasks = imported.tasks.filter((t) => t && typeof t === 'object');

    // First pass: give every new task its real id, so sub-steps can point at new parents.
    for (const t of tasks) {
      const id = str(t.id);
      if (id && byId.has(id)) continue;
      if (truthy(t.delete)) continue;
      const real = newId();
      if (id) idMap.set(id, real);
      t.__id = real;
    }
    const resolveParent = (t, p) => {
      if (!p) return '';
      if (idMap.has(p)) return idMap.get(p);
      if (byId.has(p) && byId.get(p).list !== 'daily') return p;
      warn(t, `parent "${p}" isn't a task in the list, so it isn't a sub-step`);
      return undefined;
    };

    for (const t of tasks) {
      const id = str(t.id);
      const existing = id ? byId.get(id) : null;
      if (existing) mentioned.add(id);
      if (truthy(t.delete)) {
        if (existing) deletes.push({ method: 'DELETE', path: `/api/todos/${id}`, what: `Delete "${short(existing.title)}"`, rec: ['deleted', existing.title] });
        else if (id) warn(t, 'marked to delete, but there is no task with that id');
        continue;
      }
      if (!existing) {
        const title = value(t, 'title');
        if (!title) { warn(t, 'a new task needs a title, so it was skipped'); continue; }
        if (value(t, 'status') === 'done') { summary.warnings.push(`"${short(title)}": new but already done, so it wasn't added`); continue; }
        const type = value(t, 'type') || fallbackType;
        const body = { id: t.__id, list: 'followups', title, type, priority: value(t, 'priority') || defaultPriority(type, lowTypes) };
        for (const key of ['due', 'aim', 'project', 'waiting', 'chase', 'link', 'notes']) { const v = value(t, key); if (v) body[key] = v; }
        const cl = value(t, 'checklist'); if (cl && cl.length) body.checklist = cl;
        const p = value(t, 'parent');
        const parent = p !== undefined ? resolveParent(t, p) : '';
        if (parent) body.parent = parent;
        const detail = [type, body.priority !== 'normal' ? `${body.priority} importance` : '', body.due ? `due ${pretty(body.due)}` : '', body.aim ? `aim ${pretty(body.aim)}` : '', body.parent ? 'sub-step' : ''].filter(Boolean).join(', ');
        (parent && idMap.has(str(p)) ? adds2 : adds).push({ method: 'POST', path: '/api/todos', body, what: `Add "${short(title)}"`, rec: ['added', title, detail] });
        continue;
      }
      if (existing.list === 'daily') continue; // goals aren't exported; nothing to change
      const patch = {}, changes = [];
      for (const [, key] of FIELDS) {
        let v = value(t, key);
        if (v === undefined) continue;
        if (key === 'parent') { v = resolveParent(t, v); if (v === undefined) continue; }
        if (key === 'checklist') { if (!sameChecklist(v, existing.checklist)) { patch.checklist = v; changes.push(`checklist → ${show(key, v)}`); } continue; }
        const was = key === 'status' ? existing.status || 'open' : key === 'priority' ? existing.priority || 'normal' : str(existing[key]);
        if (v === was) continue;
        patch[key] = v;
        if (key !== 'status') changes.push(key === 'parent' ? (v ? 'made a sub-step' : 'no longer a sub-step') : `${LABEL[key]} ${show(key, was)} → ${show(key, v)}`);
      }
      if (!Object.keys(patch).length) continue;
      if (patch.status === 'done') patch.children = true; // ticking a task with open sub-steps ticks those too
      const rec = patch.status === 'done' ? ['ticked', existing.title, changes.join('; ')]
        : patch.status === 'open' ? ['reopened', existing.title, changes.join('; ')]
        : ['changed', existing.title, changes.join('; ')];
      if (patch.status && changes.length) rec[2] = changes.join('; ');
      patches.push({ method: 'PATCH', path: `/api/todos/${id}`, body: patch, what: `Change "${short(existing.title)}"`, rec });
    }
    summary.untouched = items.filter((i) => i.list !== 'daily' && i.status !== 'done' && !mentioned.has(i.id)).length;

    // Routines
    const rOps = [];
    for (const r of (imported.routines || []).filter((x) => x && typeof x === 'object')) {
      const id = str(r.id);
      const existing = id ? routinesById.get(id) : null;
      if (truthy(r.delete)) {
        if (existing) rOps.push({ method: 'DELETE', path: `/api/routines/${id}`, what: `Remove routine "${short(existing.title)}"`, rec: ['routinesDeleted', existing.title] });
        continue;
      }
      let repeat;
      if (r.repeat !== undefined) {
        try {
          const raw = r.repeat && r.repeat.every === 'day' ? 'day' : r.repeat;
          repeat = Schedule.normalizeRepeat(raw, today);
        } catch (e) { warn(r, `repeat not understood (${e.message}), so it was ignored`); repeat = undefined; }
      }
      const pri = priorityOf(r);
      const title = str(r.title);
      if (!existing) {
        if (!title) { warn(r, 'a new routine needs a title, so it was skipped'); continue; }
        const body = { id: newId(), title, priority: pri || 'normal', repeat: repeat === undefined ? null : repeat };
        rOps.push({ method: 'POST', path: '/api/routines', body, what: `Add routine "${short(title)}"`, rec: ['routinesAdded', title, Schedule.describe({ repeat: body.repeat || undefined })] });
        continue;
      }
      const patch = {}, changes = [];
      if (title && title !== existing.title) { patch.title = title; changes.push(`title → "${short(title)}"`); }
      if (pri && pri !== (existing.priority || 'normal')) { patch.priority = pri; changes.push(`importance ${existing.priority || 'normal'} → ${pri}`); }
      if (repeat !== undefined && JSON.stringify(repeat || null) !== JSON.stringify(existing.repeat || null)) {
        patch.repeat = repeat || 'day';
        changes.push(`repeats ${show('repeat', existing.repeat)} → ${show('repeat', repeat)}`);
      }
      if (changes.length) rOps.push({ method: 'PATCH', path: `/api/routines/${id}`, body: patch, what: `Change routine "${short(existing.title)}"`, rec: ['routinesChanged', existing.title, changes.join('; ')] });
    }

    // Order: new parents before their new sub-steps, then edits, then deletions.
    let ops = [...adds, ...adds2, ...patches, ...deletes, ...rOps];

    // Dry run against a copy with the app's own rules, so anything they'd refuse is dropped here, with a
    // reason, instead of failing the whole import.
    if (opts.route) {
      const data = clone(current);
      const kept = [];
      for (const op of ops) {
        const draft = clone(data);
        try { opts.route(draft, op.method, op.path, clone(op.body || {})); Object.assign(data, draft); kept.push(op); }
        catch (e) { summary.warnings.push(`${op.what}: ${e.message}. Skipped.`); }
      }
      ops = kept;
    }
    for (const op of ops) {
      const [kind, title, detail] = op.rec;
      summary[kind].push({ title, detail: detail || '' });
      delete op.rec;
    }
    return { ops, summary, count: ops.length };
  }

  // What going from one list to another would change: for the preview before restoring a version.
  function diffLists(from, to) {
    const out = { added: [], removed: [], changed: [], ticked: [], reopened: [], routinesAdded: [], routinesRemoved: [], routinesChanged: [] };
    const label = (i) => (i.list === 'daily' ? `Goal: ${i.title}` : i.title);
    const a = new Map((from.items || []).map((i) => [i.id, i]));
    const b = new Map((to.items || []).map((i) => [i.id, i]));
    for (const [id, i] of b) if (!a.has(id)) out.added.push({ title: label(i), detail: i.status === 'done' ? 'done' : '' });
    for (const [id, i] of a) if (!b.has(id)) out.removed.push({ title: label(i), detail: i.status === 'done' ? 'done' : '' });
    for (const [id, x] of a) {
      const y = b.get(id);
      if (!y) continue;
      const changes = [];
      for (const key of ['title', 'type', 'priority', 'due', 'aim', 'project', 'waiting', 'chase', 'link', 'notes', 'parent']) {
        const was = key === 'priority' ? x.priority || 'normal' : str(x[key]);
        const now = key === 'priority' ? y.priority || 'normal' : str(y[key]);
        if (was !== now) changes.push(key === 'parent' ? (now ? 'made a sub-step' : 'no longer a sub-step') : `${LABEL[key]} ${show(key, was)} → ${show(key, now)}`);
      }
      if (!sameChecklist(x.checklist, y.checklist)) changes.push(`checklist ${show('checklist', x.checklist)} → ${show('checklist', y.checklist)}`);
      const s1 = x.status || 'open', s2 = y.status || 'open';
      const rec = { title: label(y), detail: changes.join('; ') };
      if (s1 !== s2) (s2 === 'done' ? out.ticked : out.reopened).push(rec);
      else if (changes.length) out.changed.push(rec);
    }
    const ra = new Map((from.routines || []).map((r) => [r.id, r]));
    const rb = new Map((to.routines || []).map((r) => [r.id, r]));
    for (const [id, r] of rb) if (!ra.has(id)) out.routinesAdded.push({ title: r.title, detail: Schedule.describe(r) });
    for (const [id, r] of ra) if (!rb.has(id)) out.routinesRemoved.push({ title: r.title, detail: '' });
    for (const [id, x] of ra) {
      const y = rb.get(id);
      if (!y) continue;
      const changes = [];
      if (x.title !== y.title) changes.push(`title → "${short(y.title)}"`);
      if ((x.priority || 'normal') !== (y.priority || 'normal')) changes.push(`importance ${x.priority || 'normal'} → ${y.priority || 'normal'}`);
      if (JSON.stringify(x.repeat || null) !== JSON.stringify(y.repeat || null)) changes.push(`repeats ${Schedule.describe(x)} → ${Schedule.describe(y)}`);
      if (changes.length) out.routinesChanged.push({ title: y.title, detail: changes.join('; ') });
    }
    out.total = Object.values(out).reduce((n, v) => n + (Array.isArray(v) ? v.length : 0), 0);
    return out;
  }

  return { FORMAT, LOW_TYPES, defaultPriority, exportForClaude, parseImport, planImport, diffLists };
});
