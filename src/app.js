import express from 'express';
import { accountRoutes, authentication, requireAdmin, requireBuyer } from './accounts.js';
import { adminRoutes } from './admin.js';
import { cartRoutes } from './cart.js';
import { catalogRoutes } from './catalog.js';
import { handleError, notFound } from './http.js';
import { orderRoutes } from './orders.js';

export function createApp({ pool, jwtSecret }) {
  const app = express();
  app.disable('x-powered-by');

  const corsOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (corsOrigins.length > 0) {
    app.use((request, response, next) => {
      const origin = request.get('origin');
      if (origin && corsOrigins.includes(origin)) {
        response.set('Access-Control-Allow-Origin', origin);
        response.set('Vary', 'Origin');
        response.set('Access-Control-Allow-Headers', 'Accept, Authorization, Content-Type');
        response.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        if (request.method === 'OPTIONS') {
          response.status(204).end();
          return;
        }
      }
      next();
    });
  }

  app.get('/health', (_request, response) => response.json({ status: 'ok' }));

  const api = express.Router();
  const auth = authentication(pool, jwtSecret);
  api.use(catalogRoutes(pool), accountRoutes(pool, auth));
  api.use('/admin', auth.authenticate, requireAdmin, adminRoutes(pool));
  api.use('/me/cart', auth.authenticate, requireBuyer, cartRoutes(pool));
  api.use('/me/orders', auth.authenticate, requireBuyer, orderRoutes(pool));
  app.use('/v1', api);
  app.use(() => { throw notFound('Маршрут не найден'); });
  app.use(handleError);

  return app;
}
