ALTER TABLE pages ADD COLUMN reader_metadata TEXT;
ALTER TABLE book_annotations ADD COLUMN reader_metadata TEXT;

CREATE UNIQUE INDEX pages_reader_source_idx
  ON pages(owner_id, json_extract(reader_metadata, '$.sourceId'))
  WHERE reader_metadata IS NOT NULL;
