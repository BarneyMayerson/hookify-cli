// Terminal output helpers for hookify-cli. Zero dependencies.

function supportsColor() {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return process.env.FORCE_COLOR !== '0';
  return Boolean(process.stdout.isTTY) && process.env.TERM !== 'dumb';
}

const colorOn = supportsColor();

const wrap = (open, close) => (text) =>
  colorOn ? `\x1b[${open}m${text}\x1b[${close}m` : String(text);

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  cyan: wrap(36, 39),
};

const unicode =
  process.platform !== 'win32' ||
  Boolean(process.env.WT_SESSION) ||
  process.env.TERM_PROGRAM === 'vscode';

const S = unicode
  ? { ok: '✔', fail: '✖', info: '·', item: '•' }
  : { ok: '√', fail: '×', info: '-', item: '*' };

let quiet = false;

/** In quiet mode only warnings and errors are printed. */
export function setQuiet(value) {
  quiet = Boolean(value);
}

// A "working" line is printed without a newline on a TTY and replaced by
// the next line that is printed.
let pending = false;

function clearPending() {
  if (!pending) return;
  process.stdout.write('\r\x1b[2K');
  pending = false;
}

const out = (line) => {
  if (quiet) return;
  clearPending();
  console.log(line);
};

const lines = (text) => (Array.isArray(text) ? text : String(text).split('\n'));

const withDetail = (stream, line, detail) => {
  clearPending();
  stream(line);
  if (detail) {
    for (const l of lines(detail)) stream(`  ${c.dim(l)}`);
  }
};

export const ui = {
  heading: (msg) => out(c.bold(msg)),
  section: (msg) => out(`\n${c.bold(msg)}`),
  ok: (msg) => out(`${c.green(S.ok)} ${msg}`),
  info: (msg) => out(`${c.dim(S.info)} ${c.dim(msg)}`),
  item: (msg) => out(`  ${c.dim(S.item)} ${msg}`),
  step: (n, msg) => out(`  ${c.dim(`${n}.`)} ${msg}`),
  cmd: (msg) => out(`  ${c.dim('$')} ${msg}`),
  detail: (text) => lines(text).forEach((l) => out(`  ${c.dim(l)}`)),
  block: (text) => lines(text).forEach((l) => out(`  ${l}`)),
  done: (msg) => out(`\n${msg}`),
  working: (msg) => {
    if (quiet || !process.stdout.isTTY) return;
    clearPending();
    process.stdout.write(c.dim(`${S.info} ${msg}...`));
    pending = true;
  },
  warn: (msg, detail) => withDetail(console.warn, `${c.yellow('!')} ${msg}`, detail),
  fail: (msg, detail) => withDetail(console.error, `${c.red(S.fail)} ${msg}`, detail),
};

export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** https://hookify.to/api/v1 -> hookify.to */
export function hostOf(apiBase) {
  try {
    return new URL(apiBase).host;
  } catch {
    return apiBase;
  }
}

/** https://hookify.to/api/v1 -> https://hookify.to */
export function webUrlOf(apiBase) {
  return apiBase.replace(/\/api\/v\d+\/?$/, '');
}