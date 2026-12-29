// Finds tasks, sub-steps and routines by what they say, for the search bar in index.html.
//
// It looks through the whole list, not just what is on screen: the Matrix leaves out steps that have open
// sub-steps, anything waiting on someone and anything finished, and those are the hard ones to find.
//
// Every word typed must match somewhere, in any order, ignoring capitals and accents, and part of a word is
// enough ("rel not" finds "Release notes"). Words are looked for in the title, the step it belongs to, its
// project, type, notes, checklist, link and who it is waiting on. Title matches come first.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schedule'), require('./projects'));
  else root.Search = factory(root.Schedule, root.Projects);
})(typeof self !== 'undefined' ? self : this, function (Schedule, Projects) {
  // Lower case, no accents, plain quotes and dashes (phone keyboards type curly ones).
  // at[n] is where character n came from in the original, so a match can be marked in the original text.
  function foldMap(s) {
    s = String(s ?? '');
    let text = '';
    const at = [];
    for (let i = 0; i < s.length; i++) {
      const c = s[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-');
      for (const ch of c) { text += ch; at.push(i); }
    }
    return { text, at };
  }
  const fold = (s) => foldMap(s).text;
  const words = (q) => [...new Set(fold(q).split(/\s+/).filter(Boolean))];

  const startsWord = (text, w) => {
    for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + 1)) if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1])) return true;
    return false;
  };

  // How good a match is: 0 every word starts a word in the title, 1 every word is in the title, 2 the title
  // with its step and project, 3 needs the notes, checklist, etc. -1 is no match.
  function rankOf(ws, { title, context = '', type = '', other = '', link = '' }) {
    const t = fold(title), c = fold(context), k = fold(type), o = fold(other), l = fold(link);
    if (ws.every((w) => startsWord(t, w))) return 0;
    if (ws.every((w) => t.includes(w))) return 1;
    if (ws.every((w) => t.includes(w) || c.includes(w))) return 2;
    // Types match from the start of a word ("the" shouldn't find everything typed Other), links from 3 letters.
    return ws.every((w) => t.includes(w) || c.includes(w) || startsWord(k, w) || o.includes(w) || (w.length > 2 && l.includes(w))) ? 3 : -1;
  }

  // data: { items, routines, projects }. Returns { open, done }: rows in the order to show them, each
  // { item | routine, parent, project, child }. child: drawn under its step, which is the row above it.
  function find(data, query, today) {
    const ws = words(query);
    const out = { open: [], done: [] };
    if (!ws.length) return out;

    const place = new Map(); // item id -> its project group
    for (const g of Projects.group(data.items.filter((i) => i.list === 'followups'), data.projects, today)) for (const i of g.items) place.set(i.id, g);

    const hits = [];
    for (const item of data.items) {
      const g = place.get(item.id);
      const parent = (g && g.up.get(item.id)) || null;
      const project = g && g.key ? g.label : '';
      const rank = rankOf(ws, {
        title: item.title,
        context: [parent && parent.title, project, item.project].filter(Boolean).join(' '),
        type: item.list === 'daily' ? 'Goal' : item.type,
        other: [item.notes, item.waiting, ...(item.checklist || []).map((c) => c.text)].filter(Boolean).join('\n'),
        link: item.link,
      });
      if (rank >= 0) hits.push({ item, parent, project, rank });
    }
    for (const routine of data.routines || []) {
      const rank = rankOf(ws, { title: routine.title, type: 'Routine' });
      if (rank >= 0) hits.push({ routine, parent: null, project: '', rank });
    }

    const when = (h) => (h.item && [h.item.due, h.item.aim].filter(Boolean).sort()[0]) || '9999';
    const made = (h) => (h.item || h.routine).created || '';
    for (const key of ['open', 'done']) {
      const mine = hits.filter((h) => (h.item && h.item.status === 'done') === (key === 'done') || (!h.item && key === 'open'));
      const top = new Map(mine.filter((h) => h.item && !h.parent).map((h) => [h.item.id, { head: h, kids: [], rank: h.rank }]));
      const blocks = [...top.values()];
      for (const h of mine) {
        if (h.item && !h.parent) continue;
        const under = h.parent && top.get(h.parent.id);
        if (under) { under.kids.push(h); under.rank = Math.min(under.rank, h.rank); } else blocks.push({ head: h, kids: [], rank: h.rank });
      }
      blocks.sort((a, b) => a.rank - b.rank
        || (key === 'done' ? (b.head.item.completed || '').localeCompare(a.head.item.completed || '')
          : Schedule.byPriority(a.head.item || a.head.routine, b.head.item || b.head.routine) || when(a.head).localeCompare(when(b.head)))
        || made(a.head).localeCompare(made(b.head)));
      for (const b of blocks) {
        out[key].push({ ...b.head, child: false });
        for (const k of b.kids.sort((x, y) => made(x).localeCompare(made(y)))) out[key].push({ ...k, child: true });
      }
    }
    return out;
  }

  // The text cut into [{ text, hit }], hit being the parts that match a typed word.
  function mark(text, query) {
    text = String(text ?? '');
    const f = foldMap(text);
    const on = new Array(text.length).fill(false);
    for (const w of words(query)) {
      for (let i = f.text.indexOf(w); i >= 0; i = f.text.indexOf(w, i + 1)) for (let j = f.at[i]; j <= f.at[i + w.length - 1]; j++) on[j] = true;
    }
    const parts = [];
    for (let i = 0; i < text.length; i++) {
      const last = parts[parts.length - 1];
      if (last && last.hit === on[i]) last.text += text[i]; else parts.push({ text: text[i], hit: on[i] });
    }
    return parts;
  }

  const mentions = (text, query) => { const t = fold(text); return words(query).some((w) => t.includes(w)); };

  // The part of a long text around its first match, or '' when none of the words are in it.
  function snippet(text, query, size = 160) {
    text = String(text ?? '').replace(/\s+/g, ' ').trim();
    const f = foldMap(text);
    const first = words(query).map((w) => f.text.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
    if (first === undefined) return '';
    let from = Math.max(0, f.at[first] - 50);
    if (from) { const sp = text.indexOf(' ', from); if (sp >= 0 && sp < f.at[first]) from = sp + 1; }
    return (from ? '…' : '') + text.slice(from, from + size) + (from + size < text.length ? '…' : '');
  }

  return { find, mark, mentions, snippet, words };
});
