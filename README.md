# rpforge

React Portal from the terminal. `rpforge` (alias `rpf`) keeps instance profiles and sign-in for ServiceNow instances
running React Portal, checks an instance's health, and runs the Forge MCP server for Claude Code and Claude Desktop.
Workspace commands (`pull`, `status`, `push`, …) and `init` come in later releases.

Needs Node 24 or newer, and React Portal on the instance with Forge enabled (`x_312987_portal.forge.mcp.enabled`).

```sh
npm i -g rpforge
rpforge auth add dev --instance dev12345 --kind oauth-code
rpforge auth login dev
rpforge doctor
claude mcp add forge -- rpforge mcp --profile dev
```

## Profiles

| Command | What it does |
|---|---|
| `rpforge auth add [name]` | Instance and sign-in, asked step by step or given as flags; verified against the instance |
| `rpforge auth list` | Profiles, the default (`*`), token state. Never secrets |
| `rpforge auth use <name>` | Sets the default profile |
| `rpforge auth remove <name>` | Deletes a profile and its secrets (`--yes` without a terminal) |
| `rpforge auth login [name]` | `oauth-code`: browser sign-in with PKCE. Other OAuth kinds: gets a token now |
| `rpforge auth logout [name]` | Revokes and forgets cached OAuth tokens |
| `rpforge auth status [name]` | Which profile and why, the sign-in, who Forge runs as |

Sign-in kinds: `basic`, `oauth-password`, `oauth-client`, `oauth-code`, `bearer`, `apikey`, `mtls`, `session`.
Secrets are read from stdin (`--password-stdin`), an environment variable (`--password-env NAME`), a `.env` file
(`--from-env-file`) or a hidden prompt, never from a plain flag.

Profiles live in `~/.rpforge/config.json` (`RPFORGE_HOME` moves it). Secrets and OAuth tokens live in
`~/.rpforge/credentials.enc`, encrypted with AES-256-GCM under a key kept in the OS keyring (Windows Credential
Manager, macOS Keychain, Linux Secret Service). Without a keyring (CI, containers), set `RPFORGE_KEY_SOURCE=env` and
`RPFORGE_ENCRYPTION_KEY` (32 random bytes, base64), or skip profiles entirely: `RP_INSTANCE`, `FORGE_AUTH`, `RP_USER`,
`RP_PASSWORD`, `RP_TOKEN`, … in the environment are a complete configuration.

Which profile a command uses: `--profile`, else `RPFORGE_PROFILE`, else (inside a workspace) the profile whose
instance the workspace tracks, else the default.

## Agents and CI

`--json` prints one JSON document on stdout. `--no-interactive` never prompts. `--yes` accepts confirmations.

| Exit code | Meaning |
|---|---|
| 0 | ok |
| 1 | refused, failed, or a check that isn't ok |
| 2 | usage or missing input |
| 3 | sign-in (401, login required, the credential store) |
| 4 | Forge is switched off on the instance, or the instance is incompatible |
| 5 | network |

## License

MIT for this package. React Portal itself (the ServiceNow application) is a separate, proprietary product.
