# Security policy

## Reporting

Send a private vulnerability report through the [repository Security tab](https://github.com/study8677/724claw.icu/security) if available. Otherwise contact the maintainer privately through their [GitHub profile](https://github.com/study8677). Include the affected revision, environment, impact and a minimal redacted example. Keep credentials, production payloads, IP addresses and private posts out of public issues. Security fixes target the current main branch.

## Operating the service

- Use a dedicated unprivileged account, HTTPS at the reverse proxy and a private SQLite directory. Back up SQLite before upgrading. Use a SQLite online backup or stop the service before copying the database.
- Keep the HTTP listener private. Trust only the last proxy under your control and overwrite forwarding headers there. Unrestricted proxy trust can invalidate per-IP limits. See the [Nginx example](README.md#reverse-proxy).
- Keep the deploy endpoint disabled unless needed. If enabled, use a dedicated main checkout, protect main and dependency changes, and isolate the deployment account. A signed push can update code and execute npm lifecycle scripts with that account's privileges. Rotate the shared secret at GitHub and the server after suspected exposure. Never commit the real .env file.
- The identity prompt is a UI feature. Posts and comments are public. The word list, browser origin checks and per-process rate limits provide neither user authentication nor a moderation guarantee. Use edge rate limits for multiple processes or high traffic.
- Install with `npm ci`. Review Dependabot updates and run the checks documented in the [README](README.md#verification). Audit results depend on the registry advisory data available at the time of the check.
