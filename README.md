# setup-asterune

GitHub Action that installs the `asterune` CLI and optional export templates.

Downloads the signed channel manifest from `updates.asterune.com` (falling back to the GitHub Pages mirror), verifies its minisign signature against `updates.pub`, validates each archive's size and SHA-256 digest, and caches the installation in the runner tool cache.

```yaml
- uses: AsteruneLabs/setup-asterune@v1
  with:
    version: stable          # stable, beta, nightly, YY.R, or exact version (e.g. 26.1.3)
    templates: linux-x86_64 windows-x86_64

- run: asterune build
- run: asterune export --target linux-x86_64 --out dist
```

## Inputs

| Input | Default | Description |
|---|---|---|
| `version` | `stable` | Channel (`stable`, `beta`, `nightly`), release line (`26.1`), or exact version (`26.1.3`, `26.2.0-beta.2`, `26.2.0-nightly.20261206`). Yanked versions are rejected. |
| `templates` | `""` | Space- or comma-separated export targets to install player and server templates for (`linux-x86_64`, `windows-x86_64`, `macos-aarch64`, `macos-x86_64`). |
| `public-key` | `updates.pub` | Minisign public key used to verify manifests. |
| `update-url` | `https://updates.asterune.com` | Base URL of an alternate update server (`<url>/channels/<channel>.json`). |

## Outputs and Environment

- Outputs: `version`, `channel`, `path` (path to the `asterune` binary), and `cache-hit`.
- Adds the `asterune` binary directory to `PATH`.
- When `templates` is set, exports `ASTERUNE_PLAYER_TEMPLATES` and `ASTERUNE_SERVER_TEMPLATES` for `asterune export`.

## Verification

Manifests must be signed by `updates.pub` (matching `crates/version/updates.pub` in the engine repository), match the requested channel, and not be expired. Downloaded archives are checked against the byte size and SHA-256 hash listed in the manifest. Requests do not send install-count headers, so CI runs are excluded from install metrics.

## Maintenance

- Copy `updates.pub` from the engine repository when initializing or rotating the release key (see [`docs/technical/releasing.md`](https://github.com/AsteruneLabs/asterune/blob/main/docs/technical/releasing.md)).
- Run `npm test` to verify signature checking and version selection against `test/fixtures`.
- Update the `v1` tag on compatible releases.
