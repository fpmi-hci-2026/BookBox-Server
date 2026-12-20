import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { accountRoutes, authentication, requireAdmin, requireBuyer } from './accounts.js';
import { adminRoutes } from './admin.js';
import { cartRoutes } from './cart.js';
import { catalogRoutes } from './catalog.js';
import { handleError, notFound } from './http.js';
import { orderRoutes } from './orders.js';

export function createApp({ pool, jwtSecret }) {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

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
  const rateLimitResponse = {
    type: 'https://api.bookbox.example/problems/rate-limit-exceeded',
    title: 'Слишком много запросов', status: 429, code: 'rate_limit_exceeded',
  };
  const isE2eTest = process.env.NODE_ENV === 'test' && process.env.BOOKBOX_E2E === '1';
  api.use(rateLimit({ windowMs: 60_000, limit: isE2eTest ? 10000 : 300, standardHeaders: 'draft-8', legacyHeaders: false, message: rateLimitResponse }));
  api.use(['/auth/register', '/auth/login'], rateLimit({ windowMs: 15 * 60_000, limit: isE2eTest ? 10000 : 20, standardHeaders: 'draft-8', legacyHeaders: false, message: rateLimitResponse }));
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
