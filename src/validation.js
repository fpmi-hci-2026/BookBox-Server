import { z } from 'zod';
import { notFound } from './http.js';

z.config(z.locales.ru());

export const uuid = z.uuid();
const queryInteger = z.string().regex(/^\d+$/).transform(Number);
const price = z.string().regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/)
  .transform(Number).pipe(z.number().nonnegative());
const requiredText = (max) => z.string().trim().min(1).max(max);
const email = z.string().trim().max(254).pipe(z.email()).transform((value) => value.toLowerCase());
const phone = z.string().trim().max(32);

const pagination = {
  page: queryInteger.pipe(z.int().min(1)).optional().default(1),
  pageSize: queryInteger.pipe(z.int().min(1).max(100)).optional().default(20),
};

export function pageOffset({ page, pageSize }) {
  return String(BigInt(page - 1) * BigInt(pageSize));
}

export const catalogQuery = z.object({
  ...pagination,
  q: z.string().trim().max(200).transform((value) => value || null).optional(),
  author: requiredText(200).optional(),
  genreId: uuid.optional(),
  publisherId: uuid.optional(),
  publicationYear: queryInteger.pipe(z.int().min(1).max(2100)).optional(),
  minPrice: price.optional(),
  maxPrice: price.optional(),
  inStock: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  sort: z.enum(['relevance', 'price_asc', 'price_desc', 'title', 'newest']).default('relevance'),
}).refine(({ minPrice, maxPrice }) => minPrice === undefined || maxPrice === undefined || minPrice <= maxPrice, {
  path: ['maxPrice'],
  message: 'Максимальная цена должна быть не ниже минимальной',
});

export const registration = z.object({
  email,
  password: z.string().min(8).max(128),
  displayName: requiredText(120),
  phone: phone.optional(),
});

export const login = z.object({ email, password: z.string().min(1).max(128) });

export const profileUpdate = z.object({
  displayName: requiredText(120).optional(),
  phone: phone.nullable().optional(),
}).refine(({ displayName, phone }) => displayName !== undefined || phone !== undefined, {
  message: 'Укажите имя или телефон',
});

export const cartItem = z.object({ quantity: z.int().min(1).max(99) });

export const bookInput = z.object({
  title: requiredText(300),
  authors: z.array(requiredText(200)).min(1).max(10)
    .refine((names) => new Set(names.map((name) => name.toLowerCase())).size === names.length,
      'Авторы не должны повторяться'),
  publisherId: uuid,
  genreIds: z.array(uuid).max(20).refine((ids) => new Set(ids).size === ids.length,
    'Жанры не должны повторяться').default([]),
  price: z.number().min(0).max(99999999.99)
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 0.00001,
      'Цена должна содержать не более двух знаков после запятой'),
  stock: z.int().min(0).max(2147483647),
  isbn: requiredText(17).nullable().optional().default(null),
  publicationYear: z.int().min(1).max(2100).nullable().optional().default(null),
  description: z.string().trim().max(5000).nullable().optional().default(null),
  preorderEnabled: z.boolean().default(false),
}).strict();

export const adminCatalogQuery = z.object({
  ...pagination,
  q: z.string().trim().max(200).optional(),
});

export const orderQuery = z.object({
  ...pagination,
  status: z.enum(['pending_payment', 'paid', 'processing', 'shipped', 'delivered', 'cancelled']).optional(),
});

export const orderRequest = z.object({
  delivery: z.object({
    method: z.enum(['courier', 'pickup', 'post']),
    city: requiredText(120),
    street: requiredText(200),
    house: requiredText(40),
    apartment: z.string().trim().max(40).nullish(),
    recipientName: requiredText(160),
  }),
  giftWrap: z.boolean(),
});

export function resourceId(value) {
  if (!uuid.safeParse(value).success) throw notFound();
  return value;
}
