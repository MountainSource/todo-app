// Browser build of store.js: the same rules for items, routines and projects, but the data lives in a
// private GitHub repo (todo.json) instead of a file next to a Node server.
//
// How syncing works
//   base     the last copy of todo.json we know GitHub has (plus its sha, which is GitHub's version stamp)
//   pending  edits made on this device that GitHub hasn't accepted yet, as the same requests the page makes
//   view     base with pending replayed on top: what the page shows
// A save sends view to GitHub together with the sha it was built from. If another device saved first,
// GitHub refuses (409); we fetch the newer copy, replay our pending edits on top of it, and try again.
// Offline, edits just stay in pending (kept in localStorage) and go up when the connection returns.
//
// Everything below the "shared with store.js" marker is copied from store.js by the build step, so the
// rules can't drift apart from the CLI's.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schedule'), require('./matrix'));
  else root.TodoStore = factory(root.Schedule, root.Matrix);
})(typeof self !== 'undefined' ? self : this, function (Schedule, Matrix) {
  const schedule = Schedule;
  const { addWorkdays } = Matrix;
  const { PRIORITIES } = schedule;

  const CHASE_WORKDAYS = 5; // a waiting item comes back to be chased after a working week
  // The types a brand-new list starts with. A list can have its own (data.settings.types), see resolveSettings.
  const DEFAULT_TYPES = [
    { name: 'Jira', color: '#2f6fdb' }, { name: 'Action', color: '#0e8a8a' }, { name: 'People', color: '#d6457a' },
    { name: 'Improvement', color: '#1d8a5a' }, { name: 'Learning', color: '#7a4fd6' },
    { name: 'Personal Project', color: '#d1541f', low: true }, { name: 'Purchase', color: '#8a6d1d', low: true },
    { name: 'Other', color: '#6b7482' },
  ];
  const TYPES = DEFAULT_TYPES.map((t) => t.name);
  const HEX = /^#[0-9a-f]{6}$/i;
  const GUIDE_KEYS = ['test', 'high', 'normal', 'low'];
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  // Local calendar date, not UTC, so "today" flips at local midnight.
  const today = () => new Date().toLocaleDateString('en-CA');
  const nextWorkday = () => {
    const d = new Date();
    do d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6);
    return d.toLocaleDateString('en-CA');
  };
  const newId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(3)), (b) => b.toString(16).padStart(2, '0')).join('');
  const clone = (x) => JSON.parse(JSON.stringify(x));

  function normalize(data) {
    data = data && typeof data === 'object' ? data : {};
    data.items = data.items || [];
    data.routines = data.routines || [];
    data.routineLog = data.routineLog || {};
    data.projects = data.projects || {};
    for (const i of data.items) {
      i.list = i.list || 'followups';
      if (i.addedBy === 'craig') i.addedBy = 'hugh'; // items from before the app was made yours
    }
    return data;
  }

  // ---- settings: kept inside todo.json (data.settings), so they follow the list, are saved and undone like
  // any other change, and each person's list can have its own task types and importance guide. Anything missing
  // falls back to the built-in defaults, so a list with no settings block behaves exactly as before.
  function resolveSettings(data) {
    const s = data && data.settings && typeof data.settings === 'object' ? data.settings : {};
    const seen = new Set();
    let list = (Array.isArray(s.types) ? s.types : [])
      .map((t) => ({ name: String((t && t.name) || '').trim(), color: HEX.test(t && t.color) ? t.color.toLowerCase() : '#6b7482', low: !!(t && t.low) }))
      .filter((t) => t.name && !seen.has(t.name) && seen.add(t.name));
    const customTypes = list.length > 0;
    if (!customTypes) list = DEFAULT_TYPES.map((t) => ({ low: false, ...t }));
    const names = list.map((t) => t.name);
    const defaultType = names.includes(s.defaultType) ? s.defaultType : names.includes('Other') ? 'Other' : names[0];
    const g = s.importanceGuide && typeof s.importanceGuide === 'object' ? s.importanceGuide : {};
    const importanceGuide = {};
    let customGuide = false;
    for (const k of GUIDE_KEYS) {
      const own = typeof g[k] === 'string' && g[k].trim();
      if (own) customGuide = true;
      importanceGuide[k] = own || Matrix.IMPORTANCE_GUIDE[k];
    }
    return { types: list, names, lowTypes: list.filter((t) => t.low).map((t) => t.name), defaultType, importanceGuide, customTypes, customGuide };
  }

  // PATCH /api/settings { types?: [{ name, color, low, was? }], defaultType?, importanceGuide?: {test,high,normal,low} | null }
  // `was` is the name a type had before, so renaming one carries its tasks across. A type that is no longer in
  // the list hands its tasks to the default type (History can bring them back).
  function patchSettings(data, body) {
    body = body || {};
    const cur = resolveSettings(data);
    const next = { ...(data.settings || {}) };
    if ('types' in body) {
      if (!Array.isArray(body.types) || !body.types.length) throw new Error('keep at least one task type');
      if (body.types.length > 24) throw new Error('24 task types is the most');
      const out = [];
      const lower = new Set();
      for (const t of body.types) {
        const name = String((t && t.name) || '').trim();
        if (!name) throw new Error('every task type needs a name');
        if (name.length > 30) throw new Error(`"${name.slice(0, 30)}…" is too long: keep type names under 30 characters`);
        if (lower.has(name.toLowerCase())) throw new Error(`"${name}" is in the list twice`);
        lower.add(name.toLowerCase());
        out.push({ name, color: HEX.test(t.color) ? t.color.toLowerCase() : '#6b7482', low: !!t.low, was: t.was });
      }
      const names = out.map((t) => t.name);
      const wanted = 'defaultType' in body ? body.defaultType : cur.defaultType;
      const wasDefault = out.find((t) => t.was === wanted);
      const defaultType = names.includes(wanted) ? wanted : wasDefault ? wasDefault.name : names.includes('Other') ? 'Other' : names[0];
      const move = new Map(); // old name -> name it has now
      for (const t of out) if (t.was && cur.names.includes(t.was)) move.set(t.was, t.name);
      for (const old of cur.names) if (!move.has(old) && !names.includes(old)) move.set(old, defaultType);
      for (const i of data.items) if (i.list !== 'daily' && i.type && move.has(i.type)) i.type = move.get(i.type);
      next.types = out.map((t) => (t.low ? { name: t.name, color: t.color, low: true } : { name: t.name, color: t.color }));
      next.defaultType = defaultType;
    } else if ('defaultType' in body) {
      if (!cur.names.includes(body.defaultType)) throw new Error('that is not one of your task types');
      next.defaultType = body.defaultType;
    }
    if ('importanceGuide' in body) {
      if (body.importanceGuide === null) delete next.importanceGuide;
      else {
        const g = {};
        for (const k of GUIDE_KEYS) {
          const v = String((body.importanceGuide || {})[k] || '').trim();
          if (v.length > 1500) throw new Error('keep each importance description under 1500 characters');
          if (v) g[k] = v;
        }
        if (Object.keys(g).length) next.importanceGuide = g; else delete next.importanceGuide;
      }
    }
    data.settings = next;
    return resolveSettings(data);
  }

  // ---- shared with store.js (rules for items, routines, projects) ----
