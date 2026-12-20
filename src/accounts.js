import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { inTransaction } from './db.js';
import { jsonBody, location, parseInput, Problem, unauthorized } from './http.js';
import { login, profileUpdate, registration, uuid } from './validation.js';

const deriveKey = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummySalt = randomBytes(16);
const dummyKey = Buffer.alloc(64);
const expiresIn = 3600;
const issuer = 'bookbox';
const audience = 'bookbox-api';

const accountColumns = `a.id, a.email, a.display_name AS "displayName", a.phone,
  a.created_at AS "createdAt", a.updated_at AS "updatedAt", ARRAY(
    SELECT role_code FROM account_roles WHERE account_id = a.id ORDER BY role_code
  ) AS roles`;

async function findAccount(db, id) {
  const { rows: [account] } = await db.query(`SELECT ${accountColumns} FROM accounts a WHERE a.id = $1`, [id]);
  return account;
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 64, scryptOptions);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function matchesPassword(password, hash) {
  const fields = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(hash ?? '');
  const salt = fields ? Buffer.from(fields[1], 'hex') : dummySalt;
  const expected = fields ? Buffer.from(fields[2], 'hex') : dummyKey;
  const actual = await deriveKey(password, salt, 64, scryptOptions);
  return timingSafeEqual(expected, actual) && Boolean(fields);
}

export function authentication(pool, secret) {
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error('Set JWT_SECRET to at least 32 bytes.');
  const key = new TextEncoder().encode(secret);

  async function session(account) {
    const accessToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(account.id)
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(`${expiresIn}s`)
      .sign(key);
    return { accessToken, tokenType: 'Bearer', expiresIn, account };
  }

  async function authenticate(request, _response, next) {
    const token = /^Bearer\s+(\S+)$/i.exec(request.get('authorization') ?? '')?.[1];
    if (!token) throw unauthorized();
    let subject;
    try {
      const { payload } = await jwtVerify(token, key, {
        issuer, audience, algorithms: ['HS256'], requiredClaims: ['exp', 'sub'],
      });
      subject = payload.sub;
    } catch {
      throw unauthorized();
    }
    if (!uuid.safeParse(subject).success) throw unauthorized();
    const account = await findAccount(pool, subject);
    if (!account) throw unauthorized();
    request.account = account;
    next();
  }

  return { session, authenticate };
}

export function requireBuyer(request, _response, next) {
  if (!request.account.roles.includes('buyer')) {
    throw new Problem(403, 'forbidden', 'Операция доступна покупателю');
  }
  next();
}

export function requireAdmin(request, _response, next) {
  if (!request.account.roles.includes('admin')) {
    throw new Problem(403, 'forbidden', 'Операция доступна администратору');
  }
  next();
}

export function accountRoutes(pool, { session, authenticate }) {
  const router = Router();

  router.post('/auth/register', jsonBody, async (request, response) => {
    const { email, password, displayName, phone } = parseInput(registration, request.body);
    const hash = await hashPassword(password);
    const account = await inTransaction(pool, async (db) => {
      const { rows: [row] } = await db.query(`
        INSERT INTO accounts (email, password_hash, display_name, phone) VALUES ($1, $2, $3, $4)
        ON CONFLICT (email) DO NOTHING RETURNING id
      `, [email, hash, displayName, phone]);
      if (!row) throw new Problem(409, 'email_taken', 'Email уже зарегистрирован');
      await db.query("INSERT INTO account_roles (account_id, role_code) VALUES ($1, 'buyer')", [row.id]);
      await db.query('INSERT INTO carts (account_id) VALUES ($1)', [row.id]);
      return findAccount(db, row.id);
    });
    response.status(201).location(location(request, '/me')).json(await session(account));
  });

  router.post('/auth/login', jsonBody, async (request, response) => {
    const { email, password } = parseInput(login, request.body);
    const { rows: [record] } = await pool.query(`
      SELECT ${accountColumns}, a.password_hash AS "passwordHash" FROM accounts a WHERE a.email = $1
    `, [email]);
    const { passwordHash, ...account } = record ?? {};
    if (!(await matchesPassword(password, passwordHash))) throw unauthorized();
    response.json(await session(account));
  });

  router.get('/me', authenticate, (request, response) => response.json(request.account));

  router.patch('/me', authenticate, jsonBody, async (request, response) => {
    const status = request.body && Object.keys(request.body).length ? 422 : 400;
    const { displayName, phone } = parseInput(profileUpdate, request.body, status);
    const { rows: [account] } = await pool.query(`
      UPDATE accounts a SET display_name = COALESCE($2, a.display_name),
        phone = CASE WHEN $3::boolean THEN $4 ELSE a.phone END, updated_at = clock_timestamp()
      WHERE a.id = $1 RETURNING ${accountColumns}
    `, [request.account.id, displayName, phone !== undefined, phone]);
    if (!account) throw unauthorized();
    response.json(account);
  });

  return router;
}
