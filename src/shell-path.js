// LAVISH-FORK: spell a path for a command the agent copies out of CLI output into Git Bash or
// PowerShell. Upstream prints it bare, and then Git Bash eats the backslashes of any Windows path and
// every shell splits one at a space, such as D:\Skills setup\report.html.
//
// A POSIX shell gets every path right, short of a `!` in double quotes typed into an interactive bash.
// PowerShell does too, with exceptions that no spelling fixes for both: a path the last branch handles, and
// what cmd.exe does to the arguments of lavish-safe.cmd. It acts on `&` and `^` in a path without a space,
// which PowerShell passes on unquoted, and expands a set `%NAME%` even inside quotes. cmd.exe itself takes
// single quotes literally, so there a hint works only for a bare or a double-quoted path.
export function shellPath(file) {
  if (/^[\p{L}\p{N}_./:@+-]+$/u.test(file)) return file;
  // PowerShell reads the typographic marks as apostrophes too.
  if (!/['\u2018-\u201b]/.test(file)) return `'${file}'`;
  // What double quotes would change: expansions, a closing mark (PowerShell takes the typographic
  // ones), and a doubled backslash, which POSIX shells halve.
  if (!/[$`"\u201c-\u201e]|\\\\/.test(file)) return `"${file}"`;
  return `'${file.replaceAll("'", "'\\''")}'`;
}
