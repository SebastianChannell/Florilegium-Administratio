# Administratio — Sacrum Florilegium

A separate, **private** administration frontend for the existing Librarium Supabase database. The visual design mirrors Orarium and Librarium: purple-on-near-black, serif headings, off-canvas search, expandable alphabetical classifications, and book selection into an editable metadata pane.

This project does **not** replace or modify the existing public Librarium app, R2 bucket, imports, or GitHub repositories. The book-saving PostgreSQL function was installed in the existing Supabase project on 2026-11-12; the migration is included in `sql/` for review and reproducibility.

## Features

- Read actual books, authors, classifications, and join tables from existing Supabase tables.
- Collapsible classifications, including a temporary **Unclassified** group for newly imported books missing a category.
- Search title or author; select a book to edit.
- Edit title, associated existing authors, associated classifications, publishing status, language, edition year, plus advanced metadata (publisher, notes, subjects, pages, etc.).
- Preserve read-only slug and R2 key so imports remain intact.
- Transaction-safe Supabase RPC `admin_save_librarium_book` updates the book and both relationship sets in one operation, with optimistic concurrency to avoid silently overwriting another editor's changes.
- No direct Supabase browser access; all operations use a server-only secret.
- Defense-in-depth authentication: every `/api/*` operation verifies the **Cloudflare Access JWT signature**, issuer, audience, expiry, and an explicit administrator email allowlist. Missing settings **fail closed**.
- Existing Librarium's import and catalog rebuild endpoints remain unchanged. Publishing or editing a book may require running **Rebuild index** in public Librarium to refresh its snapshot.

## Deployment: steps remaining

### 1. Create a private GitHub repository

Create `Florilegium-Administratio` (private) and upload the *contents* of this project folder, preserving `public`, `src`, `sql`, `package.json`, and `wrangler.jsonc`. The connected GitHub tool currently does not support creating a repository, so this step must be done by the repository owner.

### 2. Deploy a Worker

Follow Cloudflare Workers → Create application and connect the new GitHub repository to a Worker called `florilegium-administratio`. This repository uses Wrangler, matching Librarium (`wrangler.jsonc`, `src/index.js`, `public/`). You can also deploy from a local computer with Node.js:

```sh
npm install
npx wrangler deploy
```

Attach `admin.sacrumflorilegium.com` as its custom domain once Access is configured.

### 3. Protect **the entire Worker** with Cloudflare Access, *before using the editor*

In Workers & Pages → `florilegium-administratio` → Access, enable Worker-level protection and allow **only the email address(es)** that should administer the database. Confirm **both custom domain and workers.dev / preview endpoints** require authentication. [Cloudflare's Worker Access guide](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

Record the Access application **AUD tag** and the Access **team domain** (`<team>.cloudflareaccess.com`).

### 4. Set environment variables and secret

Workers → Settings → Variables and Secrets:

| Variable | Type | Value |
| --- | --- | --- |
| `SUPABASE_URL` | Plain environment variable (already in wrangler.jsonc) | `https://gqqzogtrywuvomzmapgf.supabase.co` |
| `ACCESS_TEAM_DOMAIN` | Environment variable | Your `<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | Environment variable | The Access application AUD tag |
| `ADMIN_EMAILS` | Environment variable | Exact allowed email addresses, separated by commas |
| `SUPABASE_SECRET_KEY` | **Secret** | The existing server-side Supabase `sb_secret_…` key (can be the same one your Librarium Worker uses) |

**Do not commit secrets to GitHub or put them in `public/`.** The Worker fails closed until the Access and email variables exist. The secret is read only on the server and is used via `apikey`, matching your existing Librarium integration. The Access team domain and AUD are not passwords, but their server settings are intentionally outside the checked-in project.

### 5. Confirm the database save function

Already installed in the existing Supabase project `Librarium`, so no need to rerun it. The source migration is `sql/001_admin_save_librarium_book.sql`.

It uses `SECURITY INVOKER`, with `EXECUTE` denied to `PUBLIC`, `anon`, and `authenticated`, and granted only to `service_role`.

### 6. Test before normal editing

1. Open the deployed URL and authenticate via Access.
2. Verify all 105 books and classification groups load.
3. Select a book, change a harmless metadata field, save, and verify the result in Supabase.
4. Change the value back and save again.
5. Open the site in a private browser session and ensure Access blocks it until sign-in.
6. Rebuild the public Librarium index after editing, so the public reader receives the changed metadata.

## Local development

```sh
npm install
npm run check
npm run dev
```

Without Cloudflare Access credentials, `/api/*` will intentionally return an error. Do not disable the server-side verification to speed up testing. Do not expose this Worker to the public internet while allowing privileged access.

## Security and architectural notes

- The public frontend contains **no** private records or API credentials.
- API endpoints use `Cache-Control: no-store`, deny cross-origin writes, and accept a small allowlisted request body.
- `books.r2_key`, slug, file hash, and ingest state are read-only to protect existing import processes.
- The separate editor does not modify public Librarium/Orarium sources.
- Authors must already exist in the `authors` table before attaching them. Adding new author records can be built as a follow-up.
- The public catalog snapshot is not automatically rebuilt by this MVP; use the existing Librarium **Rebuild index** control.
- SQL updates fail if another process has changed a book since it was loaded; reload the record and reconcile changes instead of overwriting.
