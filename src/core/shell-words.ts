// Reads a shell command line as the simple commands it would run, for checks on what a session runs (a board
// write, a commit); a reading without running anything, so a command built at run time ($cmd, a function) is not seen.

import { SHELLS } from "./proc.ts";

/** A simple command of a command line: `program`, the basename of its first word, and its words unquoted (`argv[0]` as written). */
export type SimpleCommand = { program: string; argv: string[] };

/**
 * The simple commands `line` runs, those of a substitution before the one that holds it: split at `; & && || | ( )` and line breaks,
 * those in `$( )` and backticks included (also inside double quotes, `${ }`, arithmetic and a here-document's body whose
 * delimiter is not quoted, which bash expands), a `$( )` read to its end as bash reads it (here-documents, comments, `case`
 * patterns), arithmetic (`(( ))`, `$(( ))`, `$[ ]`) to its own; words unquoted (quotes, backslashes; `$'…'` only drops its
 * backslashes, its escapes are not decoded), redirections left out, comments and a quoted here-document's body too. A
 * command's leading keywords (`if then do else elif while until ! time -p { }`…, `function NAME`, `coproc NAME` before a
 * compound command) and `VAR=value` assignments are passed over; a wrapper (`env`, `sudo`, `exec`, `nohup`, `command`,
 * `builtin`, `xargs`, `nice`, `timeout`, `stdbuf`, `npx`) is a command and so is the one it runs, and so are those of the
 * script a shell runs with `-c`, and `eval`'s. A line too long, nested too deep, too costly or read differently by different shells throws
 * UnreadableCommandLine: never half read.
 */
export function simpleCommands(line: string): SimpleCommand[] {
  if (line.length > MAX_LENGTH) throw new UnreadableCommandLine(`shell command line of ${line.length} characters, more than the ${MAX_LENGTH} read: it is not read`);
  const reading: Reading = { work: 0 };
  const out: SimpleCommand[] = [];
  for (const words of splitLine(line, 0, reading)) commandsOf(words, 0, reading, out);
  return out;
}

/** A command line simpleCommands does not read (too long, too deep, too costly, ambiguous), so a check on it cannot tell what it runs. */
export class UnreadableCommandLine extends Error {
  override name = "UnreadableCommandLine";
}

/** The longest line read, in characters. */
const MAX_LENGTH = 1_000_000;
/** How deep substitutions, `${ }`, wrappers, `sh -c` scripts and `eval` are read, each one level. */
const MAX_DEPTH = 32;
/** How many characters and words reading one line may go through in all: a substitution in a `-c` script is read twice. */
const MAX_WORK = 4 * MAX_LENGTH;

/** What reading one line has gone through so far, against MAX_WORK. */
type Reading = { work: number };

/** Counts `amount` more of reading at `depth`, refusing the line past MAX_DEPTH or MAX_WORK. */
function spend(reading: Reading, amount: number, depth: number): void {
  if (depth > MAX_DEPTH) throw new UnreadableCommandLine(`shell command line nested more than ${MAX_DEPTH} levels deep (substitutions, wrappers, sh -c scripts, eval): it is not read`);
  reading.work += amount;
  if (reading.work > MAX_WORK) throw new UnreadableCommandLine(`shell command line costs more than ${MAX_WORK} characters and words to read (scripts and substitutions read over and over): it is not read`);
}

/** A word: what the shell makes of it (`text`) and how it was written (`raw`), which tells a keyword or an assignment. */
type Word = { text: string; raw: string };

/** A text being read: its characters, the reading's cost so far, and the simple commands found in it. */
type Source = { src: string; reading: Reading; out: Word[][] };

/** The words of each simple command in `src`, those of the substitutions it holds as commands of their own, added to `out`. */
function splitLine(src: string, depth: number, reading: Reading, out: Word[][] = []): Word[][] {
  spend(reading, src.length + 1, depth);
  readCommands({ src, reading, out }, 0, depth, false);
  return out;
}

/** Where a `case` being read stands: before its word, before `in`, before a pattern, in one, or in a clause's commands. */
type CaseState = "word" | "in" | "patterns" | "pattern" | "body";

/**
 * Reads the simple commands of `s.src` from `from` into `s.out`, to its end or, in a substitution, to the `)` that closes it,
 * and returns where it stopped: the one reading of the syntax, a substitution's end found by reading it as code.
 */
