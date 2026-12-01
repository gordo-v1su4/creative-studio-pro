Replies captured from the media gateway (media.v1su4.dev) on 2026-12-01 for one probe object under
`tests/` in the `creative-studio-pro` bucket (put, ranged read, delete; the probe was deleted after).

- `gateway-upload.json`: `POST /upload` with `bucket`, `folder` = the key's folder and `preserveFilename=true`.
- `gateway-delete.json`: `DELETE /objects/<bucket>/<key>`.
- `GET /files/<bucket>/<key>` answers `302` to `https://s3.v1su4.dev/<bucket>/<key>`, which honours `Range`
  (`206`, `content-range: bytes 100-199/4096`) and answers `404` for a missing key.

`../review-room/version-media.json` is `GET /api/v1/versions/{id}/media` for TR130 shot BLR_TR130_DRP_0010,
with the presigned query strings redacted.
