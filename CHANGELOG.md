# Changelog

# Changelog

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