function newItem(fields, settings) {
  const title = String(fields.title || '').trim();
  if (!title) throw new Error('title is required');
  const daily = fields.list === 'daily';
  if (fields.priority !== undefined) checkPriority(fields.priority);
  const item = {
    id: /^[\w-]{1,32}$/.test(fields.id || '') ? fields.id : newId(), // the browser fixes the id up front so a replayed edit keeps it
    list: daily ? 'daily' : 'followups',
    title,
    notes: fields.notes ? String(fields.notes).trim() : '',
    addedBy: fields.addedBy === 'claude' ? 'claude' : 'me',
    status: 'open',
    priority: fields.priority || 'normal',
    created: new Date().toISOString(),
    completed: null,
  };
  if (daily) {
    item.date = DATE.test(fields.date) ? fields.date : today();
  } else {
    item.type = (settings ? settings.names : TYPES).includes(fields.type) ? fields.type : settings ? settings.defaultType : 'Other';
    item.link = fields.link ? String(fields.link).trim() : '';
    for (const key of OPTIONAL) if (fields[key] && String(fields[key]).trim()) item[key] = String(fields[key]).trim();
  }
  for (const key of DATE_FIELDS) if (fields[key] && String(fields[key]).trim()) item[key] = checkDate(key, String(fields[key]).trim());
  if (!daily && fields.checklist) { const c = checklistFrom(fields.checklist); if (c.length) item.checklist = c; }
  if (item.aim) item.aimSet = item.created;
  if (item.waiting && !item.chase) item.chase = addWorkdays(today(), CHASE_WORKDAYS);
  if (!item.waiting) delete item.chase;
  return item;
}

const DATE_FIELDS = ['due', 'aim', 'pushedUntil', 'plan', 'chase'];
const EDITABLE = ['title', 'type', 'link', 'notes', 'status', 'date', 'priority', 'project', 'waiting', ...DATE_FIELDS];
const OPTIONAL = ['project', 'waiting'];

function checkPriority(p) {
  if (!PRIORITIES.includes(p)) throw new Error(`priority must be one of ${PRIORITIES.join(', ')}`);
}

function checkDate(key, d) {
  if (!DATE.test(d) || d < '2000') throw new Error(`${key} must be YYYY-MM-DD, got "${d}"`);
  return d;
}

const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

// pushedDays: how far the aim has slipped in total. Every move of the aim to a later date counts, from the
// old aim (even one that has passed), or from today when there was no aim and it's a push.
function addSlip(item, from, to) {
  const n = daysBetween(from, to);
  if (n > 0) item.pushedDays = (item.pushedDays || 0) + n;
}

