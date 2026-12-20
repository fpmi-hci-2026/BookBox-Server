import { Router } from 'express';
import { bookSummary, findBook } from './catalog.js';
import { inTransaction } from './db.js';
import { jsonBody, location, notFound, parseInput, Problem } from './http.js';
import { adminCatalogQuery, bookInput, pageOffset, resourceId } from './validation.js';

const invalidReference = (field) => new Problem(422, 'validation_failed', 'Проверьте поля книги', {
  errors: [{ field, message: 'Выберите существующее значение справочника.' }],
});

async function saveBook(db, id, input) {
  const { title, authors, publisherId, genreIds, price, stock, isbn, publicationYear, description, preorderEnabled } = input;
  if (!(await db.query('SELECT id FROM publishers WHERE id = $1 FOR KEY SHARE', [publisherId])).rowCount) {
    throw invalidReference('publisherId');
  }
  const { rowCount } = await db.query('SELECT id FROM genres WHERE id = ANY($1::uuid[]) FOR KEY SHARE', [genreIds]);
  if (rowCount !== genreIds.length) throw invalidReference('genreIds');
  const values = [title, publisherId, price, stock, isbn, publicationYear, description, preorderEnabled];
  let bookId = id;
  if (id) {
    if (!(await db.query('SELECT id FROM books WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])).rowCount) {
      throw notFound('Книга не найдена');
    }
    await db.query(`UPDATE books SET title=$1, publisher_id=$2, price=$3, stock=$4, isbn=$5,
      publication_year=$6, description=$7, preorder_enabled=$8 WHERE id=$9`, [...values, id]);
    await db.query('DELETE FROM book_authors WHERE book_id = $1', [id]);
    await db.query('DELETE FROM book_genres WHERE book_id = $1', [id]);
  } else {
    const { rows: [row] } = await db.query(`INSERT INTO books
      (title, publisher_id, price, stock, isbn, publication_year, description, preorder_enabled)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, values);
    bookId = row.id;
  }
  for (const name of authors) {
    let { rows: [author] } = await db.query('SELECT id FROM authors WHERE lower(name) = lower($1) ORDER BY id LIMIT 1', [name]);
    if (!author) ({ rows: [author] } = await db.query('INSERT INTO authors (name) VALUES ($1) RETURNING id', [name]));
    await db.query('INSERT INTO book_authors (book_id, author_id) VALUES ($1, $2)', [bookId, author.id]);
  }
  await db.query('INSERT INTO book_genres (book_id, genre_id) SELECT $1, unnest($2::uuid[])', [bookId, genreIds]);
  return findBook(db, bookId);
}

export function adminRoutes(pool) {
  const router = Router();
  router.get('/books', async (request, response) => {
    const query = parseInput(adminCatalogQuery, request.query, 400);
    const { rows: [result] } = await pool.query(`WITH matching AS (
      SELECT b.* FROM books b WHERE b.deleted_at IS NULL AND ($1::text IS NULL
        OR strpos(lower(b.title), lower($1)) > 0 OR strpos(lower(b.isbn), lower($1)) > 0
        OR EXISTS (SELECT 1 FROM book_authors ba JOIN authors a ON a.id = ba.author_id
          WHERE ba.book_id = b.id AND strpos(lower(a.name), lower($1)) > 0))
      ) SELECT ARRAY(SELECT ${bookSummary} FROM matching b JOIN publishers p ON p.id=b.publisher_id
        ORDER BY lower(b.title), b.id LIMIT $2 OFFSET $3) AS items,
        (SELECT count(*)::int FROM matching) AS total`, [query.q || null, query.pageSize, pageOffset(query)]);
    response.json({ ...result, page: query.page, pageSize: query.pageSize });
  });
  router.get('/books/:bookId', async (request, response) => {
    response.json(await findBook(pool, resourceId(request.params.bookId)));
  });
  for (const method of ['post', 'put']) {
    router[method](method === 'post' ? '/books' : '/books/:bookId', jsonBody, async (request, response) => {
      const id = method === 'put' ? resourceId(request.params.bookId) : null;
      const input = parseInput(bookInput, request.body);
      let book;
      try {
        book = await inTransaction(pool, (db) => saveBook(db, id, input));
      } catch (error) {
        if (error.code === '23505' && error.constraint === 'books_isbn_key') {
          throw new Problem(409, 'isbn_taken', 'ISBN уже используется', {
            errors: [{ field: 'isbn', message: 'Этот ISBN уже используется другой книгой, в том числе архивной.' }],
          });
        }
        throw error;
      }
      if (method === 'post') response.status(201).location(location(request, `/books/${book.id}`));
      response.json(book);
    });
  }
  router.delete('/books/:bookId', async (request, response) => {
    const id = resourceId(request.params.bookId);
    const { rowCount } = await pool.query('UPDATE books SET deleted_at = COALESCE(deleted_at, now()) WHERE id = $1', [id]);
    if (!rowCount) throw notFound('Книга не найдена');
    response.status(204).end();
  });
  return router;
}
