// Long-term facts, enrolled people and per-tool access levels, in SQLite (Node's built-in node:sqlite).
// Keep the DB on the encrypted volume. Facts are keyed by Jibo's person id; NULL = household fact (owner-only).
import { DatabaseSync } from 'node:sqlite';

// confirm = owner, and the owner must also confirm on the robot (head touch or spoken yes) before it runs
export const LEVEL = { guest: 0, known: 1, owner: 2, confirm: 3 };
export const LEVEL_NAME = ['guest', 'known', 'owner', 'confirm'];

export function openMemory(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS facts (
      id INTEGER PRIMARY KEY, person TEXT, text TEXT NOT NULL, created TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT NOT NULL, level INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tool_levels (tool TEXT PRIMARY KEY, level INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS usage (
      ts TEXT NOT NULL DEFAULT (datetime('now')), kind TEXT NOT NULL, model TEXT NOT NULL,
      prompt INTEGER, completion INTEGER, ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY, person TEXT NOT NULL, text TEXT NOT NULL, due INTEGER NOT NULL, repeat TEXT, said INTEGER);`);
  const q = {
    add: db.prepare('INSERT INTO facts (person, text) VALUES (?, ?)'),
    mine: db.prepare('SELECT id, person, text FROM facts WHERE person = ? ORDER BY id DESC LIMIT ?'),
    mineAndHouse: db.prepare('SELECT id, person, text FROM facts WHERE person IS NULL OR person = ? ORDER BY id DESC LIMIT ?'),
    del: db.prepare('DELETE FROM facts WHERE id = ?'),
    person: db.prepare('SELECT id, name, level FROM people WHERE id = ?'),
    people: db.prepare('SELECT id, name, level FROM people ORDER BY level DESC, name'),
    putPerson: db.prepare('INSERT INTO people (id, name, level) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, level = excluded.level'),
    delPerson: db.prepare('DELETE FROM people WHERE id = ?'),
    delFactsOf: db.prepare('DELETE FROM facts WHERE person = ?'),
    addReminder: db.prepare('INSERT INTO reminders (person, text, due, repeat) VALUES (?, ?, ?, ?)'),
    reminders: db.prepare('SELECT * FROM reminders WHERE person = ? ORDER BY due'),
    dueReminders: db.prepare('SELECT * FROM reminders WHERE due <= ? ORDER BY due'),
    reminderSaid: db.prepare('UPDATE reminders SET said = ? WHERE id = ?'),
    moveReminder: db.prepare('UPDATE reminders SET due = ? WHERE id = ?'),
    dropReminder: db.prepare('DELETE FROM reminders WHERE id = ? AND person = ?'),
    delRemindersOf: db.prepare('DELETE FROM reminders WHERE person = ?'),
    toolLevel: db.prepare('SELECT level FROM tool_levels WHERE tool = ?'),
    toolLevels: db.prepare('SELECT tool, level FROM tool_levels'),
    addUsage: db.prepare('INSERT INTO usage (kind, model, prompt, completion, ms) VALUES (?, ?, ?, ?, ?)'),
    report: db.prepare(`SELECT date(ts) AS day, kind, model, count(*) AS calls, sum(prompt) AS prompt_tokens,
      sum(completion) AS completion_tokens, CAST(avg(ms) AS INTEGER) AS avg_ms FROM usage
      WHERE ts >= datetime('now', ?) GROUP BY day, kind, model ORDER BY day, kind`),
    putToolLevel: db.prepare('INSERT INTO tool_levels (tool, level) VALUES (?, ?) ON CONFLICT(tool) DO UPDATE SET level = excluded.level'),
  };

  return {
    remember(text, person = null) {
      return Number(q.add.run(person || null, text).lastInsertRowid);
    },
    // Facts for the prompt. Household facts (person NULL) only when includeHouse (owner).
    about(person, includeHouse, limit = 12) {
      if (includeHouse) return q.mineAndHouse.all(person ?? '', limit);
      return person ? q.mine.all(person, limit) : [];
    },
    // ponytail: keyword LIKE search, same scoping as about(); add embeddings only if recall visibly misses.
    recall(query, person, includeHouse, limit = 8) {
      const words = String(query).toLowerCase().match(/[a-z0-9']{3,}/g) ?? [];
      const scope = includeHouse ? '(person IS NULL OR person = ?)' : 'person = ?';
      if (!includeHouse && !person) return [];
      const match = words.length ? `AND (${words.map(() => 'lower(text) LIKE ?').join(' OR ')})` : '';
      return db.prepare(`SELECT id, person, text FROM facts WHERE ${scope} ${match} ORDER BY id DESC LIMIT ?`)
        .all(person ?? '', ...words.map((w) => `%${w}%`), limit);
    },
    forget(id) { return q.del.run(id).changes > 0; },

    // Reminders: due and said are ms; said = announced while the person wasn't in view. Deleted once delivered.
    addReminder(person, text, due, repeat = null) { return Number(q.addReminder.run(person, text, due, repeat).lastInsertRowid); },
    reminders(person) { return q.reminders.all(person); },
    dueReminders(now) { return q.dueReminders.all(now); },
    reminderSaid(id, at) { q.reminderSaid.run(at, id); },
    dropReminder(id, person) { return q.dropReminder.run(id, person).changes > 0; },
    moveReminder(id, due) { q.moveReminder.run(due, id); },

    person(id) { return id ? q.person.get(String(id)) ?? null : null; },
    people() { return q.people.all(); },
    addPerson(id, name, level) { q.putPerson.run(String(id), name, level); },
    removePerson(id) { // also deletes everything remembered about them
      q.delRemindersOf.run(String(id));
      const facts = q.delFactsOf.run(String(id)).changes;
      return { removed: q.delPerson.run(String(id)).changes > 0, facts };
    },
    toolLevel(tool, fallback) { return q.toolLevel.get(tool)?.level ?? fallback; },
    toolLevels() { return Object.fromEntries(q.toolLevels.all().map((r) => [r.tool, r.level])); },
    setToolLevel(tool, level) { q.putToolLevel.run(tool, level); },
    // Model usage: no prompt text, only counts and timing (null tokens = the server didn't report usage).
    logUsage(kind, model, usage, ms) { q.addUsage.run(kind, model, usage?.prompt_tokens ?? null, usage?.completion_tokens ?? null, ms); },
    usageReport(days = 30) { return q.report.all(`-${Number(days)} days`); },
    close() { db.close(); },
  };
}