function readCommands(s: Source, from: number, depth: number, inSubstitution: boolean): number {
  spend(s.reading, 1, depth);
  const { src } = s;
  let words: Word[] = [];
  let text = "";
  let raw = "";
  let inWord = false;
  // What the word being read is: an argument, a redirection's target, or a here-document's delimiter (<<- strips tabs).
  let role: "arg" | "target" | "heredoc" | "heredoc-tabs" = "arg";
  const heredocs: Heredoc[] = [];
  let lead: Lead = "start"; // where this command's leading words stand
  const cases: CaseState[] = []; // the cases open, innermost last: a `)` ending a pattern closes nothing
  let parens = 0; // subshells open in this substitution, whose `)` do not close it
  const endWord = () => {
    if (!inWord) return;
    if (role === "arg") {
      caseWord(cases, raw, atCommandStart(lead, raw));
      lead = afterWord(lead, raw);
      words.push({ text, raw });
    } else if (role !== "target") heredocs.push({ delimiter: text, tabs: role === "heredoc-tabs", quoted: /['"\\]/.test(raw) });
    role = "arg";
    text = "";
    raw = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    role = "arg"; // a redirection with no target left
    if (words.length > 0) s.out.push(words);
    words = [];
    lead = "start";
  };
  let i = from;
  while (i < src.length) {
    const c = src[i] as string;
    const expanded = c === "`" || c === "$" || c === "<" || c === ">" ? expansionEnd(s, i, depth, "commands") : undefined;
    if (c === "\\") {
      if (src[i + 1] !== "\n") {
        text += src[i + 1] ?? "";
        raw += src.slice(i, i + 2);
        inWord = true;
      }
      i += 2; // a backslash before a line break joins the lines
    } else if (c === "'") {
      const end = closing(src, i + 1, "'");
      text += src.slice(i + 1, end);
      raw += src.slice(i, end + 1);
      inWord = true;
      i = end + 1;
    } else if (c === "$" && src[i + 1] === "'") {
      const end = closingEscaped(src, i + 2, "'");
      text += src.slice(i + 2, end).replace(/\\(.)/gs, "$1");
      raw += src.slice(i, end + 1);
      inWord = true;
      i = end + 1;
    } else if (c === '"') {
      const quoted = doubleQuoted(s, i + 1, depth, '"');
      text += quoted.text;
      raw += src.slice(i, quoted.end + 1);
      inWord = true;
      i = quoted.end + 1;
    } else if (expanded !== undefined) {
      text += src.slice(i, expanded + 1);
      raw += src.slice(i, expanded + 1);
      inWord = true;
      i = expanded + 1;
    } else if (c === " " || c === "\t") {
      endWord();
      i++;
    } else if (c === "\n") {
      endCommand();
      i = afterHeredocs(s, i + 1, heredocs.splice(0), depth, inSubstitution);
    } else if (c === "#" && !inWord) {
      const end = src.indexOf("\n", i);
      i = end < 0 ? src.length : end;
    } else if (c === ">" || c === "<" || (c === "&" && src[i + 1] === ">")) {
      if (inWord && /^\d+$/.test(raw)) inWord = false; // a descriptor (2>), not a word
      endWord();
      text = "";
      raw = "";
      if (src.startsWith("<<<", i)) i += 3;
      else if (src.startsWith("<<", i)) {
        i += 2;
        role = src[i] === "-" ? "heredoc-tabs" : "heredoc";
        if (src[i] === "-") i++;
        continue;
      } else i += [">>", ">&", ">|", "<&", "<>", "&>"].includes(src.slice(i, i + 2)) ? (src.startsWith("&>>", i) ? 3 : 2) : 1;
      role = "target";
    } else if (c === "(") {
      endCommand();
      const pattern = cases.at(-1) === "patterns"; // a pattern's optional `(`
      const arithmetic = !pattern && src[i + 1] === "(" ? arithmeticEnd(s, i + 1, depth) : undefined;
      if (!pattern && arithmetic === undefined) parens++;
      i = (arithmetic ?? i) + 1;
    } else if (c === ")") {
      endCommand();
      const state = cases.at(-1);
      if (state === "pattern" || state === "patterns") cases[cases.length - 1] = "body";
      else if (parens > 0) parens--;
      else if (inSubstitution) return i;
      i++;
    } else if (c === ";" && cases.at(-1) === "body" && (src[i + 1] === ";" || src[i + 1] === "&")) {
      endCommand();
      cases[cases.length - 1] = "patterns";
      i += src.startsWith(";;&", i) ? 3 : 2; // ;; ;& ;;& end a clause
    } else if (";&|".includes(c)) {
      endCommand();
      i++;
    } else {
      text += c;
      raw += c;
      inWord = true;
      i++;
    }
  }
  endCommand();
  return src.length;
}

/** Moves the cases open past a word read as an argument (`raw`, as written; `commandStart`, after keywords only). */
function caseWord(cases: CaseState[], raw: string, commandStart: boolean): void {
  const state = cases.at(-1);
  if (state === "word") cases[cases.length - 1] = "in";
  else if (state === "in") {
    if (raw === "in") cases[cases.length - 1] = "patterns";
  } else if (state === "patterns") {
    if (raw === "esac") cases.pop();
    else cases[cases.length - 1] = "pattern";
  } else if (state !== "pattern" && commandStart) {
    if (raw === "case") cases.push("word");
    else if (raw === "esac" && state === "body") cases.pop();
  }
}

/** Where an expansion is read: among commands (where `<( )` `>( )` run theirs), in a word not quoted, or quoted (double quotes, a here-document's body, arithmetic), where a single quote inside `${ }` quotes nothing. */
type Context = "commands" | "unquoted" | "quoted";

/**
 * Where the substitution (`$( )`, backticks, `<( )` `>( )` among commands), parameter expansion (`${ }`) or arithmetic (`$(( ))`,
 * `$[ ]`) opening at `i` ends, at its closing character, its commands read into `s.out`; undefined when none opens there.
 */
function expansionEnd(s: Source, i: number, depth: number, context: Context): number | undefined {
  const { src } = s;
  const c = src[i];
  if (c === "`") {
    const end = closingEscaped(src, i + 1, "`");
    splitLine(unescapeBackticks(src.slice(i + 1, end)), depth + 1, s.reading, s.out);
    return end;
  }
  if (c === "$" && src[i + 1] === "(" && src[i + 2] === "(") {
    const end = arithmeticEnd(s, i + 2, depth + 1);
    if (end !== undefined) return end;
  }
  if (src[i + 1] === "(" && (c === "$" || (context === "commands" && (c === "<" || c === ">")))) return readCommands(s, i + 2, depth + 1, true);
  if (c === "$" && src[i + 1] === "{") return matchedEnd(s, i + 2, depth + 1, "}", context === "quoted");
  if (c === "$" && src[i + 1] === "[") return matchedEnd(s, i + 2, depth + 1, "]", true);
  return undefined;
}

/**
 * Where the arithmetic `(( ))` whose inner `(` is at `i` ends, at its last `)`, its substitutions read into `s.out`, as bash
 * finds it before reading it as commands: undefined, nothing read, when that `(` closes elsewhere (`((a); (b))`, subshells).
 */
function arithmeticEnd(s: Source, i: number, depth: number): number | undefined {
  const found = s.out.length;
  const end = matchedEnd(s, i + 1, depth, ")", true);
  if (s.src[end + 1] === ")") return end + 1;
  s.out.length = found;
  spend(s.reading, end - i, depth); // the span is read again as commands
  return undefined;
}

/**
 * Where a `${ }` (`close` `}`, at its first one), `(( ))` (`)`) or `$[ ]` (`]`) opened before `from` closes: at a `close` not
 * quoted, escaped, in a substitution or closing a nested opening. In arithmetic bash nests `$(`, backticks and quotes but not
 * `${` or `$[`, so those are read on as text. Where `quoted`, a single-quoted span only bounds the reading: bash expands the
 * substitutions in it.
 */
function matchedEnd(s: Source, from: number, depth: number, close: "}" | ")" | "]", quoted: boolean): number {
  spend(s.reading, 1, depth);
  const { src } = s;
  const open = close === ")" ? "(" : close === "]" ? "[" : undefined;
  let nested = 0;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (c === close) {
      if (nested === 0) return i;
      nested--;
    } else if (c === open) nested++;
    else if (c === "\\") i++;
    else if (c === "'" || (c === "$" && src[i + 1] === "'")) {
      const start = c === "'" ? i + 1 : i + 2;
      const end = c === "'" ? closing(src, start, "'") : closingEscaped(src, start, "'");
      if (quoted) readExpanded(s, src.slice(start, end), depth);
      i = end;
    } else if (c === '"') i = doubleQuoted(s, i + 1, depth, '"').end;
    else if (close !== "}" && c === "$" && (src[i + 1] === "{" || src[i + 1] === "[")) continue;
    else i = expansionEnd(s, i, depth, quoted ? "quoted" : "unquoted") ?? i;
  }
  return src.length;
}

/**
 * The text of a double-quoted span from `from`, past its opening quote, and where its closing quote is (the end of `src` when
 * none; with no `quote`, a here-document's body, always): `\` escapes only `$ \` \\`, a line break and the quote; substitutions
 * are read as commands.
 */
function doubleQuoted(s: Source, from: number, depth: number, quote: '"' | undefined): { text: string; end: number } {
  const { src } = s;
  let text = "";
  let i = from;
  while (i < src.length && src[i] !== quote) {
    const c = src[i] as string;
    const next = src[i + 1];
    const expanded = c === "`" || c === "$" ? expansionEnd(s, i, depth, "quoted") : undefined;
    if (c === "\\" && next !== undefined && (next === quote || "$`\\\n".includes(next))) {
      if (next !== "\n") text += next;
      i += 2;
    } else if (expanded !== undefined) {
      text += src.slice(i, expanded + 1);
      i = expanded + 1;
    } else {
      text += c;
      i++;
    }
  }
  return { text, end: i };
}

/** Reads the substitutions of `text` as bash expands an unquoted here-document's body (a `"` or `'` quotes nothing). */
function readExpanded(s: Source, text: string, depth: number): void {
  spend(s.reading, text.length + 1, depth);
  doubleQuoted({ src: text, reading: s.reading, out: s.out }, 0, depth, undefined);
}

/** Where `quote` closes a span opened before `from` (no escapes inside: a single quote); the end of `src` when it never does. */
function closing(src: string, from: number, quote: string): number {
  const end = src.indexOf(quote, from);
  return end < 0 ? src.length : end;
}

/** As `closing`, a backslash escaping the character after it. */
function closingEscaped(src: string, from: number, quote: string): number {
  for (let i = from; i < src.length; i++) {
    if (src[i] === "\\") i++;
    else if (src[i] === quote) return i;
  }
  return src.length;
}

/** A backtick substitution's command, its `\`` `\\` `\$` unescaped as the shell does before running it. */
function unescapeBackticks(inner: string): string {
  return inner.replace(/\\([`\\$])/g, "$1");
}

/**
 * A here-document begun on the line being read: the line its body ends at, after leading tabs when `tabs` (<<-), and whether
 * its delimiter is `quoted` (a `'`, `"` or `\` in it), which leaves the body as written; else bash expands it.
 */
type Heredoc = { delimiter: string; tabs: boolean; quoted: boolean };

/**
 * Where reading goes on after the here-documents begun on the line just ended: past each one's body and delimiter line, the
 * body of an unquoted one read as bash expands it, its lines joined by a `\` ending one first. In a substitution, a delimiter
 * with `)` right after it ends the body for bash 5.1 and not for a stricter shell: not read.
 */
function afterHeredocs(s: Source, from: number, heredocs: readonly Heredoc[], depth: number, inSubstitution: boolean): number {
  const { src } = s;
  let i = from;
  for (const { delimiter, tabs, quoted } of heredocs) {
    let body = "";
    let line = "";
    while (i < src.length) {
      const end = src.indexOf("\n", i);
      const physical = src.slice(i, end < 0 ? src.length : end);
      const read = tabs && line === "" ? physical.replace(/^\t+/, "") : physical;
      i = end < 0 ? src.length : end + 1;
      if (!quoted && end >= 0 && endsEscaped(read)) {
        line += read.slice(0, -1);
        continue;
      }
      line += read;
      if (line === delimiter) break;
      if (inSubstitution && line.startsWith(`${delimiter})`)) throw new UnreadableCommandLine("shell command line ends a here-document in a substitution with its delimiter and `)` on one line, which shells read differently: it is not read");
      if (!quoted) body += `${line}\n`;
      line = "";
    }
    // No end line: bash still runs the body, a last line joined by `\` included.
    if (!quoted && line !== "") body += line;
    if (!quoted) readExpanded(s, body, depth);
  }
  return i;
}

/** Whether `line` ends in a backslash not escaped by another. */
function endsEscaped(line: string): boolean {
  let backslashes = 0;
  while (line[line.length - 1 - backslashes] === "\\") backslashes++;
  return backslashes % 2 === 1;
}

/** Words that open or close a compound command, or time one, at a command's start: the command follows them. */
const KEYWORDS = new Set(["if", "then", "do", "else", "elif", "while", "until", "!", "time", "fi", "done", "esac", "{", "}"]);
/** Words that open a compound command, which bash reads as one after `coproc` and after `coproc NAME`. */
const COMPOUND = new Set(["{", "if", "while", "until", "case", "for", "select", "[["]);

/**
 * Where a command's leading words stand: at its start, after `function` (its NAME next), after `time` (`-p` next), after
 * `coproc`, after `coproc WORD` (a NAME when a compound command follows, else the command), or at the command itself.
 */
type Lead = "start" | "function" | "time" | "coproc" | "coproc-word" | "command";

/** Whether word `raw`, after leading words that left `lead`, stands where bash reads a keyword. */
function atCommandStart(lead: Lead, raw: string): boolean {
  if (lead === "start") return true;
  if (lead === "time") return !raw.startsWith("-");
  if (lead === "coproc" || lead === "coproc-word") return COMPOUND.has(raw);
  return false;
}

/** Where a command's leading words stand after word `raw`, read after those that left `lead`. */
function afterWord(lead: Lead, raw: string): Lead {
  if (atCommandStart(lead, raw)) {
    if (raw === "function" || raw === "time" || raw === "coproc") return raw;
    return KEYWORDS.has(raw) ? "start" : "command";
  }
  if (lead === "function") return "start"; // its NAME, then its body
  if (lead === "time") return "time";
  if (lead === "coproc") return "coproc-word";
  return "command";
}

/** Where the command of `words` starts, past its leading keywords: at `coproc WORD`'s WORD unless a compound command follows it. */
function commandIndex(words: readonly Word[]): number {
  let lead: Lead = "start";
  for (let k = 0; k < words.length; k++) {
    const raw = words[k]?.raw ?? "";
    const next = afterWord(lead, raw);
    if (next === "command") return lead === "coproc-word" && !COMPOUND.has(raw) ? k - 1 : k;
    lead = next;
  }
  return lead === "coproc-word" ? words.length - 1 : words.length;
}
/** `NAME=value`, as written: a quoted name is a word, not an assignment. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * How a wrapper reads its words before the command it runs: `options` that take the next word as their value
 * (short ones also bundled, `-Eu root`), `assignments` (`env A=b cmd`), `operands` before the command
 * (`timeout 10 cmd`), and `noRun`, options with which it runs no command (`command -v cmd` only names it).
 */
type Wrapper = { options?: readonly string[]; assignments?: boolean; operands?: number; noRun?: readonly string[] };

const WRAPPERS: Record<string, Wrapper> = {
  env: { options: ["-u", "--unset", "-C", "--chdir"], assignments: true },
  sudo: { options: ["-u", "--user", "-g", "--group", "-C", "--close-from", "-D", "--chdir", "-h", "--host", "-p", "--prompt", "-R", "--chroot", "-r", "--role", "-t", "--type", "-T", "--command-timeout", "-U", "--other-user"], assignments: true, noRun: ["-l", "--list", "-v", "--validate", "-e", "--edit", "-K", "--remove-timestamp", "-V", "--version"] },
  exec: { options: ["-a"] },
  nohup: {},
  command: { noRun: ["-v", "-V"] },
  builtin: {},
  xargs: { options: ["-a", "--arg-file", "-d", "--delimiter", "-E", "-I", "-L", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars", "--process-slot-var"] },
  nice: { options: ["-n", "--adjustment"] },
  timeout: { options: ["-k", "--kill-after", "-s", "--signal"], operands: 1 },
  stdbuf: { options: ["-i", "--input", "-o", "--output", "-e", "--error"] },
  npx: { options: ["-p", "--package"] },
};

/** The shells whose arguments shellOperand reads, and so whose `-c` scripts are read as commands. */
export const READ_SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
/** The shells whose options are not read: proc.ts's SHELLS but the read ones and `env`, and others that run `-c` alike. */
const OTHER_SHELLS: ReadonlySet<string> = new Set([...SHELLS].filter((s) => !READ_SHELLS.has(s) && s !== "env").concat(["mksh", "ksh93", "rbash", "yash", "busybox"]));
/**
 * An option word every one of READ_SHELLS reads alike: letters each a flag that takes no value, and an `o` last that
 * takes the next word as an option's name. Each shell reads other forms its own way (bash's `-noprofile`, zsh's `-b`
 * and `-c-`, ksh's `-oerrexit`, a lone `+`), so a line with one is refused rather than read as one shell would.
 */
const OPTION_WORD = /^-([cefilsuvxC]*)(o?)$/;
const OPTION_NAME = /^[a-z][a-z_]*$/;

/** The simple command of `words` and those it runs in turn (a wrapper's, a shell's `-c` script, `eval`'s), into `out`. */
function commandsOf(words: readonly Word[], depth: number, reading: Reading, out: SimpleCommand[], keywords = true): void {
  spend(reading, words.length + 1, depth);
  let k = keywords ? commandIndex(words) : 0;
  while (k < words.length && ASSIGNMENT.test(words[k]?.raw ?? "")) k++;
  const rest = words.slice(k);
  const first = rest[0];
  if (first === undefined) return;
  const argv = rest.map((w) => w.text);
  const program = first.text.slice(first.text.lastIndexOf("/") + 1);
  out.push({ program, argv });
  const args = argv.slice(1);
  const wrapper = Object.hasOwn(WRAPPERS, program) ? WRAPPERS[program] : undefined;
  if (wrapper !== undefined) {
    const at = wrapped(args, wrapper);
    if (at !== undefined) commandsOf(rest.slice(1 + at), depth + 1, reading, out, false);
  } else if (READ_SHELLS.has(program)) {
    const { runs, operand: script } = shellOperand(program, args);
    if (runs === "command" && script !== undefined) for (const inner of splitLine(script, depth + 1, reading)) commandsOf(inner, depth + 1, reading, out);
  } else if (OTHER_SHELLS.has(program)) {
    throw new UnreadableCommandLine(`shell command line runs ${program}, a shell whose arguments are not read: it is not read`);
  } else if (program === "eval" && args.length > 0) {
    for (const inner of splitLine(args.join(" "), depth + 1, reading)) commandsOf(inner, depth + 1, reading, out);
  }
}

/** Where, among a wrapper's `args`, the command it runs starts; undefined when it runs none. */
function wrapped(args: readonly string[], { options = [], assignments = false, operands = 0, noRun = [] }: Wrapper): number | undefined {
  let j = 0;
  while (j < args.length) {
    const a = args[j] as string;
    if (a === "--") {
      j++;
      break;
    }
    if (a.startsWith("-") && a.length > 1) {
      if (noRun.includes(a)) return undefined;
      j += takesValue(a, options) ? 2 : 1;
    } else if (assignments && ASSIGNMENT.test(a)) j++;
    else break;
  }
  j += operands;
  return j < args.length ? j : undefined;
}

/** Whether option word `a` leaves its value to the next word: a long one named whole, or a short bundle whose value-taking letter comes last. */
function takesValue(a: string, options: readonly string[]): boolean {
  if (a.startsWith("--")) return options.includes(a);
  for (let p = 1; p < a.length; p++) if (options.includes(`-${a[p]}`)) return p === a.length - 1; // a value after the letter is attached
  return false;
}

/** What a shell does with its first operand: runs it as a command string, takes it as a word of its input's commands, or runs it as a script file. */
type ShellRuns = "command" | "input" | "file";

/**
 * The arguments of `shell`, one of READ_SHELLS, read past its options: whether it runs a command string (`-c`), reads its
 * commands from its input (`-s`) or runs a script file, and its first operand, that command string or script file
 * (with `-s`, only a word of its input's commands). Options are read only in the forms all those shells read alike
 * (OPTION_WORD, `--`); any other throws UnreadableCommandLine, as does `-c` with `-s` or `-o stdin`/`-o shinstdin` (dash runs its input after the string).
 */
export function shellOperand(shell: string, args: readonly string[]): { runs: ShellRuns; operand: string | undefined } {
  const unreadable = (what: string) => new UnreadableCommandLine(`shell command line runs ${shell} with ${what}, which sh, bash, zsh, dash and ksh do not all read alike: it is not read; give the shell only options such as -c, -e, -x, -o NAME`);
  let flags = "";
  let stdinOption = false;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--") {
      i++;
      break;
    }
    if (!/^[-+]/.test(arg)) break;
    const word = OPTION_WORD.exec(arg);
    if (word === null || arg === "-") throw unreadable(`the option word ${JSON.stringify(arg)}`);
    flags += word[1];
    if (word[2] === "o") {
      const name = args[++i];
      if (name === undefined || !OPTION_NAME.test(name)) throw unreadable(`-o followed by ${name === undefined ? "nothing" : JSON.stringify(name)}, not an option's name`);
      if (name === "stdin" || name === "shinstdin") stdinOption = true;
    }
  }
  if (flags.includes("c") && (flags.includes("s") || stdinOption)) throw unreadable("both -c and an option that reads its input (-s, -o stdin)");
  return { runs: flags.includes("c") ? "command" : flags.includes("s") ? "input" : "file", operand: args[i] };
}
