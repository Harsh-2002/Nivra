CREATE TABLE books (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  format TEXT NOT NULL CONSTRAINT books_format CHECK(format IN ('pdf', 'epub', 'md', 'txt', 'html', 'docx', 'cbz')),
  size_bytes INTEGER NOT NULL CONSTRAINT books_size CHECK(size_bytes > 0),
  sha256 TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  tags TEXT NOT NULL DEFAULT '[]',
  collections TEXT NOT NULL DEFAULT '[]',
  favorite INTEGER NOT NULL DEFAULT 0,
  reader_metadata TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX books_owner_sha256_idx ON books(owner_id, sha256);
CREATE INDEX books_owner_updated_idx ON books(owner_id, updated_at DESC, id);

CREATE TABLE book_progress (
  book_id TEXT PRIMARY KEY NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  location TEXT NOT NULL,
  percent REAL NOT NULL CONSTRAINT book_progress_percent CHECK(percent BETWEEN 0 AND 100),
  updated_at INTEGER NOT NULL
);

CREATE TABLE book_annotations (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  location TEXT NOT NULL,
  quote TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX book_annotations_book_created_idx ON book_annotations(book_id, created_at, id);
