# Security Policy

- Do **not** open public issues containing API keys, session tokens, or license keys.
- `orange-peek-mcp` enforces HTTPS for all non-localhost gateway URLs.
- API keys stored by `orange-peek-mcp setup` are written to `~/.orange-peek/config.json` with mode `0600`.
- One-time takeover tokens are cryptographically random (128-bit) and permanently return `HTTP 410 Gone` after completion, revocation, or expiry.
- To report a vulnerability, please open a private security advisory in GitHub.