// Push: "not now, aim for <until>". Moves the aim there (counting the slip) and marks it pushed.
// It also comes off Today. push: '' just drops the pushed marker and leaves the aim.
function push(item, until) {
  if (!until) { delete item.pushedUntil; return item; }
  checkDate('push', until);
  if (until <= today()) throw new Error('push to a date after today');
  addSlip(item, item.aim || today(), until);
  if (until !== item.aim) item.aimSet = new Date().toISOString();
  item.aim = until;
  item.pushedUntil = until;
  delete item.plan;
  return item;
}

// Adds a new item (newItem fields, plus parent: id) to data and returns it.
function addItem(data, fields) {
  const item = newItem(fields, resolveSettings(data));
  if (fields.parent && String(fields.parent).trim()) setParent(data, item, String(fields.parent).trim());
  data.items.push(item);
  return item;
}

const kidsOf = (data, item) => data.items.filter((i) => i.parent === item.id && i.id !== item.id);
const openKidsOf = (data, item) => kidsOf(data, item).filter((i) => i.status === 'open');

// Makes item a sub-step of parentId ('' makes it a plain step again).
function setParent(data, item, parentId) {
  if (!parentId) { delete item.parent; return item; }
  if (item.list !== 'followups') throw new Error('only follow-ups can be sub-steps');
  const parent = find(data, parentId);
  if (parent.id === item.id) throw new Error("an item can't be its own sub-step");
  if (parent.list !== 'followups') throw new Error(`${parentId} is a goal, not a follow-up`);
  if (parent.parent) throw new Error(`${parentId} is itself a sub-step (of ${parent.parent}); sub-steps go one level deep`);
  if (kidsOf(data, item).length) throw new Error(`${item.id} has sub-steps of its own, so it can't be a sub-step`);
  item.parent = parent.id;
  return item;
}

// Checklist lines from strings or {text, done}; blank lines dropped.
function checklistFrom(list) {
  if (!Array.isArray(list)) throw new Error('checklist must be a list');
  return list.map((c) => (typeof c === 'string' ? { text: c, done: false } : { text: String(c.text || ''), done: !!c.done }))
    .map((c) => ({ ...c, text: c.text.trim() })).filter((c) => c.text);
}

function checkLine(item, n) {
  const line = item.checklist && item.checklist[n];
  if (!line) throw new Error(`no checklist line ${Number(n) + 1} on ${item.id}`);
  return line;
}

// data: todo.json, needed for parent and for the rules about parents (without it they're skipped).
// Patch extras: children: true (with status done) also ticks open sub-steps; checklist ops: checklist (replace),
// checkAdd: text, check: {n, done} (n from 0), checkRemove: n.
function applyPatch(item, patch, data) {
  const wasWaiting = item.waiting || '';
  if ('parent' in patch) {
    if (!data) throw new Error('parent needs the whole list');
    setParent(data, item, String(patch.parent ?? '').trim());
  }
  const openKids = data ? openKidsOf(data, item) : [];
  if (openKids.length) {
    const next = openKids.sort((a, b) => a.created.localeCompare(b.created))[0];
    const what = patch.push ? 'Push' : patch.plan ? 'Pull' : '';
    if (what) throw new Error(`"${item.title}" has ${openKids.length} open sub-step${openKids.length === 1 ? '' : 's'}; ${what.toLowerCase()} one of those instead (next: ${next.id} "${next.title}")`);
    if (patch.status === 'done' && item.status !== 'done') {
      if (!patch.children) throw Object.assign(new Error(`"${item.title}" has ${openKids.length} open sub-step${openKids.length === 1 ? '' : 's'}; tick them first, or tick it with its sub-steps`), { status: 409, openChildren: openKids.length });
      for (const k of openKids) applyPatch(k, { status: 'done' });
    }
  }
  if ('checklist' in patch) {
    const c = patch.checklist ? checklistFrom(patch.checklist) : [];
    if (c.length) item.checklist = c; else delete item.checklist;
  }
  if (patch.checkAdd !== undefined) {
    const text = String(patch.checkAdd).trim();
    if (!text) throw new Error('checklist line is empty');
    item.checklist = [...(item.checklist || []), { text, done: false }];
  }
  if (patch.check) checkLine(item, patch.check.n).done = !!patch.check.done;
  if (patch.checkRemove !== undefined) {
    checkLine(item, patch.checkRemove);
    item.checklist.splice(Number(patch.checkRemove), 1);
    if (!item.checklist.length) delete item.checklist;
  }
  if ('push' in patch) push(item, String(patch.push ?? '').trim());
  for (const key of EDITABLE) {
    if (!(key in patch)) continue;
    if (OPTIONAL.includes(key) && !String(patch[key] ?? '').trim()) { delete item[key]; continue; }
    if (DATE_FIELDS.includes(key)) {
      const d = String(patch[key] ?? '').trim();
      if (key === 'aim' && d !== (item.aim || '')) {
        if (d) item.aimSet = new Date().toISOString(); else delete item.aimSet;
        if (d && item.aim) addSlip(item, item.aim, d);
        if (!('push' in patch) && !('pushedUntil' in patch)) delete item.pushedUntil; // aimed by hand: no longer "pushed"
      }
      if (d) item[key] = checkDate(key, d); else delete item[key];
      continue;
    }
    if (key === 'type' && !(data ? resolveSettings(data).names : TYPES).includes(patch.type)) continue;
    if (key === 'date' && !DATE.test(patch.date)) continue;
    if (key === 'priority') checkPriority(patch.priority);
    if (key === 'status') {
      if (patch.status !== 'open' && patch.status !== 'done') continue;
      item.completed = patch.status === 'done' ? item.completed || new Date().toISOString() : null;
      if (patch.status === 'open') delete item.archived;
    }
    item[key] = typeof patch[key] === 'string' ? patch[key].trim() : patch[key];
  }
  if (!item.title) throw new Error('title cannot be empty');
  // Starting to wait (or waiting on someone new) sets a chase date a working week out, unless the patch
  // gave one (chase: '' means don't bring it back). Not waiting: no chase date.
  if (!item.waiting) delete item.chase;
  else if (item.waiting !== wasWaiting && !('chase' in patch)) item.chase = addWorkdays(today(), CHASE_WORKDAYS);
  return item;
}

