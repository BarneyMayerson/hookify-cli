# Changelog

## 0.6.0
 
- **Added:** support for the three Mago checks (`mago lint --staged`, `mago fmt --check`,
  `mago analyze --staged`). The hook looks for the `mago` binary on the `PATH` before it runs
  anything, and the install hint says to install Mago, pin its version and keep it on the `PATH`.
  A Composer-only install (`vendor/bin/mago`) is not enough, and the Composer wrapper downloads
  the binary on its first run, which must not happen inside a commit.
- **Fixed:** when several checks share one tool, a missing tool is now reported once. With the
  three Mago checks enabled and no `mago` installed, the same message used to be printed three
  times.

## 0.5.1

- Fix: `configs` compared files differently from the server. The server treats content that
  differs only in line endings or in the number of trailing newlines as identical, but the CLI
  ignored only `CRLF`, so a local file without a final newline, or with extra ones, counted as
  changed by hand and was skipped (and an unmodified older revision with such a difference was
  not updated). Both sides now normalize to LF line endings and exactly one trailing newline
  before hashing. Blank lines inside the file and trailing spaces still count as changes.

## 0.5.0

- **Added:** choose the config file name. For tools that read several file names the project owner
  picks the one the repositories use in the dashboard, and `configs` writes the file under that
  name: `phpstan.neon`, `phpstan.neon.dist` or `phpstan.dist.neon` for PHPStan, `.oxlintrc.json` or
  `.oxlintrc.jsonc` for oxlint, and several for Prettier and commitlint.
- **Added:** Prettier (`.prettierrc.json`, `.prettierrc`, `.prettierrc.yaml`, `.prettierrc.yml`,
  `.prettierrc.json5`, `.prettierrc.toml`) and commitlint (`.commitlintrc.json`, `.commitlintrc`,
  `.commitlintrc.yaml`, `.commitlintrc.yml`). Only formats that tools read as data are supported.
  Configs that are executed as code (`eslint.config.js`, `prettier.config.js`,
  `commitlint.config.js`, `oxlint.config.ts` and the like) are deliberately left out.
- **Added:** `configs` warns about other config sources of the same tool that may take precedence:
  another file name of the same tool, a `"prettier"` key in `package.json`, or a
  `GITLEAKS_CONFIG` / `GITLEAKS_CONFIG_TOML` variable. The managed file is still written; the
  command exits with an error, also with `--check`, and never deletes anything. This is what you
  will see after the project owner switches to another file name, because the old file stays.
- **Changed:** a tool this CLI does not know is skipped with a hint to update, the other configs
  are applied, and the command exits with an error. Before, it stopped and wrote nothing, so a
  newer server offering a new tool broke `configs` for everyone on an older CLI. A name that does
  not belong to its tool is still refused, and then nothing is written.
- **Security:** names and paths received from the server are quoted before they are printed, so
  control characters cannot reach the terminal, and the types of every entry in the response are
  checked.
- Needs a server that provides the chosen file names (hookify.to does). Against 0.4.0 a project
  that picked a non-default file name makes `configs` stop with `Refusing to write ...`: update to
  0.5.0 with `npx hookify-cli@latest configs`.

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
