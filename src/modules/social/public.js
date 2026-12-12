/** /sm/:token.jpg: the post image Facebook and Instagram download when publishing (D-124). */
import { postImage } from './service.js';

export function registerSocialMedia(router) {
  router.get('/sm/:file', async (req, res, next) => {
    const m = /^([A-Za-z0-9_-]{16,40})\.jpg$/.exec(String(req.params.file));
    if (!m) return next();
    try {
      const data = await postImage(m[1]);
      if (!data) return next();
      res.set('Content-Type', 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=86400');
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(data);
    } catch (err) {
      next(err);
    }
  });
}
