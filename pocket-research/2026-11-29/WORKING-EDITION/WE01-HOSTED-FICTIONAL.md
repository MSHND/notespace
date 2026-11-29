# WE01 hosted fictional candidate | PREPARATION ONLY

No runtime, provisioning, production changes or real-data authorization.

## Isolated deployment configuration (inert; not a live Blueprint)

- Existing workspace pocket, Singapore; separate temporary Render web service named pocket-we01-fictional, actual generated HTTPS hostname verified to match the candidate's restricted onrender.com pattern. Node 24, starter proposed, auto deploy OFF, previews OFF, no custom domain.
- Separate temporary PostgreSQL 18 instance, Singapore, basic_256mb proposed, database pocket_we01_hosted, application role pocket_we01_hosted_user; external IP allowlist empty. Never use existing pocket-postgres or its credentials. Confirm provider allows these exact names and the private hostname before any build or migration. If provider differs, STOP; do not substitute the live DB. No automatic infrastructure creation from this document.
- Source: exact subsequently approved GitHub candidate on development/working-edition; existing main, live service, render.yaml, domain and Project Documents untouched. Build: npm ci && npm run check && npm run sync:production:manifest >/dev/null. Pre-deploy: npm run sync:db:migrate. Start: npm run sync:production.
- Provider supplies RENDER_EXTERNAL_URL and RENDER_GIT_COMMIT; verify actual values, no fabricated provider identity.
- Required environment (all values must be exact at execution; identifiers are placeholders, not credentials):

| Key | Required binding |
| --- | --- |
| NODE_VERSION | 24.14.1 |
| NODE_ENV | production |
| POCKET_SYNC_TRUSTED_ORIGIN | Exact new HTTPS Render origin |
| POCKET_SYNC_RP_ID | Exact hostname of that origin |
| POCKET_SYNC_RP_NAME | Pocket fictional |
| POCKET_SYNC_SERVICE_ROOT | /pocket-sync/v1 |
| POCKET_SYNC_DATABASE_URL | Dedicated private app-role URI only |
| POCKET_ALPHA_ACCESS_SECRET | Independent random >=32 bytes, issued exclusively to approved fictional witness via secret channel |
| POCKET_WE01_HOSTED_FICTIONAL | 1 |
| POCKET_WE01_HOSTED_POLICY_ID | we01-hosted-<fresh UUID> |
| POCKET_WE01_HOSTED_EXPIRES_AT | ISO UTC absolute expiry, at most 2h ahead |
| POCKET_WE01_HOSTED_OWNER_ACCOUNT_ID | Fresh 32-byte random base64url token; one server-authorized synthetic enrollment |
| POCKET_WE01_HOSTED_DB_HOST | Exact dedicated private DB host |

No POCKET_PROJECT_DOCS_* keys, no live app environment group, no secrets in Git/chat/logs/URLs. Existing private-alpha gate is the enrollment admission credential distributed exclusively to the fictional runner. Fixed account key is not a secret or authority itself; existing atomic unique account insert consumes the configured enrollment and prevents a second account. Hosted mode only, bounded expiry, legacy default unchanged; full per-thought production authority and recovery not thereby established.

## Automated verification and approval boundaries

1. Separately approve exact candidate and one GitHub-hosted disposable regression. The exact commit message WE01-HOSTED-PREPARATION-REGRESSION-1 triggers existing static/core plus four prior witnesses and one hosted-policy witness (controlled registration verifier with actual native PostgreSQL race, config, wrong-account and expiry checks; not actual hosted WebAuthn proof). Existing historical oracles and 85/85 evidence retained. No Render deployment or live migration from this step. Preflight fresh ref, exact message/tree, sole workflow, no deployment branch trigger, PG18 loopback empty disposable DB and cleanup.
2. Hosted execution requires separate explicit approval of actual candidate, resource identities, cost cap, lifespan, verified safe secret channel, private DB isolation, distinct DB/app and observer credentials, eligible private runner and teardown. New service creation may trigger initial deployment; approval must cover this, never rely on autoDeploy off to prevent creation-time execution. No public DB exposure. Dedicated witness role pocket_we01_witness: independently verify CONNECT to dedicated DB, USAGE on public schema, SELECT only on relevant Sync tables, no write/ownership/privilege escalation and no real records. No live queries. A private runner connection has NOT been established. Existing GitHub-hosted runner cannot be assumed to reach private Render DB; use existing eligible private route if available, otherwise STOP for a bounded concrete route decision. Do not create recurring job, publicly expose database, copy secrets or bypass independent observation. Render read-only SQL connector is available but cannot by itself supply this test's per-Save private connection. Provider tool support for exact DB name/role, short-lived credentials and safe isolated creation must be verified. No costs incurred during preparation.
3. On eligible private-network runner: exact SHA checkout, Node 24, locked deps, existing playwright-core@1.55.0 and Chromium. Environment only: POCKET_WE01_HOSTED_WITNESS=1, WE01_HOSTED_ORIGIN, WE01_HOSTED_SHA, WE01_HOSTED_POLICY_ID, WE01_HOSTED_ALPHA_SECRET, WE01_HOSTED_READONLY_DB, WE01_HOSTED_DB_HOST, CHROME_BIN. Run once: timeout 330s node --test --test-reporter=tap --test-name-pattern='^WE01 hosted fictional:' pocket-research/2026-11-29/WORKING-EDITION/we01-browser-postgres.test.js. Capture private TAP, expose only fixed labels and counts, fail unless one actual PASS, zero failures/skips/cancelled/todo. No real account/passkey. Test verifies actual HTTPS certificate, exact commit response header, secure headers/cookie, denied anonymous API/cross-origin, single owner, independent native accepted receipts and A-B-A visible paper lifecycle using same writing witness. Private read-only connection ensures no observer write. Test expiry at actual boundary and alternate-host/Project Documents path denial, hosted withdrawal/negative authority checks still require exact eligible execution design; do not infer them from local positives. Verify no plaintext/key material in retained logs; cleanup isolated resources and synthetic credentials upon terminal evidence, no automatic rerun.
4. Stable address remains https://pocket.murrayhenderson.com.au. Actual custom domain binding and Project Documents endpoint/routing are not verified; no DNS change. Later separately authorized minimal safe cutover, new personal enrollment only after clean data/recovery, authority and real readiness. Fictional passkeys and data not migrated to personal Pocket. No release promotion.

All source inert and untested. No claim that hosted candidate is eligible or deployed. Preserve all historic and substantive safeguards.
