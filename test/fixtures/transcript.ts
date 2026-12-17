/**
 * Lines of a session transcript as Claude Code writes them: each entry with its uuid and parent, a step
 * being a text, a tool call and its result of about 6 KB, so 170 of them fill the tail a hook reads.
 */
export function longTurnLines() {
  let n = 0;
  const line = (e: object) => `${JSON.stringify({ parentUuid: n === 0 ? null : `u-${n - 1}`, isSidechain: false, sessionId: "cc-1", uuid: `u-${n++}`, timestamp: "2026-10-28T08:00:00.000Z", ...e })}\n`;
  const assistant = (...content: object[]) => line({ type: "assistant", message: { role: "assistant", content } });
  const said = (...texts: string[]) => assistant(...texts.map((text) => ({ type: "text", text })));
  /** A tool call, in one entry with `text` when given, and its result. */
  const call = (...text: string[]) =>
    assistant(...text.map((t) => ({ type: "text", text: t })), { type: "tool_use", id: `t-${n}`, name: "Bash", input: { command: "npm test" } }) +
    line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t-${n - 1}`, content: "x".repeat(3000) }] }, toolUseResult: { stdout: "x".repeat(3000), stderr: "" } });
  return {
    prompt: (text: string) => line({ type: "user", message: { role: "user", content: text } }),
    said,
    call,
    step: (...texts: string[]) => said(...texts) + call(),
    refused: () => line({ type: "user", isMeta: true, message: { role: "user", content: "Stop hook feedback:\nverify failed." } }),
    /** What Claude Code writes in Claude's place: a usage limit, an API error, "No response requested.". */
    notice: (text: string) => line({ type: "assistant", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text }] } }),
    interrupted: () => line({ type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } }),
    /** Lines of Claude Code's own with a uuid, written within milliseconds of a text: what a hook gave, and its Stop hooks' summary. */
    attached: () => line({ type: "attachment", attachment: { type: "hook_success", hookName: "UserPromptSubmit", hookEvent: "UserPromptSubmit", content: "" } }),
    summed: () => line({ type: "system", subtype: "stop_hook_summary", hookCount: 2 }),
    over: () => line({ type: "system", subtype: "turn_duration", durationMs: 9 }),
  };
}