function find(data, id) {
  const item = data.items.find((i) => i.id === id);
  if (!item) throw Object.assign(new Error(`no item with id ${id}`), { status: 404 });
  return item;
}

// Deletes an item; its sub-steps stay, as plain steps. Returns how many were un-nested.
function removeItem(data, id) {
  const item = find(data, id);
  const kids = kidsOf(data, item);
  for (const k of kids) delete k.parent;
  data.items = data.items.filter((i) => i.id !== id);
  return kids.length;
}

function findRoutine(data, id) {
  const r = data.routines.find((x) => x.id === id);
  if (!r) throw Object.assign(new Error(`no routine with id ${id}`), { status: 404 });
  return r;
}

// fields: { title, priority?, repeat? }, repeat being anything schedule.normalizeRepeat accepts.
function newRoutine(fields) {
  const title = String(fields.title || '').trim();
  if (!title) throw new Error('title is required');
  const r = { id: /^[\w-]{1,32}$/.test(fields.id || '') ? fields.id : newId(), title, created: new Date().toISOString() };
  return patchRoutine(r, { priority: fields.priority || 'normal', repeat: fields.repeat });
}

// Sets title/priority/repeat where given; a repeat of null or "day" makes it every day again.
function patchRoutine(r, patch) {
  if (typeof patch.title === 'string' && patch.title.trim()) r.title = patch.title.trim();
  if (patch.priority !== undefined) { checkPriority(patch.priority); r.priority = patch.priority; }
  if (patch.repeat !== undefined) {
    const repeat = schedule.normalizeRepeat(patch.repeat, today());
    if (repeat) r.repeat = repeat; else delete r.repeat;
  }
  return r;
}

// Marks a routine done/not done for a date; drops empty days so the log stays small.
function setRoutineDone(data, id, date, done) {
  findRoutine(data, id);
  date = DATE.test(date) ? date : today();
  const log = new Set(data.routineLog[date] || []);
  done ? log.add(id) : log.delete(id);
  if (log.size) data.routineLog[date] = [...log];
  else delete data.routineLog[date];
  return { id, date, done };
}

function removeRoutine(data, id) {
  findRoutine(data, id);
  data.routines = data.routines.filter((r) => r.id !== id);
  for (const d of Object.keys(data.routineLog)) {
    data.routineLog[d] = data.routineLog[d].filter((x) => x !== id);
    if (!data.routineLog[d].length) delete data.routineLog[d];
  }
}

