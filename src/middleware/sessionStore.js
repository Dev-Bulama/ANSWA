/**
 * express-session store backed by the `sessions` table (Knex). Written in-house
 * because express-mysql-session pins a vulnerable mysql2 (see DECISIONS D-016).
 */
import session from 'express-session';

export class KnexSessionStore extends session.Store {
  /** @param {import('knex').Knex} knex */
  constructor(knex, { ttlMs = 30 * 86400_000 } = {}) {
    super();
    this.knex = knex;
    this.ttlMs = ttlMs;
  }

  expiry(sess) {
    const exp = sess?.cookie?.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + this.ttlMs;
    return exp;
  }

  get(sid, cb) {
    this.knex('sessions')
      .where({ sid })
      .first()
      .then((row) => {
        if (!row || Number(row.expires) < Date.now()) return cb(null, null);
        cb(null, JSON.parse(row.data));
      })
      .catch(cb);
  }

  set(sid, sess, cb = () => {}) {
    this.knex('sessions')
      .insert({ sid, expires: this.expiry(sess), data: JSON.stringify(sess) })
      .onConflict('sid')
      .merge()
      .then(() => cb(null))
      .catch(cb);
  }

  touch(sid, sess, cb = () => {}) {
    this.knex('sessions')
      .where({ sid })
      .update({ expires: this.expiry(sess) })
      .then(() => cb(null))
      .catch(cb);
  }

  destroy(sid, cb = () => {}) {
    this.knex('sessions')
      .where({ sid })
      .delete()
      .then(() => cb(null))
      .catch(cb);
  }

  /** Delete expired rows; called by the scheduled prune job. */
  async prune() {
    return this.knex('sessions').where('expires', '<', Date.now()).delete();
  }
}
