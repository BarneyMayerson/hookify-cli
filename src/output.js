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

const out = (line) => {
  if (!quiet) console.log(line);
};

const withDetail = (stream, line, detail) => {
  stream(line);
  if (detail) stream(`  ${c.dim(detail)}`);
};

export const ui = {
  heading: (msg) => out(c.bold(msg)),
  ok: (msg) => out(`${c.green(S.ok)} ${msg}`),
  info: (msg) => out(`${c.dim(S.info)} ${c.dim(msg)}`),
  item: (msg) => out(`  ${c.dim(S.item)} ${msg}`),
  done: (msg) => out(`\n${msg}`),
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