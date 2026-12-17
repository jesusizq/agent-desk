import * as os from "node:os";
import * as path from "node:path";
import { id } from "../core/ids.ts";

export function storeHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AGENT_DESK_HOME;
  if (override !== undefined && override !== "") {
    if (!path.isAbsolute(override)) throw new Error(`AGENT_DESK_HOME must be an absolute path, got ${JSON.stringify(override)}`);
    return path.resolve(override);
  }
  return path.join(os.homedir(), ".cache", "agent-desk");
}

/** Open questions live in questions/open/, closed ones in questions/closed/. */
export type QuestionFolder = "open" | "closed";

/** Every path the store uses; ids are validated before they become path segments. */
export class StorePaths {
  readonly home: string;
  constructor(home: string) {
    this.home = path.resolve(home);
  }
  get secret() { return path.join(this.home, "secret"); }
  /** scrypt hash of the PIN that unlocks remote access. */
  get pin() { return path.join(this.home, "pin.json"); }
  get seen() { return path.join(this.home, "seen.json"); }
  /** The VAPID key and the phones subscribed to push. */
  get push() { return path.join(this.home, "push.json"); }
  get plan() { return path.join(this.home, "plan.json"); }
  /** When review rounds began to call the developer (Store.reviewAlertsSince). */
  get reviewAlerts() { return path.join(this.home, "review-alerts.json"); }
  /** The developer's saved replies, the same on every device. */
  get replies() { return path.join(this.home, "replies.json"); }
  /** The projects the developer closed on the desk, and when (Store.closedProjects). */
  get closedProjects() { return path.join(this.home, "closed-projects.json"); }
  /** The cards hand edits took off the boards, until the developer answers (Store.boardLosses). */
  get boardLosses() { return path.join(this.home, "board-losses.json"); }
  get sessionsDir() { return path.join(this.home, "sessions"); }
  get questionsDir() { return path.join(this.home, "questions"); }
  get resultsDir() { return path.join(this.home, "results"); }
  get servicesDir() { return path.join(this.home, "services"); }
  get metricsDir() { return path.join(this.home, "metrics"); }
  get agentsDir() { return path.join(this.home, "agents"); }
  get imagesDir() { return path.join(this.home, "images"); }
  get inboxDir() { return path.join(this.home, "inbox"); }
  /** Present while some inbox holds an entry: a cheap test for hooks that run on every tool call. */
  get inboxMarker() { return path.join(this.home, ".inbox-pending"); }
  /** What the desk tells a session about its cards (src/board/notice.ts), one folder per session. */
  get noticesDir() { return path.join(this.home, "notices"); }
  sessionNotices(sessionId: string) { return this.inside(this.noticesDir, id(sessionId, "session id")); }
  notice(sessionId: string, key: string) { return this.inside(this.sessionNotices(sessionId), `${id(key, "notice key")}.json`); }
  get projectsDir() { return path.join(this.home, "projects"); }
  /** Retired: an older store's compaction handoffs, left unread, each removed with its session (sessionParts). */
  get handoffsDir() { return path.join(this.home, "handoffs"); }
  handoff(sessionId: string) { return this.inside(this.handoffsDir, `${id(sessionId, "session id")}.json`); }
  /** The card each session the desk started is to take at its first SessionStart (CardTake), by the new session's id. */
  get cardTakesDir() { return path.join(this.home, "card-takes"); }
  cardTake(sessionId: string) { return this.inside(this.cardTakesDir, `${id(sessionId, "session id")}.json`); }
  /** What adapters note for themselves per session (src/store/store.ts updateNote). */
  get notesDir() { return path.join(this.home, "notes"); }
  notesOf(sessionId: string) { return this.inside(this.notesDir, id(sessionId, "session id")); }
  note(sessionId: string, key: string) { return this.inside(this.notesOf(sessionId), `${id(key, "note key")}.json`); }
  /** The whole brief each sub-agent was launched with, by its launch id, one folder per session (the agent records keep only its title). */
  get agentBriefsDir() { return path.join(this.home, "agent-briefs"); }
  agentBriefsOf(sessionId: string) { return this.inside(this.agentBriefsDir, id(sessionId, "session id")); }
  agentBrief(sessionId: string, launch: string) { return this.inside(this.agentBriefsOf(sessionId), `${id(launch, "agent launch id")}.md`); }
  get messagesDir() { return path.join(this.home, "messages"); }
  messageDir(sessionId: string) { return this.inside(this.messagesDir, id(sessionId, "session id")); }
  message(sessionId: string, messageId: string) { return this.inside(this.messageDir(sessionId), `${id(messageId, "message id")}.json`); }
  /** Held while a message the page sent with an id is delivered, so two posts of it deliver it once; beside the conversation's folder. */
  sendsLock(sessionId: string) { return this.inside(this.messagesDir, `${id(sessionId, "session id")}.sends`); }
  project(projectId: string) { return this.inside(this.projectsDir, `${id(projectId, "project id")}.json`); }
  get reviewsDir() { return path.join(this.home, "reviews"); }
  /** Held while a page is published, so two publishing the same title make one review. */
  get reviewsLock() { return path.join(this.reviewsDir, "publish"); }
  reviewDir(reviewId: string) { return this.inside(this.reviewsDir, id(reviewId, "review id")); }
  review(reviewId: string) { return this.inside(this.reviewDir(reviewId), "review.json"); }
  reviewState(reviewId: string) { return this.inside(this.reviewDir(reviewId), "state.json"); }
  reviewRound(reviewId: string, n: number) {
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`a review round is a number from 1, got ${n}`);
    return this.inside(this.reviewDir(reviewId), `round-${n}.html`);
  }
  /** Round `n`'s whole saved state (the page's keys, its marks and copied text), kept when the round after it was published. */
  reviewRoundAnswers(reviewId: string, n: number) {
    return this.reviewRound(reviewId, n).replace(/\.html$/, "-answers.json");
  }
  /** Round `n`'s late answers: what its page changed after the round after it was published. */
  reviewRoundLate(reviewId: string, n: number) {
    return this.reviewRound(reviewId, n).replace(/\.html$/, "-late.json");
  }
  get archiveDir() { return path.join(this.home, "archive"); }
  /** Where what is deleted from the archive goes first, so a crash leaves it whole there, removed at the next run. */
  get archiveTrash() { return path.join(this.archiveDir, ".deleting"); }
  /** What the desk runs while it runs: the speech engine's socket and pid file (0700, this user only). */
  get runDir() { return path.join(this.home, "run"); }
  /** What failed in the server, on the page, in a CLI command or in a provider's hooks, one line each (src/store/error-log.ts). */
  get logsDir() { return path.join(this.home, "logs"); }
  get errorLog() { return path.join(this.logsDir, "errors.log"); }
  /** The errors the log is counting instead of writing again, and what each short-lived source wrote this minute. */
  get errorRecent() { return path.join(this.logsDir, "errors.recent.json"); }
  /** Where a store file goes when archived: the same relative path under archive/. */
  archived(file: string) {
    const rel = path.relative(this.home, file);
    if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`refusing to archive a path outside the store: ${file}`);
    return path.join(this.archiveDir, rel);
  }

  session(sessionId: string) { return this.inside(this.sessionsDir, `${id(sessionId, "session id")}.json`); }
  questionDir(where: QuestionFolder) { return path.join(this.questionsDir, where); }
  question(questionId: string, where: QuestionFolder) { return this.inside(this.questionDir(where), `${id(questionId, "question id")}.json`); }
  /** One lock per question, whichever folder it is in. */
  questionLock(questionId: string) { return this.inside(this.questionsDir, `${id(questionId, "question id")}.json`); }
  result(resultId: string) { return this.inside(this.resultsDir, `${id(resultId, "result id")}.json`); }
  service(serviceId: string) { return this.inside(this.servicesDir, `${id(serviceId, "service id")}.json`); }
  metrics(sessionId: string) { return this.inside(this.metricsDir, `${id(sessionId, "session id")}.json`); }
  agentDir(sessionId: string) { return this.inside(this.agentsDir, id(sessionId, "session id")); }
  agent(sessionId: string, name: string) { return this.inside(this.agentDir(sessionId), `${id(name, "agent name")}.json`); }
  /** One lock for all of a session's agents, beside their folder, so archiving the folder leaves it alone. */
  agentsLock(sessionId: string) { return this.inside(this.agentsDir, `${id(sessionId, "session id")}.json`); }
  sessionInbox(sessionId: string) { return this.inside(this.inboxDir, id(sessionId, "session id")); }
  inboxEntry(sessionId: string, questionId: string) {
    return this.inside(this.sessionInbox(sessionId), `${id(questionId, "question id")}.json`);
  }
  image(imageId: string, ext: string) { return this.inside(this.imagesDir, `${id(imageId, "image id")}.${ext}`); }

  private inside(dir: string, name: string): string {
    const full = path.resolve(dir, name);
    if (!full.startsWith(this.home + path.sep)) throw new Error(`refusing a path outside the store: ${full}`);
    return full;
  }
}
