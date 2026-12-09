# Tributary Azure App Service deployment notes

## Deployment layout
The pipeline deploys one ZIP whose root contains:
- `src/index.js` (copied from repository `server/src/index.js`)
- `package.json` (copied from repository root)
- `node_modules/`
- `web/Tributary.html` and all portal assets
- `sql/` (operator reference scripts)

The Express server serves `web/` at `/` and exposes the API under `/api`.

## Azure DevOps prerequisites
- Azure Resource Manager service connection: `Tributary-service-connection`
- Variable group: `tributary-prod`
- Variable in that group: `TRIBUTARY_APP_NAME` (the exact Linux Web App name)
- Environment: `tributary-prod` (optional approval check)

## Linux App Service configuration
Keep the application `package.json` in the repository root. Run `npm install` from the repository root for local development. The pipeline copies `server/src/` into the deployment ZIP as `/src` and copies the root `package.json` to the ZIP root. Set the runtime stack to Node.js 20 LTS and configure these application settings:
- `NODE_ENV=production`
- `WEBSITE_NODE_DEFAULT_VERSION=~20`
- `PGHOST=<Azure PostgreSQL server hostname>`
- `PGPORT=5432`
- `PGDATABASE=<database name>`
- `PGUSER=<application database user>`
- `PGPASSWORD=<secret>`
- `PGSSLMODE=require` (confirm the PostgreSQL client SSL configuration for your server)
- `ENTRA_TENANT_ID=<tenant GUID>`
- `ENTRA_PORTAL_CLIENT_ID=<API audience/client ID>`
- `AUTH_DEV_BYPASS=false`

Do not put database passwords or other secrets in YAML or source control. Store them in App Service Configuration, preferably using Key Vault references.

## Important application configuration check
The supplied server code uses PostgreSQL connection settings from `PGHOST`, `PGPORT`, `PGDATABASE`, and `PGUSER`. Before production, verify the PostgreSQL TLS configuration in `server/src/db.js`; `PGSSLMODE` is not currently explicitly consumed by that file. Also verify the Entra app registration, API audience, app roles, and token issuance against the authentication code.

## Deployment behavior
The pipeline installs production npm dependencies into the ZIP on an Ubuntu agent, so App Service does not need to run an Oryx build during ZIP deployment. The startup command is `node src/index.js`.
