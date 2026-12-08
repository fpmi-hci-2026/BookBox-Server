import express from 'express';
import { accountRoutes, authentication, requireBuyer } from './accounts.js';
import { cartRoutes } from './cart.js';
import { catalogRoutes } from './catalog.js';
import { handleError, notFound } from './http.js';
import { orderRoutes } from './orders.js';

export function createApp({ pool, jwtSecret }) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_request, response) => response.json({ status: 'ok' }));

  const api = express.Router();
  const auth = authentication(pool, jwtSecret);
  api.use(catalogRoutes(pool), accountRoutes(pool, auth));
  api.use('/me/cart', auth.authenticate, requireBuyer, cartRoutes(pool));
  api.use('/me/orders', auth.authenticate, requireBuyer, orderRoutes(pool));
  app.use('/v1', express.json({ limit: '16kb' }), api);
  app.use(() => { throw notFound('Маршрут не найден'); });
  app.use(handleError);

  return app;
}
