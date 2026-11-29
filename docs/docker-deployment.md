# Docker build and runtime guide

## Image contract

The root build context uses `server/Dockerfile`:

1. A Node 24 Alpine build stage installs the Web lockfile with `npm ci` and creates `web/dist`.
2. The runtime stage installs only production server dependencies, copies the server source and built dashboard, runs as the unprivileged `node` user, and exposes port 3000.
3. PID 1 is `node worker/combined-host.mjs`. The supervisor starts the API/Web process and the data-request worker as separate children; an unexpected child exit stops its sibling and fails the container. Worker retry sleeps are abortable so SIGTERM can reach storage/database cleanup before the supervisor timeout.
4. The supervisor strips owner/JWT credentials from the worker environment and strips object-storage settings from the API environment. Do not add secrets to Docker build arguments or image layers.
5. Docker `HEALTHCHECK` calls `/healthz`, which is liveness only. `/readyz` is a separate readiness gate for the current schema, migration ledger and configured owner authentication.

The Docker context is intentionally constrained by the root `.dockerignore`: `.env*`, `node_modules`, Android/Gradle files, Firebase client configuration, APK/AAB files, signing keystores, PEM/PFX files, service-account JSON, local build output, reference APKs and analysis artifacts are excluded. `server/test/docker-context.test.mjs` protects the sensitive exclusions.

## Local build validation

From the project root, after Docker Engine is installed and running:

```powershell
cd 'D:\hirmand\my mobile tracker'
docker version
docker build --file server/Dockerfile --tag mobile-tracker:local .
docker image inspect mobile-tracker:local --format '{{.Os}}/{{.Architecture}} {{.Size}}'
```

Do not pass `.env` values, passwords, JWT secrets, Firebase service-account JSON, storage credentials or signing material as build arguments. Runtime secrets belong in the deployment platform's secret environment, never in the image. No local Docker Engine/CLI was available in the current validation environment, so no image build or image-inspection success is claimed.

## Runtime and migration orchestration

- The image does **not** run migrations automatically at startup. This is intentional: migration timing must remain an explicit operator action after a provider-native database backup is verified.
- The API and worker share `DATABASE_URL`/database TLS settings. Worker-only polling and object-storage configuration are isolated from the API; owner authentication/JWT configuration is isolated from the worker.
- Configure the platform-provided `PORT` (3000 by default). Keep PostgreSQL on its private network; do not enable public database access to make a local workstation migration possible.
- `/healthz` returning 200 means only that the API HTTP process is alive. API `/readyz` returning 200 is required before accepting traffic; it checks required schema relations, indexes/columns/constraints, active owner authentication and the exact ordered source migration version/SHA-256 ledger (no missing, drifted or extra entries). The combined deployment does not expose a separate worker HTTP port: the worker independently checks its 25 required relations and the same exact 18-entry version/checksum manifest (`0001–0018`) before processing jobs, logs `schema_migrations_pending` while paused, and is supervised as a child process. The worker `/readyz` HTTP endpoint belongs only to the retained legacy split-worker host and is not part of this Docker image.
- Run `node db/migrate.mjs` only from a runtime environment that can reach the private database and only after backup verification. On the Alpine Liara image, open `liara app shell --app <APP_NAME> --command /bin/sh` (the default `/bin/bash` is absent), then run the migration command inside that shell. The runner uses lexical migration ordering, SHA-256 checksums, a migration ledger and PostgreSQL advisory locking; it fails closed on changed checksums or ledger versions absent from the source. It is not a startup hook.
- After migrations and owner bootstrap, verify API `/readyz` and inspect worker startup logs for the schema-ready state (absence of `schema_migrations_pending` plus the worker started message). Do not probe a separate worker `/readyz` port in the combined image; it is not exposed or started. A healthy `/healthz` must not be used as evidence that migrations are current.

For Liara-specific environment setup, private networking, backup gate and post-deployment checks, see [liara-deployment.md](./liara-deployment.md). For Android device acceptance and original-key Release requirements, see [qa-plan.md](./qa-plan.md).
