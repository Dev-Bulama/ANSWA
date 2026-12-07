/**
 * Public status pages /status/:slug (Phase 9): each chosen monitor's current state, 90-day uptime bars
 * and recent incidents. Branded with the workspace's colour; no internal URLs or error details.
 */
import { db } from '../../db/knex.js';
import { brand } from '../commerce/public.js';
import { dailyBars, uptimeStats } from './monitors.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

export async function statusPageData(page) {
  const ids = json(page.monitor_ids) ?? [];
  const monitors = ids.length
    ? (
        await db('monitors').where({ workspace_id: page.workspace_id }).whereIn('public_id', ids)
      ).sort((a, b) => ids.indexOf(a.public_id) - ids.indexOf(b.public_id))
    : [];
  const stats = await uptimeStats(monitors.map((m) => m.id));
  const items = [];
  for (const m of monitors)
    items.push({
      name: m.name,
      state: m.state === 'down' ? 'down' : m.state === 'paused' ? 'paused' : 'up',
      uptime90: stats[m.id]?.uptime?.d90,
      bars: await dailyBars(m.id, 90),
    });
  const incidents = monitors.length
    ? await db('incidents')
        .whereIn(
          'monitor_id',
          monitors.map((m) => m.id),
        )
        .where('started_at', '>=', new Date(Date.now() - 14 * 86400_000))
        .orderBy('started_at', 'desc')
        .limit(20)
    : [];
  const name = new Map(monitors.map((m) => [m.id, m.name]));
  return {
    items,
    overall: items.some((i) => i.state === 'down') ? 'down' : 'up',
    incidents: incidents.map((i) => ({
      name: name.get(i.monitor_id),
      startedAt: i.started_at,
      resolvedAt: i.resolved_at,
      minutes: Math.max(
        1,
        Math.round(
          ((i.resolved_at ? new Date(i.resolved_at) : new Date()) - new Date(i.started_at)) /
            60_000,
        ),
      ),
    })),
  };
}

export function registerStatusPages(router) {
  router.get('/status/:slug', async (req, res, next) => {
    if (!/^[a-z0-9-]{3,60}$/.test(req.params.slug)) return next();
    const page = await db('status_pages').where({ slug: req.params.slug, enabled: true }).first();
    if (!page) return next();
    const ws = await db('workspaces')
      .where({ id: page.workspace_id })
      .whereNull('deleted_at')
      .first();
    if (!ws) return next();
    const b = await brand(ws);
    res.set('cache-control', 'public, max-age=60');
    res.render('pages/status', {
      ...b,
      color: page.color || b.color,
      business: ws.name,
      title: page.title,
      page: { title: page.title, description: page.description, logoUrl: page.logo_url },
      ...(await statusPageData(page)),
      fmt: (d) => new Date(d).toUTCString().replace(/:\d\d GMT$/, ' UTC'),
    });
  });
}
