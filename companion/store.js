import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { check, now, id, sha, digest } from './common.js';

// One DB per canonical project. Do not index the whole source tree or write
// approval metadata into the model's working directory.
export class Store {
  constructor(project, onRead) {
    this.project = project;
    this.onRead = onRead;
    this.sendingReviews = new Set();
    this.db = new DatabaseSync(join(project.home, 'workbench.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY,v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        dedupe TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL,
        hash TEXT, title TEXT NOT NULL, payload TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS by_source_hash ON events(hash,seq);
      CREATE TABLE IF NOT EXISTS review_state (
        event_id TEXT PRIMARY KEY REFERENCES events(id), read_at TEXT, revision INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS review_fingerprints (
        fingerprint TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id)
      );
      CREATE TABLE IF NOT EXISTS previews (hash TEXT PRIMARY KEY, bytes BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, bytes BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, digest TEXT NOT NULL,
        client_key TEXT UNIQUE, state TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, item_id TEXT NOT NULL,
        payload TEXT NOT NULL, UNIQUE(thread_id, item_id)
      );`);
    check(!this.get('projectId') || this.get('projectId') === project.id, '项目标识不匹配');
    this.set('projectId', project.id);
    // Older installations already have accepted citations across many threads.
    // Do not infer a read from the existence of a review or from a UI preview.
    if (!this.get('reviewReadsMigrated')) this.tx(() => {
      this.db.exec(`INSERT OR IGNORE INTO review_state(event_id,read_at)
        SELECT e.id, MIN(COALESCE(json_extract(m.payload,'$.at'),e.at))
        FROM messages AS m, json_each(m.payload,'$.reviewIds') AS r
        JOIN events AS e ON e.id=r.value
        WHERE json_extract(m.payload,'$.type')='user' AND e.kind LIKE 'review.%'
        GROUP BY e.id`);
      this.set('reviewReadsMigrated', true);
    });
  }
  close() {
    this.db.close();
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  get(key, fallback = null) {
    const r = this.db.prepare('SELECT v FROM settings WHERE k=?').get(key);
    return r ? JSON.parse(r.v) : fallback;
  }
  set(key, value) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key, JSON.stringify(value));
  }
  event({ kind, hash = null, title, source = 'service', payload = {}, dedupe = id('unique') }) {
    const eventId = id('evt'),
      at = now();
    const r = this.db
      .prepare(
        'INSERT OR IGNORE INTO events(id,dedupe,kind,source,hash,title,payload,at) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(eventId, dedupe, kind, source, hash, title, JSON.stringify(payload), at);
    if (!r.changes) return null;
    return { seq: Number(r.lastInsertRowid), id: eventId, kind, hash, title, source, at };
  }
  list({ afterSeq = 0, beforeSeq, limit = 30, kinds = [], hash = null, newest = false, workbench = false, read } = {}) {
    // The local UI reconciles delayed attachments and acknowledgements without
    // reading entire drawings or putting any screenshot bytes in the event list.
    const details = workbench ? `,
      substr(coalesce(json_extract(payload,'$.row.target.name'),
        json_extract(payload,'$.row.targets[0].name'),
        json_extract(payload,'$.history_proposals[0].targets[0].name')),1,80) AS targetName,
      json_type(payload,'$.row.screenshot.dataUrl') = 'text' AS hasScreenshot,
      substr(json_extract(payload,'$.sessionId'),1,100) AS sessionId,
      substr(json_extract(payload,'$.row.id'),1,100) AS rowId` : '';
    const sql =
      "SELECT seq,id,kind,hash,title,source,at,read_at AS readAt,COALESCE(revision,0) AS revision," +
      "json_extract(payload,'$.row.supersededBy') AS supersededBy" +
      details + ' FROM events LEFT JOIN review_state ON event_id=id WHERE seq>?' +
      (beforeSeq == null ? '' : ' AND seq<?') +
      (read == null ? '' : read ? ' AND read_at IS NOT NULL' : ' AND read_at IS NULL') +
      (hash ? ' AND hash=?' : '') +
      (kinds.length ? ' AND kind IN (' + kinds.map(() => '?').join(',') + ')' : '') +
      ' ORDER BY seq ' +
      (newest ? 'DESC' : 'ASC') +
      ' LIMIT ?';
    const events = this.db.prepare(sql).all(
      afterSeq, ...(beforeSeq == null ? [] : [beforeSeq]), ...(hash ? [hash] : []), ...kinds, limit,
    );
    return {
      events,
      nextSeq: events.length ? events[newest ? 0 : events.length - 1].seq : afterSeq,
      latestSeq: this.latest(),
    };
  }
  latest() {
    return Number(this.db.prepare('SELECT IFNULL(MAX(seq),0) AS n FROM events').get().n);
  }
  review(eventId) {
    const row = this.db
      .prepare(`SELECT seq,id,kind,hash,title,source,at,payload,read_at AS readAt,COALESCE(revision,0) AS revision
        FROM events LEFT JOIN review_state ON event_id=id WHERE id=?`)
      .get(eventId);
    check(row, '没有找到这条记录', 'NOT_FOUND', 404);
    return { ...row, payload: JSON.parse(row.payload) };
  }
  markRead(ids, at = now()) {
    const update = this.db.prepare(`INSERT INTO review_state(event_id, read_at) VALUES(?,?)
      ON CONFLICT(event_id) DO UPDATE SET read_at=excluded.read_at WHERE read_at IS NULL`);
    const changed = ids.filter((id) => update.run(id, at).changes);
    if (changed.length) this.onRead?.(changed);
  }
  decision(hash) {
    const records = this.db
      .prepare(
        "SELECT DISTINCT kind FROM events WHERE hash=? AND source='workbench' AND kind IN ('review.approved','review.changes')",
      )
      .all(hash);
    if (records.length > 1) return 'conflict';
    if (records.length) return records[0].kind === 'review.approved' ? 'approved' : 'changes-requested';
    return 'pending';
  }
  findEvent(dedupe) {
    return this.db.prepare('SELECT seq,id,kind,hash,title,source,at FROM events WHERE dedupe=?').get(dedupe);
  }
  blob(hash) {
    check(digest(hash), '无效文件摘要');
    const bytes = this.db.prepare('SELECT bytes FROM blobs WHERE hash=?').get(hash)?.bytes;
    check(bytes && sha(bytes) === hash, '候选输入快照丢失或已损坏', 'SNAPSHOT_UNAVAILABLE', 409);
    return Buffer.from(bytes).toString('utf8');
  }
  savePreview(file) {
    if (this.db.prepare('SELECT 1 FROM previews WHERE hash=?').get(file.hash)) return;
    this.tx(() => {
      this.db.prepare('INSERT INTO previews VALUES (?,?)').run(file.hash, Buffer.from(file.html));
      this.db.exec(`DELETE FROM previews WHERE rowid IN (
        SELECT rowid FROM (SELECT rowid, SUM(length(bytes)) OVER (ORDER BY rowid DESC) AS total FROM previews)
        WHERE total > 650 * 1024 * 1024)`);
    });
  }
  preview(hash) {
    const bytes = this.db.prepare('SELECT bytes FROM previews WHERE hash=?').get(hash)?.bytes;
    check(bytes && sha(bytes) === hash, '该版本已过期或损坏，请刷新工程预览', 'NOT_FOUND', 404);
    return Buffer.from(bytes);
  }
  hasBlob(hash) {
    return !!this.db.prepare('SELECT 1 FROM blobs WHERE hash=?').get(hash);
  }
  putBlob(hash, bytes) {
    check(digest(hash) && sha(bytes) === hash, '原件字节摘要不匹配', 'HASH_MISMATCH', 409);
    if (this.hasBlob(hash)) return;
    const length = this.db.prepare('SELECT IFNULL(SUM(length(bytes)),0) AS n FROM blobs').get().n;
    check(
      length + bytes.length <= 650 * 1024 * 1024,
      '快照缓存已满。请先清空协同快照再按批次同步。',
      'LIMIT',
      413,
    );
    this.db.prepare('INSERT INTO blobs VALUES (?,?)').run(hash, bytes);
  }
  saveSnapshot(snapshot, hashes) {
    this.tx(() => {
      // The only live inputs belong to the current snapshot. Jobs that point
      // at older inputs can never commit, even if their browser is still open.
      if (hashes.length)
        this.db
          .prepare('DELETE FROM blobs WHERE hash NOT IN (' + hashes.map(() => '?').join(',') + ')')
          .run(...hashes);
      else this.db.exec('DELETE FROM blobs');
      this.set('snapshot', snapshot);
      this.set('dirty', false);
    });
  }
  jobs(limit = 16) {
    return this.db
      .prepare('SELECT data FROM jobs ORDER BY seq DESC LIMIT ?')
      .all(limit)
      .map((r) => JSON.parse(r.data));
  }
  activeJobs() {
    return this.db
      .prepare("SELECT data FROM jobs WHERE state IN ('waiting','planned','queued','running') ORDER BY seq")
      .all()
      .map((r) => JSON.parse(r.data));
  }
  job(jobId) {
    const r = this.db.prepare('SELECT data FROM jobs WHERE id=?').get(jobId);
    check(r, '找不到该任务', 'NOT_FOUND', 404);
    return JSON.parse(r.data);
  }
  byKey(key) {
    const row = this.db.prepare('SELECT data FROM jobs WHERE client_key=?').get(key);
    return row ? JSON.parse(row.data) : null;
  }
  putJob(job) {
    job.updatedAt = now();
    this.db
      .prepare(
        `INSERT INTO jobs(id,digest,client_key,state,data) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET client_key=excluded.client_key,state=excluded.state,data=excluded.data`,
      )
      .run(job.id, job.planDigest, job.idempotencyKey || null, job.state, JSON.stringify(job));
    return job;
  }
  threads() {
    return this.db.prepare('SELECT * FROM threads ORDER BY updated DESC LIMIT 50').all();
  }
  thread(threadId) {
    const row = this.db.prepare('SELECT * FROM threads WHERE id=?').get(threadId);
    check(row, '此会话不属于当前工程', 'NOT_FOUND', 404);
    return row;
  }
  putThread(threadId, title, mode) {
    this.db.prepare('INSERT OR REPLACE INTO threads VALUES(?,?,?,?)').run(threadId, title, mode, now());
    this.set('lastThread', threadId);
  }
  message(threadId, item) {
    const save = () => {
      this.db.prepare(`INSERT INTO messages(thread_id,item_id,payload) VALUES(?,?,?)
        ON CONFLICT(thread_id,item_id) DO UPDATE SET payload=excluded.payload`)
        .run(threadId, item.id, JSON.stringify(item));
      this.db.prepare('UPDATE threads SET updated=? WHERE id=?').run(now(), threadId);
    };
    if (item.type !== 'user' || !item.reviewIds?.length) return save();
    // Persist the accepted message and the read receipts as a single commit.
    this.tx(() => {
      save();
      this.markRead(item.reviewIds, item.at);
    });
  }
  attachment(threadId, fileId) {
    // A still-visible file can predate the latest page of 100 messages.
    const r = this.db.prepare(`
      SELECT f.value AS file FROM messages AS m, json_each(m.payload, '$.files') AS f
      WHERE m.thread_id=? AND json_extract(m.payload, '$.type')='user'
        AND json_extract(f.value, '$.id')=?
      ORDER BY m.seq DESC LIMIT 1
    `).get(threadId, fileId);
    return r ? JSON.parse(r.file) : null;
  }
  previewMessage(threadId, itemId) {
    if (typeof itemId !== 'string') return null;
    const row = this.db.prepare('SELECT payload FROM messages WHERE thread_id=? AND item_id=?')
      .get(threadId, itemId);
    const item = row && JSON.parse(row.payload);
    return item?.type === 'preview' ? item : null;
  }
  messages(threadId) {
    // Long builds can have hundreds of tool events. Keep the recent deliveries
    // with their final answers even when the actions have left the history page.
    return this.db
      .prepare(`
        WITH recent AS (
          SELECT seq FROM messages WHERE thread_id=?1 ORDER BY seq DESC LIMIT 100
        ), cards AS (
          SELECT seq, json_extract(payload, '$.replyId') AS reply FROM messages
          WHERE thread_id=?1 AND item_id GLOB 'preview-*' AND json_extract(payload, '$.type')='preview'
          ORDER BY seq DESC LIMIT 20
        )
        SELECT payload FROM messages WHERE seq IN (
          SELECT seq FROM recent UNION SELECT seq FROM cards UNION
          SELECT seq FROM messages WHERE thread_id=?1 AND item_id IN (SELECT reply FROM cards)
        ) ORDER BY seq
      `)
      .all({ 1: threadId })
      .map((r) => JSON.parse(r.payload));
  }
}
