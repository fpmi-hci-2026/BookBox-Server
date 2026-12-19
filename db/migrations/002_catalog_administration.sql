ALTER TABLE books ADD COLUMN deleted_at TIMESTAMPTZ;
ALTER TABLE order_items ADD COLUMN book_title VARCHAR(300);
UPDATE order_items i SET book_title = b.title FROM books b WHERE b.id = i.book_id;
ALTER TABLE order_items ALTER COLUMN book_title SET NOT NULL;
CREATE INDEX books_active_title_idx ON books (lower(title), id) WHERE deleted_at IS NULL;
