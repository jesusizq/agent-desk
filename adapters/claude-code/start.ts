// Claude Code adapter: what the desk may start a session with (the models and efforts this code fixes, and
// the defaults Claude Code's own settings name) and the one command line that starts or resumes it.
import * as fs from "node:fs";
import * as path from "node:path";
import { InputError } from "../../src/core/check.ts";
import { chosen, type StartChoice, type StartCommandRequest, type StartOffer } from "../../src/core/start.ts";
import { reasonOf } from "../../src/store/error-log.ts";
import { isCode } from "../../src/store/fsx.ts";
import { PROVIDER } from "./hooks.ts";

/** The models `--model` takes by alias (`claude --help`), each with its 1M-context variant where there is one. */
export const MODELS: readonly StartChoice[] = [
  { id: "opus", label: "Opus" },
  { id: "opus[1m]", label: "Opus 1M" },
  { id: "sonnet", label: "Sonnet" },
  { id: "sonnet[1m]", label: "Sonnet 1M" },
  { id: "fable", label: "Fable" },
];
/** The levels `--effort` takes (`claude --help`, 2.1.348). */
export const EFFORTS: readonly StartChoice[] = ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id }));

/**
 * Claude Code's own commands (`claude --help`, 2.1.348): a first message that is exactly one of these names
 * may be taken for that command instead of a prompt, so it is refused, never sent.
 */
const TOOL_COMMANDS = new Set(["accept-program", "agents", "attach", "auth", "auto-mode", "doctor", "gateway", "import", "install", "logs", "mcp", "plugin", "plugins", "purge", "respawn", "rm", "setup-token", "stop", "kill", "ultrareview", "update", "upgrade", "help"]);

/**
 * The model a `model` setting names, as one of MODELS: an alias, or a full name of one of their families
 * (`claude-opus-5-5[1m]`); undefined for anything else (`opusplan`, another provider's), which is left unnamed, not guessed.
 */
function modelOf(setting: string): string | undefined {
  const name = setting.trim().toLowerCase();
  if (MODELS.some((m) => m.id === name)) return name;
  const family = /^claude-(opus|sonnet|fable)-[a-z0-9.-]+(\[1m\])?$/.exec(name);
  if (!family?.[1]) return undefined;
  const long = `${family[1]}[1m]`;
  return family[2] && MODELS.some((m) => m.id === long) ? long : family[1];
}

/**
 * What the desk may start Claude Code with. The defaults are those its user settings name (`model`,
 * `effortLevel`), read only, which the page shows as configured: untouched, no flag is passed and Claude Code
 * runs with its own settings. One it names that this code does not offer (`opusplan`) or does not name is
 * left out, not guessed; settings that cannot be read are said in `problems`.
 */
export function startOffer(settingsFile: string, problems: string[]): StartOffer {
  let settings: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile, "utf8")) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) settings = parsed as Record<string, unknown>;
    else problems.push(`${settingsFile}: not a JSON object, so its default model and effort are not known`);
  } catch (error) {
    if (!isCode(error, "ENOENT")) problems.push(`${settingsFile}: its default model and effort cannot be read (${reasonOf(error)})`);
  }
  const model = typeof settings.model === "string" ? modelOf(settings.model) : undefined;
  const effort = EFFORTS.find((e) => e.id === settings.effortLevel)?.id;
  return { tool: PROVIDER, models: [...MODELS], efforts: [...EFFORTS], defaults: { ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) } };
}

/**
 * The `claude` program: the first on PATH, else where Claude Code's installer puts it (~/.local/bin), as an
 * absolute path, since the tmux server that runs it may have another PATH.
 */
export function toolPath(env: NodeJS.ProcessEnv, home: string): string {
  const dirs = [...(env.PATH ?? "").split(path.delimiter).filter((d) => path.isAbsolute(d)), path.join(home, ".local", "bin")];
  for (const dir of dirs) {
    const file = path.join(dir, "claude");
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // not in this folder: the next one is looked in
    }
  }
  throw new InputError(`claude was not found on PATH (${env.PATH ?? ""}) nor in ${path.join(home, ".local", "bin")}; install Claude Code or put it on the desk's PATH; nothing was started`);
}

/**
 * The command line that starts the session `asked` names, or resumes the recorded conversation: the tool,
 * the session's id, the model and effort only when the developer chose them (checked against MODELS and
 * EFFORTS) and, when there is one, the developer's message as the last argument after `--`, as it came.
 */
export function startCommand(asked: StartCommandRequest, tool: string): string[] {
  if (TOOL_COMMANDS.has(asked.message)) throw new InputError(`message: «${asked.message}» alone is the name of one of Claude Code's own commands, which it may run instead of reading it as a message; write more words; nothing was started`);
  return [
    tool,
    ...(asked.resume === undefined ? ["--session-id", asked.sessionId] : ["--resume", asked.resume]),
    ...(asked.model === undefined ? [] : ["--model", chosen(asked.model, MODELS, "model")]),
    ...(asked.effort === undefined ? [] : ["--effort", chosen(asked.effort, EFFORTS, "effort")]),
    ...(asked.message === "" ? [] : ["--", asked.message]),
  ];
}
