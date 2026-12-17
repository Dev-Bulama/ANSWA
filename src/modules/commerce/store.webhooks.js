/**
 * WooCommerce one-click connect (D-163): after the owner clicks Approve, WooCommerce posts the new
 * read-only keys here as JSON. The signed `user_id` says which workspace and store they belong to.
 * Mounted at /webhooks/woocommerce (no session or CSRF: the signed state is the proof).
 */
import express from 'express';
import { finishCallback } from './store-sync.js';

export const storeWebhooksRouter = express.Router();

storeWebhooksRouter.post(
  '/callback',
  express.json({ limit: '16kb', type: () => true }),
  async (req, res) => {
    res.json(await finishCallback(req.body));
  },
);
