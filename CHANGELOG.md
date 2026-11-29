# Changelog

## 0.4.0

- **Added:** `configs` command. It fetches the tool configs published for your project
  (`pint.json`, `phpstan.neon`, `.oxlintrc.json`, `.gitleaks.toml`) and writes them into the
  repository root. You publish them in the project's Settings, under Manage configs.
  `sync` is unchanged: it still only manages hooks.
- A file that is missing is created, one that matches the current revision is left alone, and an
  unmodified older revision is updated. A file that matches none of the revisions (edited by hand)
  is skipped and the command exits with an error. The comparison ignores line endings and needs
  no lock file, so it behaves the same for every teammate and in CI.
- `configs --force` overwrites files with local changes after backing them up to
  `<git-dir>/hookify/backups/<timestamp>/`. `configs --check` writes nothing and exits with an
  error if anything differs. The two cannot be combined.
- Only a fixed list of file names in the repository root can be written. Every target is
  validated before the first file is touched, so a bad entry never leaves a half-updated repository.
- This relies on the server providing `GET /api/v1/configs`. Against an older server `configs`
  fails with `Configs request failed: 404` and changes nothing; `sync` is not affected.
- Internal: the manifest and configs requests share one request helper in `api.js`; the error for a
  failed manifest request is unchanged. Removed a duplicated block inside `analyze` (no change in behavior).

## 0.3.0

- **Changed:** `sync` removes the hooks it installed only when the project was deleted.
  Before, any `401` removed them, so a mistyped token, or a token that had just been
  regenerated, wiped working hooks. Now a replaced token or a token the server doesn't
  recognize leaves your hooks alone and tells you what to check, including which server
  was used.
- This relies on the server reporting why it rejected a token (the `reason` field of the
  `401` response; hookify.to does). Against an older server every rejection is treated as
  "not recognized": your hooks are kept, and a deleted project's hooks are no longer
  removed automatically.

## 0.2.1

- Fix: `sync` removes a Hookify-managed hook again when every check of that type is disabled.
- Add `--version` (`-V`) and `--help` (`-h`). Unknown commands now print the usage to stderr and exit with an error.

## 0.2.0

- **Breaking:** the default API is now `https://hookify.to/api/v1` (was `https://hookify.dev/api/v1`).
  If you relied on the old default, set `HOOKIFY_API`.
- `sync`: new, clearer output, plus `--quiet` and `--verbose`.
- Generated hooks: one line per passing check, output only for a failing one, and a check
  that every tool is installed before anything runs.
- `analyze`: new report layout; flags git hooks that call a tool which isn't installed.
- `migrate oxfmt`: new output; messages from git, npm and oxfmt no longer leak into the terminal.
- Hooks are written even if `.git/hooks` does not exist.