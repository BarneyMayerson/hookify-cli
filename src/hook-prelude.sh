# --- Hookify runtime helpers (shared by every generated hook) ---------------

HOOKIFY_OUT=$(mktemp "${TMPDIR:-/tmp}/hookify.XXXXXX") || exit 1
trap 'rm -f "$HOOKIFY_OUT"' EXIT

# Git sends hook output to stderr, so that is the stream to test.
if [ -t 2 ] && [ -z "${NO_COLOR:-}" ]; then
  C_OK=$(printf '\033[32m')
  C_FAIL=$(printf '\033[31m')
  C_DIM=$(printf '\033[2m')
  C_OFF=$(printf '\033[0m')
else
  C_OK=''
  C_FAIL=''
  C_DIM=''
  C_OFF=''
fi

case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
  *UTF-8* | *utf-8* | *UTF8* | *utf8*)
    SYM_OK='✔'
    SYM_FAIL='✖'
    ;;
  *)
    SYM_OK='+'
    SYM_FAIL='x'
    ;;
esac

HOOKIFY_MISSING=0

# hookify_missing <tool> <how to install it>
hookify_missing() {
  printf '%s%s%s %s is not installed\n' "$C_FAIL" "$SYM_FAIL" "$C_OFF" "$1" >&2
  printf '%s  Fix: %s\n  Or disable this check in the Hookify dashboard and run: npx hookify-cli sync%s\n' \
    "$C_DIM" "$2" "$C_OFF" >&2
  HOOKIFY_MISSING=1
}

hookify_abort_if_missing() {
  if [ "$HOOKIFY_MISSING" = 1 ]; then
    printf '\nCommit aborted.\n' >&2
    exit 1
  fi
}

# hookify_run <label> <function> [hook arguments...]
# Runs a check with its output captured: silent on success, shown on failure.
hookify_run() {
  hr_label=$1
  hr_fn=$2
  shift 2

  hr_start=$(date +%s)

  if "$hr_fn" "$@" >"$HOOKIFY_OUT" 2>&1; then
    hr_secs=$(($(date +%s) - hr_start))
    if [ "$hr_secs" -ge 1 ]; then
      printf '%s%s%s %s %s(%ss)%s\n' "$C_OK" "$SYM_OK" "$C_OFF" "$hr_label" "$C_DIM" "$hr_secs" "$C_OFF"
    else
      printf '%s%s%s %s\n' "$C_OK" "$SYM_OK" "$C_OFF" "$hr_label"
    fi
  else
    printf '%s%s%s %s\n' "$C_FAIL" "$SYM_FAIL" "$C_OFF" "$hr_label" >&2
    sed 's/^/  /' "$HOOKIFY_OUT" >&2
    printf '\n%s failed. Commit aborted.\n' "$hr_label" >&2
    exit 1
  fi
}
