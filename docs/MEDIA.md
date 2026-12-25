# Media library

Open **Workspace → Media library** at `/media`. Drag files into the upload dialog or use the file picker. The web app uploads one file at a time. If a batch stops, it keeps the remaining files in the dialog. Review the selected audience before retrying.

| View      | Contents                                                         |
| --------- | ---------------------------------------------------------------- |
| All files | Everything you can open in the library                           |
| Personal  | All your uploads, including files you shared                     |
| Team      | Files shared with a team you belong to and your own team uploads |
| Public    | Workspace uploads that anyone with the link can open             |

Files start private. Click a file to change access or delete it. Only the uploader can make these changes. Team sharing checks current membership on each request. The uploader keeps access after leaving the team. A deleted team leaves its files private.

Use the link icon on a public file to copy its absolute URL. **Replace link**, switching to private or team access, and deletion all invalidate the old URL. Public links have no expiration. They expose the original file, including metadata such as photo location. Copies already downloaded cannot be revoked. Documents download as attachments. Public raster images can be embedded by URL.

Search filenames, filter by image or document, and sort by file size, name, upload date or MIME type. The browser remembers the grid or list preference. Usage counts and bytes cover your uploads and the whole workspace, including private files. Access to aggregate totals does not grant access to private filenames or contents.

## Administration

- **Media library → Storage limit** requires an interactive owner session. Enter MiB, clear for unlimited (the default), or enter zero to pause uploads. Lowering the limit never deletes files. Quota admission is serialized in PostgreSQL across API replicas. The cap covers original media library bytes. Project files, receipts, backups and temporary writes have separate storage needs.
- Supported formats are PNG, JPEG, GIF, WebP, PDF, DOCX, XLSX, PPTX, ODT, ODS, ODP, UTF-8 TXT and CSV. The per-file ceiling is the smaller of `MAX_UPLOAD_MB` and 64 MiB. The image limit is 40 million pixels across frames. SVG, HTML, executables and general archives are excluded.
- Owner, admin and member system roles receive all three permissions. Review publishing rights before rollout. Custom roles and guests require explicit grants. Use `media:read` for browsing, add `media:write` to manage your uploads and add `media:publish` for public URLs. A change to role permissions does not revoke existing links. Review shared files with staff before offboarding.
- Set `APP_URL` to the public HTTPS origin. Keep the underlying volume or bucket private and restrict backup access. Avoid logging public URL paths or caching file responses in reverse proxies. Leave room for staging and backups. Monitor storage errors including `media_cleanup_failed`.
- Portable backups with files include originals and limits. **Restored public files become private** to prevent reactivating revoked links. Republish intentionally and update any embedded URLs. For large libraries plan database dumps and synchronized private object backups before hitting the portable archive's 100 MiB combined attachment limit. A raw database rollback can restore old links.
- The library uses the deployment's existing storage driver. Changing drivers requires copying and verifying objects first. For future independent S3 offload, use a private bucket, copy by immutable key, verify checksums and test rollback before switching reads. Keep public links behind the API for revocation.
- File format checks do not scan for malware. For untrusted contributors, add quarantine and antivirus scanning before publication. For high traffic, add bounded streaming reads and a thumbnail cache with authorization on every request.

## API and MCP

See `/api/docs` for REST operations. Use multipart `POST /api/v1/media` with one `file` and optional `visibility` and `teamId`. Changing access requires the latest revision. Treat a conflict as a reason to refresh the item. `PUT /api/v1/media/limit` takes `limitBytes` as an integer or null.

Use [a personal connection or scoped key](REMINDERS-AND-MCP.md) with the native MCP server. The stdio bridge uses the same tools. Existing keys need explicit media scopes.

| Tool           | Inputs and behavior                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `list_media`   | Optional view, kind, search, sort, order, offset and limit (up to 100). Returns matching items, team choices and usage.             |
| `get_media`    | File ID and optional byte offset. Decode each base64 chunk separately and follow nextOffset until null.                             |
| `upload_media` | Filename in name, dataBase64, optional visibility and teamId. Up to 1 MiB within the MCP request budget. Use REST for larger files. |
| `share_media`  | ID, revision, visibility and teamId for team access. Publishing again creates a new URL.                                            |
| `delete_media` | ID and revision. Permanently removes your upload.                                                                                   |

Grant publishing only to trusted integrations. Treat file contents as untrusted data. Confirm the intended audience before asking an agent to share files.