function setProjectPriority(data, key, priority) {
  key = String(key || '').trim();
  if (!key) throw new Error('project is required');
  checkPriority(priority);
  if (priority === 'normal') delete data.projects[key];
  else data.projects[key] = { ...data.projects[key], priority };
  return { key, priority };
}

  // ---- end of shared section ----

  // The same routes server.js exposes, run against `data`. Returns what the server would have sent back.
  function route(data, method, rawPath, body) {
    body = body || {};
    const url = new URL(rawPath, 'http://local');
    const p = url.pathname;
    let m;
    if (p === '/api/data' && method === 'PUT') {
      // Replaces the whole list (restoring an earlier version, or undoing an import). Replayed like any other
      // edit, so it also wins over whatever another device saved in between: that's what restoring means.
      if (!body || !Array.isArray(body.items)) throw new Error('a restore needs a whole todo list');
      const next = normalize(clone(body));
      for (const k of Object.keys(data)) delete data[k];
      Object.assign(data, next);
      return { items: data.items.length, routines: data.routines.length };
    }
    if (p === '/api/settings') {
      if (method === 'GET') return resolveSettings(data);
      if (method === 'PATCH') return patchSettings(data, body);
      throw Object.assign(new Error('method not allowed'), { status: 405 });
    }
    if ((m = p.match(/^\/api\/projects\/(.+)$/)) && method === 'PATCH') {
      return setProjectPriority(data, decodeURIComponent(m[1]), body.priority);
    }
    if ((m = p.match(/^\/api\/routines(?:\/([\w-]+))?$/))) {
      const rid = m[1];
      if (method === 'POST' && !rid) { const r = newRoutine(body); data.routines.push(r); return r; }
      if (method === 'PATCH' && rid) {
        const r = findRoutine(data, rid);
        patchRoutine(r, body);
        if ('done' in body) setRoutineDone(data, rid, body.date, !!body.done);
        return r;
      }
      if (method === 'DELETE' && rid) { removeRoutine(data, rid); return null; }
      throw Object.assign(new Error('method not allowed'), { status: 405 });
    }
    if ((m = p.match(/^\/api\/todos(?:\/([\w-]+))?$/))) {
      const id = m[1];
      if (method === 'POST' && !id) return addItem(data, { addedBy: 'me', ...body });
      if (method === 'PATCH' && id) return applyPatch(find(data, id), body, data);
      if (method === 'DELETE' && id) { removeItem(data, id); return null; }
      if (method === 'DELETE' && !id && url.searchParams.get('status') === 'done') {
        // Archives (hides) done follow-ups rather than deleting them, so they stay in the history tab.
        for (const i of data.items) if (i.list === 'followups' && i.status === 'done') i.archived = true;
        return null;
      }
      throw Object.assign(new Error('method not allowed'), { status: 405 });
    }
    throw Object.assign(new Error('not found'), { status: 404 });
  }

  // Runs ops one at a time on a copy of base. An op that no longer applies (its item was deleted on another
  // device, say) is dropped rather than blocking the rest.
  function replay(base, ops) {
    let data = clone(base);
    const kept = [];
    for (const op of ops) {
      const draft = clone(data); // a failed op can leave its draft half-changed, so each gets a fresh one
      try { route(draft, op.method, op.path, op.body); data = draft; kept.push(op); } catch { /* dropped */ }
    }
    return { data, kept, dropped: ops.length - kept.length };
  }

  const toB64 = (s) => {
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const fromB64 = (b) => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
  const mkErr = (message, extra) => Object.assign(new Error(message), extra);
  const short = (t) => { t = String(t || '').trim(); return t.length > 50 ? t.slice(0, 49) + '…' : t; };

  // A one-line description of an edit, for the commit message, so the repo history (and the app's
  // History list) says what happened rather than "Update todo.json".
  function describeOp(data, method, path, body) {
    body = body || {};
    const p = new URL(path, 'http://local').pathname;
    let m;
    const title = (list, id) => { const x = (data[list] || []).find((i) => i.id === id); return x ? `"${short(x.title)}"` : 'an item'; };
    if ((m = p.match(/^\/api\/todos\/([\w-]+)$/))) {
      const t = title('items', m[1]);
      if (method === 'DELETE') return `Delete ${t}`;
      if (body.status === 'done') return `Tick ${t}`;
      if (body.status === 'open') return `Untick ${t}`;
      return `Edit ${t}`;
    }
    if (p === '/api/todos' && method === 'POST') return `Add "${short(body.title)}"`;
    if ((m = p.match(/^\/api\/routines\/([\w-]+)$/))) {
      const t = title('routines', m[1]);
      if (method === 'DELETE') return `Remove routine ${t}`;
      if ('done' in body) return `${body.done ? 'Tick' : 'Untick'} routine ${t}`;
      return `Edit routine ${t}`;
    }
    if (p === '/api/routines' && method === 'POST') return `Add routine "${short(body.title)}"`;
    if (p.startsWith('/api/projects/')) return `Set project importance`;
    if (p === '/api/data') return 'Restore an earlier version';
    if (p === '/api/settings') return body.types ? 'Change task types' : body.importanceGuide !== undefined ? 'Change importance guide' : 'Change settings';
    return 'Update';
  }

  // Commit message for a batch of edits: their labels, in order, each said once.
  function commitMessage(ops) {
    const labels = [...new Set(ops.map((o) => o.label || 'Update'))];
    const head = labels.slice(0, 3).join('; ');
    return labels.length > 3 ? `${head}; and ${labels.length - 3} more` : head;
  }

  function create(opts = {}) {
    const fetchImpl = opts.fetch || ((...a) => globalThis.fetch(...a));
    const API = opts.api || 'https://api.github.com';
    const debounceMs = opts.debounceMs === undefined ? 800 : opts.debounceMs;
    const KEY_CFG = 'todo.gh';
    const KEY_CACHE = 'todo.cache';

    const storage = opts.storage || (() => {
      try { const s = globalThis.localStorage; s.setItem('todo.probe', '1'); s.removeItem('todo.probe'); return s; }
      catch { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
    })();
    const readJSON = (k) => { try { return JSON.parse(storage.getItem(k)); } catch { return null; } };
    const writeJSON = (k, v) => { try { storage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked: carry on in memory */ } };

    let cfg = readJSON(KEY_CFG); // { owner, repo, token, branch?, path }
    let cache = readJSON(KEY_CACHE) || {};
    if (cfg && cfg.expires === undefined) cfg.expires = '';
    cache.pending = Array.isArray(cache.pending) ? cache.pending : [];
    cache.base = cache.base || null;
    let view = null;          // base + pending, built on first use
    let seq = 0;              // bumped whenever the view changes, so the page's poll sees it
    let syncing = false;
    let lastError = '';
    let notice = '';          // something worth telling the person that isn't a failure (an edit that was skipped)
    let offline = false;
    let timer = null;
    let checkedOnce = false;
    const listeners = new Set();

    const persist = () => writeJSON(KEY_CACHE, { base: cache.base, sha: cache.sha || null, etag: cache.etag || null, pending: cache.pending, tokenExpires: cache.tokenExpires || null });
    // tokenExpires: "YYYY-MM-DD", from GitHub's response header when the browser lets us read it, else as
    // typed in Sync settings.
    const tokenExpires = () => (cfg && (cache.tokenExpires || cfg.expires)) || '';
    const status = () => ({ configured: !!cfg, owner: cfg && cfg.owner, repo: cfg && cfg.repo, pending: cache.pending.length, syncing, offline, error: lastError, notice, tokenExpires: tokenExpires() });
    const emit = () => { for (const f of listeners) { try { f(status()); } catch { /* a listener's problem is its own */ } } };
    const version = () => `v${seq}`; // moves only when what the page would show has changed

    const headers = (c = cfg) => ({ Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json' });
    const fileUrl = (c = cfg) => `${API}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/contents/${(c.path || 'todo.json').split('/').map(encodeURIComponent).join('/')}`;

    // GitHub-Authentication-Token-Expiration: "2027-03-01 09:00:00 UTC" (absent for tokens that never expire,
    // or when the browser isn't allowed to read it).
    function noteExpiry(res) {
      let h = '';
      try { h = res.headers.get('github-authentication-token-expiration') || ''; } catch { /* no headers */ }
      const d = h.match(/^\d{4}-\d{2}-\d{2}/);
      if (d && d[0] !== cache.tokenExpires) { cache.tokenExpires = d[0]; persist(); }
    }

    async function ghError(res) {
      let msg = '';
      try { msg = (await res.json()).message || ''; } catch { /* no body */ }
      if (res.status === 401) return mkErr('GitHub rejected the token (401). It may have expired: create a new one and enter it in Sync settings.', { auth: true });
      if (res.status === 403) return mkErr(`GitHub refused the request (403)${msg ? ': ' + msg : ''}. Check the token has Contents read and write on the data repo.`, { auth: true });
      if (res.status === 404) return mkErr('Not found (404). Check the owner and repo names, that the token covers that repo, and that todo.json exists in it.', { auth: true });
      return mkErr(`GitHub error ${res.status}${msg ? ': ' + msg : ''}`);
    }

    function rebuild() {
      const r = replay(cache.base || normalize({}), cache.pending);
      view = r.data;
      if (r.dropped) {
        cache.pending = r.kept;
        notice = `${r.dropped} change${r.dropped === 1 ? '' : 's'} made on this device no longer applied (the item was changed or removed on another device) and ${r.dropped === 1 ? 'was' : 'were'} skipped.`;
      }
    }

    // Fetch todo.json. conditional: ask GitHub to answer 304 if nothing changed (those don't use up rate limit).
    async function pull(conditional) {
      const h = headers();
      if (conditional && cache.etag && cache.base) h['If-None-Match'] = cache.etag;
      const url = fileUrl() + (cfg.branch ? `?ref=${encodeURIComponent(cfg.branch)}` : '');
      const res = await fetchImpl(url, { headers: h, cache: 'no-store' });
      noteExpiry(res);
      if (res.status === 304) return false;
      if (!res.ok) throw await ghError(res);
      const json = await res.json();
      if (json.encoding !== 'base64') throw mkErr('todo.json is over 1 MB, which the GitHub contents API will not return in full.');
      const changed = !cache.base || json.sha !== cache.sha;
      cache.etag = res.headers.get('ETag');
      if (changed) {
        const text = fromB64(json.content || '');
        let parsed;
        try { parsed = text.trim() ? JSON.parse(text) : {}; } catch (e) { throw mkErr(`todo.json in the data repo is not valid JSON (${e.message}). Fix it on github.com first.`); }
        cache.base = normalize(parsed);
        cache.sha = json.sha;
        const before = view ? JSON.stringify(view) : null;
        rebuild();
        if (JSON.stringify(view) !== before) seq++;
      }
      persist();
      return changed;
    }

    async function put(data, sha, message) {
      const text = JSON.stringify(data, null, 2) + '\n';
      const payload = { message, content: toB64(text) };
      if (sha) payload.sha = sha;
      if (cfg.branch) payload.branch = cfg.branch;
      const body = JSON.stringify(payload);
      const res = await fetchImpl(fileUrl(), {
        method: 'PUT', headers: { ...headers(), 'Content-Type': 'application/json' }, body,
        keepalive: body.length < 60000, // lets the save finish if the phone backgrounds the app mid-request
      });
      if (res.status === 409) return { conflict: true };
      if (res.status === 422) {
        let msg = ''; try { msg = (await res.clone().json()).message || ''; } catch { /* no body */ }
        if (/sha/i.test(msg)) return { conflict: true };
        throw mkErr(`GitHub could not save the file (422): ${msg}`);
      }
      if (!res.ok) throw await ghError(res);
      noteExpiry(res);
      const j = await res.json();
      return { sha: j.content && j.content.sha };
    }

    function note(e) {
      offline = e instanceof TypeError; // fetch rejects with TypeError when there's no network
      lastError = offline ? '' : e.message;
    }

    async function flush() {
      if (syncing || !cfg || !cache.pending.length) return;
      syncing = true; emit();
      let conflicts = 0;
      try {
        while (cache.pending.length) {
          if (!cache.base) await pull(false);
          const ops = cache.pending.slice();
          const { data } = replay(cache.base, ops);
          const res = await put(data, cache.sha, commitMessage(ops));
          if (res.conflict) {
            if (++conflicts > 4) throw mkErr('Could not save: todo.json keeps changing on another device. Try again in a moment.');
            await pull(false); // newer copy from GitHub; its sha changes, and pending is replayed on top
            continue;
          }
          cache.base = data;
          cache.sha = res.sha;
          cache.etag = null; // unknown for our own write; the next poll fetches once and learns it
          cache.pending = cache.pending.filter((o) => !ops.includes(o)); // edits made while saving stay queued
          rebuild(); // same view as before unless something was skipped; the page needn't redraw for its own save
          persist();
        }
        lastError = ''; offline = false;
      } catch (e) {
        note(e);
      } finally {
        syncing = false; emit();
      }
    }

    function scheduleFlush() {
      clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
    }

    async function checkRemote() {
      if (!cfg || syncing) return version();
      try {
        await pull(true);
        lastError = ''; offline = false;
        if (cache.pending.length) scheduleFlush(); // changes left over from an offline spell
      } catch (e) { note(e); }
      emit();
      return version();
    }

    async function ensureLoaded() {
      if (!cfg) throw mkErr('Not connected to GitHub yet.', { setup: true });
      if (view) return;
      if (cache.base) {
        rebuild();
        if (cache.pending.length) scheduleFlush();
      } else {
        await pull(false); // first ever load on this device: needs the network
        lastError = ''; offline = false;
      }
    }

    // Same shape as the page's fetch-based api(): returns what the server would have sent, or throws.
    async function request(method, path, body, label) {
      const p = new URL(path, 'http://local').pathname;
      if (method === 'GET' && p === '/api/version') { await ensureLoaded(); return { version: await checkRemote() }; }
      await ensureLoaded();
      if (method === 'GET' && p === '/api/todos') {
        if (!checkedOnce) { checkedOnce = true; checkRemote(); } // show the cached copy now, catch up in the background
        const settings = resolveSettings(view);
        return { ...clone(view), version: version(), types: settings.names, settings, priorities: PRIORITIES, today: today() };
      }
      notice = '';
      if (method === 'POST') body = { ...(body || {}), id: (body && body.id) || newId() }; // fixed now so a replay keeps the same id
      const draft = clone(view);
      label = label || describeOp(view, method, path, body);
      const result = route(draft, method, path, body); // throws like the server would; nothing is queued then
      view = draft;
      cache.pending.push({ method, path, body, label });
      seq++;
      persist();
      emit();
      scheduleFlush();
      return result === undefined || result === null ? null : clone(result);
    }

    // Several edits as one: all apply or none do (the first that fails is thrown, naming it). They save in one
    // commit labelled `label`. ops: [{ method, path, body, what? }], POST bodies with their ids already fixed.
    async function batch(ops, label) {
      await ensureLoaded();
      notice = '';
      let draft = clone(view);
      const queued = [];
      for (const op of ops) {
        const body = op.method === 'POST' ? { ...(op.body || {}), id: (op.body && op.body.id) || newId() } : op.body;
        try { route(draft, op.method, op.path, body); }
        catch (e) { throw mkErr(`${op.what || describeOp(draft, op.method, op.path, body)}: ${e.message}`); }
        queued.push({ method: op.method, path: op.path, body, label: label || describeOp(view, op.method, op.path, body) });
      }
      view = draft;
      cache.pending.push(...queued);
      seq++;
      persist();
      emit();
      scheduleFlush();
      return queued.length;
    }

    // A copy of the list as this device sees it now (for undo).
    async function snapshot() { await ensureLoaded(); return clone(view); }

    // Saved versions of todo.json, newest first: [{ sha, date, message }]. Each save from the app is one.
    async function history(limit = 40) {
      if (!cfg) throw mkErr('Not connected to GitHub.');
      const q = new URLSearchParams({ path: cfg.path || 'todo.json', per_page: String(limit) });
      if (cfg.branch) q.set('sha', cfg.branch);
      const res = await fetchImpl(`${API}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/commits?${q}`, { headers: headers(), cache: 'no-store' });
      if (!res.ok) throw await ghError(res);
      noteExpiry(res);
      return (await res.json()).map((c) => ({ sha: c.sha, date: (c.commit && (c.commit.committer || c.commit.author) || {}).date || '', message: (c.commit && c.commit.message) || '' }));
    }

    // The list as it was saved in one version (a commit sha from history()).
    async function versionAt(sha) {
      const res = await fetchImpl(`${fileUrl()}?ref=${encodeURIComponent(sha)}`, { headers: headers(), cache: 'no-store' });
      if (!res.ok) throw await ghError(res);
      const json = await res.json();
      if (json.encoding !== 'base64') throw mkErr('That version is over 1 MB, which the GitHub contents API will not return in full.');
      const text = fromB64(json.content || '');
      try { return normalize(text.trim() ? JSON.parse(text) : {}); }
      catch (e) { throw mkErr(`That version of todo.json is not valid JSON (${e.message}).`); }
    }

    // Checks a connection without saving it. Returns { ok, message }.
    async function test(c) {
      try {
        const repo = await fetchImpl(`${API}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`, { headers: headers(c), cache: 'no-store' });
        if (!repo.ok) throw await ghError(repo);
        const info = await repo.json();
        if (info.permissions && info.permissions.push === false) return { ok: false, message: 'Connected, but this token is read-only. It needs Contents: Read and write.' };
        const file = await fetchImpl(fileUrl(c) + (c.branch ? `?ref=${encodeURIComponent(c.branch)}` : ''), { headers: headers(c), cache: 'no-store' });
        if (file.status === 404) return { ok: false, message: `Connected to ${c.owner}/${c.repo}, but there is no ${c.path || 'todo.json'} in it. Upload your todo.json to the repo first.` };
        if (!file.ok) throw await ghError(file);
        const j = await file.json();
        let n = 0;
        try { n = (JSON.parse(fromB64(j.content || '')).items || []).length; } catch { /* count is only for show */ }
        return { ok: true, message: `Connected to ${c.owner}/${c.repo}: found todo.json with ${n} item${n === 1 ? '' : 's'}.` };
      } catch (e) {
        return { ok: false, message: e instanceof TypeError ? 'Could not reach GitHub. Check your connection.' : e.message };
      }
    }

    function setConfig(c) {
      const next = { owner: c.owner.trim(), repo: c.repo.trim(), token: c.token.trim(), path: (c.path || 'todo.json').trim(), expires: /^\d{4}-\d{2}-\d{2}$/.test(c.expires || '') ? c.expires : '' };
      if (c.branch && c.branch.trim()) next.branch = c.branch.trim();
      const sameRepo = cfg && cfg.owner === next.owner && cfg.repo === next.repo && cfg.path === next.path && cfg.branch === next.branch;
      cfg = next;
      writeJSON(KEY_CFG, cfg);
      if (!sameRepo) { cache = { pending: [], base: null }; view = null; checkedOnce = false; persist(); } // a different repo: don't mix data
      else if (c.token.trim()) { cache.tokenExpires = null; persist(); } // a new token: forget the old one's expiry
      lastError = ''; offline = false;
      seq++; emit();
    }

    function disconnect() {
      clearTimeout(timer);
      cfg = null; cache = { pending: [], base: null }; view = null; checkedOnce = false;
      try { storage.removeItem(KEY_CFG); storage.removeItem(KEY_CACHE); } catch { /* nothing to clear */ }
      emit();
    }

    if (typeof document !== 'undefined' && !opts.noEvents) {
      // Phones freeze a backgrounded page without warning, so save the moment it's hidden.
      document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(timer); flush(); } });
      globalThis.addEventListener('online', () => { flush(); checkRemote(); });
    }

    return {
      request, test, setConfig, disconnect, status, subscribe: (f) => { listeners.add(f); return () => listeners.delete(f); },
      batch, snapshot, history, versionAt,
      configured: () => !!cfg, config: () => (cfg ? { owner: cfg.owner, repo: cfg.repo, path: cfg.path, branch: cfg.branch || '', expires: cfg.expires || '' } : null),
      syncNow: async () => { await flush(); await checkRemote(); await flush(); return status(); },
      TYPES, PRIORITIES, today, nextWorkday,
    };
  }

  return Object.assign(create(), { create, route, replay, describeOp, commitMessage, normalize, resolveSettings });
});
