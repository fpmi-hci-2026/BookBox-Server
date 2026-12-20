import { Router } from 'express';
import { notFound, parseInput } from './http.js';
import { catalogQuery, pageOffset, resourceId } from './validation.js';

export const bookSummary = `jsonb_build_object(
  'id', b.id, 'isbn', b.isbn, 'title', b.title, 'publicationYear', b.publication_year,
  'price', b.price, 'stock', CASE WHEN b.deleted_at IS NULL THEN b.stock ELSE 0 END,
  'archived', b.deleted_at IS NOT NULL, 'preorderEnabled', b.preorder_enabled, 'coverUrl', b.cover_url,
  'publisher', jsonb_build_object('id', p.id, 'name', p.name),
  'authors', ARRAY(
    SELECT jsonb_build_object('id', a.id, 'name', a.name)
    FROM book_authors ba JOIN authors a ON a.id = ba.author_id
    WHERE ba.book_id = b.id ORDER BY a.name, a.id
  ),
  'genres', ARRAY(
    SELECT jsonb_build_object('id', g.id, 'name', g.name)
    FROM book_genres bg JOIN genres g ON g.id = bg.genre_id
    WHERE bg.book_id = b.id ORDER BY g.name, g.id
  ),
  'rating', (
    SELECT jsonb_build_object('average', COALESCE(round(avg(r.rating), 1), 0), 'count', count(*))
    FROM reviews r WHERE r.book_id = b.id AND r.moderation_status = 'published'
  )
)`;

const sortOrder = {
  relevance: `CASE
    WHEN lower(b.title) = lower($1) OR lower(b.isbn) = lower($1) THEN 0
    WHEN strpos(lower(b.title), lower($1)) > 0 THEN 1
    ELSE 2 END`,
  price_asc: 'b.price ASC',
  price_desc: 'b.price DESC',
  title: 'lower(b.title)',
  newest: 'b.publication_year DESC NULLS LAST, b.created_at DESC',
};

export async function findBook(db, id) {
  const { rows: [row] } = await db.query(`
    SELECT ${bookSummary} || jsonb_build_object('description', b.description, 'createdAt', b.created_at) AS book
    FROM books b JOIN publishers p ON p.id = b.publisher_id
    WHERE b.id = $1 AND b.deleted_at IS NULL
  `, [id]);
  if (!row) throw notFound('Книга не найдена');
  return row.book;
}

export function catalogRoutes(pool) {
  const router = Router();

  router.get('/books', async (request, response) => {
    const filter = parseInput(catalogQuery, request.query, 400);
    const { q, author, genreId, publisherId, publicationYear, minPrice, maxPrice, inStock, sort, page, pageSize } = filter;
    const { rows: [{ items, total }] } = await pool.query(`
      WITH matching AS (
        SELECT b.* FROM books b
        WHERE b.deleted_at IS NULL AND ($1::text IS NULL OR strpos(lower(b.title), lower($1)) > 0
          OR strpos(lower(b.isbn), lower($1)) > 0 OR EXISTS (
            SELECT 1 FROM book_authors ba JOIN authors a ON a.id = ba.author_id
            WHERE ba.book_id = b.id AND strpos(lower(a.name), lower($1)) > 0
          ))
          AND ($2::text IS NULL OR EXISTS (
            SELECT 1 FROM book_authors ba JOIN authors a ON a.id = ba.author_id
            WHERE ba.book_id = b.id AND strpos(lower(a.name), lower($2)) > 0
          ))
          AND ($3::uuid IS NULL OR EXISTS (
            SELECT 1 FROM book_genres bg WHERE bg.book_id = b.id AND bg.genre_id = $3
          ))
          AND ($4::uuid IS NULL OR b.publisher_id = $4)
          AND ($5::int IS NULL OR b.publication_year = $5)
          AND ($6::numeric IS NULL OR b.price >= $6)
          AND ($7::numeric IS NULL OR b.price <= $7)
          AND (NOT $8::boolean OR b.stock > 0)
      )
      SELECT ARRAY(
        SELECT ${bookSummary} FROM matching b JOIN publishers p ON p.id = b.publisher_id
        ORDER BY ${sortOrder[sort]}, lower(b.title), b.id
        LIMIT $9 OFFSET $10
      ) AS items, (SELECT count(*)::int FROM matching) AS total
    `, [q, author, genreId, publisherId, publicationYear, minPrice, maxPrice, inStock ?? false, pageSize, pageOffset(filter)]);
    response.set('X-Total-Count', String(total)).json({ items, page, pageSize, total });
  });

  router.get('/books/:bookId', async (request, response) => {
    response.json(await findBook(pool, resourceId(request.params.bookId)));
  });

  router.get('/genres', async (_request, response) => {
    const { rows } = await pool.query('SELECT id, name, description FROM genres ORDER BY name, id');
    response.json({ items: rows, total: rows.length });
  });

  router.get('/publishers', async (_request, response) => {
    const { rows } = await pool.query('SELECT id, name, country, website FROM publishers ORDER BY name, id');
    response.json({ items: rows, total: rows.length });
  });

  return router;
}
