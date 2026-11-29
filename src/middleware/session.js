import session from 'express-session';
import { env } from '../config/env.js';
import { db } from '../db/knex.js';
import { KnexSessionStore } from './sessionStore.js';

export const sessionStore = new KnexSessionStore(db);
export const SESSION_COOKIE = 'sid';

export const sessionMiddleware = session({
  name: SESSION_COOKIE,
  secret: env.SESSION_SECRET || 'dev-insecure-session-secret',
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  proxy: env.TRUST_PROXY,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    maxAge: 30 * 86400_000,
  },
});
