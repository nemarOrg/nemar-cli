# Draft: data-plane changes in nemar-cli 0.10.73 (for the EEGDash, nemar-py and nemar-citations maintainers)

Status: draft for the owner to send after 0.10.73 is on production.
Not sent.

Subject: NEMAR data plane changes in 0.10.73 (503 on unreadable manifests, full file list route)

Hello,

The NEMAR data plane (`data.nemar.org` and `api.nemar.org/data`) changes in four ways with release 0.10.73.
None removes a field or a route; two change a status code you may handle today.

1. **A manifest S3 cannot read now answers 503, not 404.**
   `GET /<id>/<version>/manifest.json`, file `GET`/`HEAD` requests under `/<id>/<version>/` and directory listings answer 503 with `Retry-After: 30` and `Cache-Control: no-store` when storage fails for now (an S3 5xx or a network error).
   Retry after the `Retry-After` interval; do not treat the version as missing.
   A 404 "Version not published" still means the manifest is absent.
   On the API host, `GET /datasets/<id>/manifest/<version>` answers the same 503 where it answered 500.

2. **A full file list for large versions.**
   When `manifest.json` answers 413 (more entries than one response holds), its body now carries `full_manifest_url`.
   The new route `GET /<id>/<version>/files.json.gz` answers a 302 to a URL signed for 300 seconds (`Cache-Control: no-store`; follow it, do not store it).
   The document is a JSON array of the same entries `manifest.json` serves (`path`, `size`, `checksum_algorithm`, `checksum`, `bytes_url`, `url`), sent with `Content-Encoding: gzip`.
   Python's `urllib` and raw S3 readers get the gzip bytes and must decompress them; `requests`, browsers and `fetch` decode it for you.
   A transient fault answers 503 with `Retry-After: 30`; a manifest that cannot be listed answers 500.

3. **`metadata.json` caching.**
   A whole `/<id>/metadata.json` answer now sends `Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=86400`, like `page-bundle.json`.
   A degraded one (the manifest unreadable, or pipeline results left out) sends `no-store`; it still answers 200.

4. **Range headers readable cross-origin.**
   File answers (200, 206, 416 and HEAD) now expose `Accept-Ranges`, `Content-Range` and `ETag` to browser code on any origin, and a cross-origin HEAD carries `Access-Control-Allow-Origin: *`.
   A browser request with a multi-range, suffix (`bytes=-N`) or `If-Range` header still fails its preflight; that is tracked in nemarOrg/nemar-cli#2987.

The full entry is in the 0.10.73 CHANGELOG under "Public contract".
Questions to the NEMAR team at the usual address.
