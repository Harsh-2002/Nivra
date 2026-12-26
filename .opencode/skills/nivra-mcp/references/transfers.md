# Transfer only the requested file

- Use `file_transfer` with the exact item ID to download an original. For scans or comics, use the original or reader when no text is extractable.
- Use `upload_transfer` with `target: "upload-book"` for Book imports. For Artifact or note attachment uploads up to 1 MiB, `upload_file` accepts base64; otherwise use `upload_transfer`. Pass the relevant `noteId` for an attachment.
- An explicit Artifact upload saves the file. Use `create_page` only when the user asks for a private Page.
- Follow the returned method, content type, and form fields. Verify the URL is on the same HTTPS instance and use the current connection's bearer authorization. If the client cannot pass it securely, use the Nivra browser UI. Do not extract a token or put it in a URL.
