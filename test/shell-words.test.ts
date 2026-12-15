import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { simpleCommands, UnreadableCommandLine } from "../src/core/shell-words.ts";

const argvs = (line: string) => simpleCommands(line).map((c) => c.argv);
const programs = (line: string) => simpleCommands(line).map((c) => c.program);

describe("simple commands of a shell command line", () => {
  it("splits at every separator and line break", () => {
    assert.deepEqual(argvs("a 1; b 2 & c && d || e | f |& g"), [["a", "1"], ["b", "2"], ["c"], ["d"], ["e"], ["f"], ["g"]]);
    assert.deepEqual(argvs("(a) && { b; }\nc"), [["a"], ["b"], ["c"]]);
    assert.deepEqual(argvs(""), []);
    assert.deepEqual(argvs("  ;; \n"), []);
  });

  it("unquotes words as the shell does, and keeps quoted separators inside them", () => {
    assert.deepEqual(argvs(`git commit -m "wip; agent-desk board move pay Done"`), [["git", "commit", "-m", "wip; agent-desk board move pay Done"]]);
    assert.deepEqual(argvs(`echo 'a "b" | c' "d \\"e\\" \\$f \\g" h\\ i`), [["echo", 'a "b" | c', 'd "e" $f \\g', "h i"]]);
    assert.deepEqual(argvs(`"agent-desk" board move`), [["agent-desk", "board", "move"]]);
    assert.deepEqual(argvs("$'a\\'b' c"), [["a'b", "c"]]);
    assert.deepEqual(argvs("a\\\nb c"), [["ab", "c"]], "a backslash before a line break joins the lines");
    assert.deepEqual(argvs("echo 'never closed"), [["echo", "never closed"]]);
  });

  it("names a command's program by its basename, its first word as written", () => {
    assert.deepEqual(simpleCommands("/usr/local/bin/agent-desk board add x"), [{ program: "agent-desk", argv: ["/usr/local/bin/agent-desk", "board", "add", "x"] }]);
    assert.deepEqual(programs("./bin/agent-desk"), ["agent-desk"]);
  });

  it("passes over leading keywords and assignments", () => {
    assert.deepEqual(argvs("for x in 1; do agent-desk board tick pay $x; done"), [["for", "x", "in", "1"], ["agent-desk", "board", "tick", "pay", "$x"]]);
    assert.deepEqual(argvs("if true; then a; elif b; then c; else d; fi"), [["true"], ["a"], ["b"], ["c"], ["d"]]);
    assert.deepEqual(argvs("while ! a; do b; done; until c; do :; done"), [["a"], ["b"], ["c"], [":"]]);
    assert.deepEqual(argvs("time -p a"), [["a"]]);
    assert.deepEqual(argvs("A=1 B='2 3' a x"), [["a", "x"]]);
    assert.deepEqual(argvs("A=1"), [], "an assignment alone runs nothing");
    assert.deepEqual(argvs(`"A=1" a`), [["A=1", "a"]], "a quoted word is not an assignment");
    assert.deepEqual(argvs(`"if" a`), [["if", "a"]], "nor a keyword");
    assert.deepEqual(argvs("echo if then"), [["echo", "if", "then"]], "keywords only where a command starts");
    for (const line of ["function f { agent-desk board add x; }", "function f() { agent-desk board add x; }", "f() { agent-desk board add x; }"]) assert.deepEqual(argvs(line).at(-1), ["agent-desk", "board", "add", "x"], `a function's body: ${line}`);
    assert.deepEqual(argvs("echo function f {"), [["echo", "function", "f", "{"]], "braces and function only where a command starts");
    for (const line of ["coproc agent-desk board add x", "coproc A=1 agent-desk board add x", "coproc N { agent-desk board add x; }", "coproc echo { agent-desk board add x; }", "time -p agent-desk board add x"]) assert.deepEqual(argvs(line), [["agent-desk", "board", "add", "x"]], line);
    assert.deepEqual(argvs("coproc N agent-desk board add x"), [["N", "agent-desk", "board", "add", "x"]], "a NAME only before a compound command: else the command");
    const write = ["agent-desk", "board", "add", "x"];
    for (const keywords of ["function f {", "time -p", "coproc", "coproc N", "{ time -p"]) {
      const line = `echo "$(${keywords} case x in x) :;; esac; ${keywords.includes("{") ? "}; " : ""}agent-desk board add x)"`;
      assert.deepEqual(argvs(line).filter((argv) => argv[0] === "agent-desk"), [write], `a case after ${keywords}, its pattern's ) closing nothing: ${line}`);
    }
  });

  it("reads the command a wrapper runs as a command too", () => {
    const inner = ["agent-desk", "board", "move", "pay", "Done"];
    for (const line of ["env agent-desk board move pay Done", "env -i -u HOME A=b -- agent-desk board move pay Done", "sudo -E -u root agent-desk board move pay Done", "sudo -Eu root agent-desk board move pay Done", "sudo -uroot A=b agent-desk board move pay Done", "exec -a x agent-desk board move pay Done", "nohup agent-desk board move pay Done", "command -p agent-desk board move pay Done", "xargs -0 -n 1 -I{} agent-desk board move pay Done", "nice -n 5 agent-desk board move pay Done", "timeout -s KILL 10 agent-desk board move pay Done", "sudo env A=b nohup agent-desk board move pay Done", "builtin agent-desk board move pay Done", "stdbuf -oL -e 0 agent-desk board move pay Done", "stdbuf --output=L agent-desk board move pay Done", "npx -y -p agent-desk agent-desk board move pay Done"]) {
      assert.deepEqual(argvs(line).at(-1), inner, line);
      assert.equal(argvs(line)[0]?.[0], line.split(" ")[0], `the wrapper itself first: ${line}`);
    }
    assert.deepEqual(argvs("command -v agent-desk"), [["command", "-v", "agent-desk"]], "command -v runs nothing");
    assert.deepEqual(argvs("sudo -l agent-desk board move"), [["sudo", "-l", "agent-desk", "board", "move"]], "sudo -l only lists");
    assert.deepEqual(argvs("env"), [["env"]]);
    assert.deepEqual(argvs("exec >log"), [["exec"]]);
  });

  it("reads the commands of a substitution, in double quotes too, and of a shell's -c script and eval's", () => {
    assert.deepEqual(argvs(`echo "$(agent-desk board lock "pay")"`), [["agent-desk", "board", "lock", "pay"], ["echo", '$(agent-desk board lock "pay")']]);
    assert.deepEqual(argvs("x=`agent-desk board lock pay`"), [["agent-desk", "board", "lock", "pay"]]);
    assert.deepEqual(argvs("echo `a \\`b\\``"), [["b"], ["a", "`b`"], ["echo", "`a \\`b\\``"]]);
    assert.deepEqual(argvs("a $(b $(c) d) e"), [["c"], ["b", "$(c)", "d"], ["a", "$(b $(c) d)", "e"]]);
    assert.deepEqual(argvs("diff <(a) >(b)"), [["a"], ["b"], ["diff", "<(a)", ">(b)"]]);
    assert.deepEqual(argvs(`bash -c "agent-desk board move pay Done"`).at(-1), ["agent-desk", "board", "move", "pay", "Done"]);
    assert.deepEqual(argvs("sh -ec 'cd x && a'"), [["sh", "-ec", "cd x && a"], ["cd", "x"], ["a"]]);
    assert.deepEqual(argvs("/bin/bash -o pipefail -lc 'a | b'"), [["/bin/bash", "-o", "pipefail", "-lc", "a | b"], ["a"], ["b"]]);
    assert.deepEqual(argvs("zsh -c -- a"), [["zsh", "-c", "--", "a"], ["a"]]);
    assert.deepEqual(argvs("bash -eo pipefail -c 'a'"), [["bash", "-eo", "pipefail", "-c", "a"], ["a"]], "an option cluster ending in one that takes a value");
    assert.deepEqual(argvs("bash script.sh -c x"), [["bash", "script.sh", "-c", "x"]], "a script file, not a -c script");
    assert.deepEqual(argvs("eval 'a; b'"), [["eval", "a; b"], ["a"], ["b"]]);
  });

  it("reads a shell's options only in the forms sh, bash, zsh, dash and ksh all read alike, and refuses any other", () => {
    const desk = ["agent-desk", "board", "add", "x"];
    for (const line of ["sh -c 'agent-desk board add x'", "bash -c 'agent-desk board add x'", "bash -lc 'agent-desk board add x'", "bash -ec 'agent-desk board add x'", "bash -eo pipefail -c 'agent-desk board add x'", "bash -e -o pipefail -c 'agent-desk board add x'", "bash -euxo pipefail -c 'agent-desk board add x'", "bash -c -e 'agent-desk board add x'", "bash -co errexit 'agent-desk board add x'", "zsh -c 'agent-desk board add x'", "dash -c 'agent-desk board add x'", "ksh -fC -c 'agent-desk board add x'", "sh -c -- 'agent-desk board add x'", "env bash -c 'agent-desk board add x'"]) {
      assert.deepEqual(argvs(line).at(-1), desk, line);
    }
    // As Claude Code's Bash tool runs a command.
    const tool = `/bin/bash -c -l "source /home/u/.claude/shell-snapshots/snapshot-bash-1.sh && eval 'agent-desk board add x' \\< /dev/null && pwd -P >| /tmp/claude-1-cwd"`;
    assert.deepEqual(programs(tool), ["bash", "source", "eval", "agent-desk", "pwd"], tool);
    for (const line of ["bash -noprofile -c 'agent-desk board add x'", "sh -login -c 'agent-desk board add x'", "bash -rcfile /dev/null -c 'agent-desk board add x'", "bash --norc -c 'agent-desk board add x'", "bash -c + 'agent-desk board add x'", "bash + -c 'agent-desk board add x'", "bash - -c 'agent-desk board add x'", "ksh -oerrexit -c 'agent-desk board add x'", "zsh -bc '-x; agent-desk board add x'", "zsh -c- 'agent-desk board add x'", "zsh -cO 'agent-desk board add x'", "zsh -Oc 'agent-desk board add x'", "zsh -O -c 'agent-desk board add x'", "bash +c 'agent-desk board add x'", "bash -oc errexit 'agent-desk board add x'", "bash -o -c 'agent-desk board add x'", "bash -sc 'agent-desk board add x'", "env bash -noprofile -c 'agent-desk board add x'"]) {
      assert.throws(() => simpleCommands(line), (error) => error instanceof UnreadableCommandLine && /^shell command line runs (ba|z|k)?sh with .+, which sh, bash, zsh, dash and ksh do not all read alike: it is not read/.test(error.message), line);
    }
    for (const line of ["dash -o stdin -c 'a'", "dash -o shinstdin -c 'a'", "dash -c -o stdin 'a'"]) assert.throws(() => simpleCommands(line), { message: /both -c and an option that reads its input/ }, line);
    // A shell whose options are not read: its command line is refused, not read as one command.
    for (const line of ["mksh -c 'agent-desk board add x'", "fish -c 'agent-desk board add x'", "busybox sh -c 'agent-desk board add x'", "env mksh -c 'a'"]) assert.throws(() => simpleCommands(line), { message: /^shell command line runs \w+, a shell whose arguments are not read/ }, line);
    assert.throws(() => simpleCommands("bash -noprofile -c x"), { message: /^shell command line runs bash with the option word "-noprofile",/ });
  });

  it("leaves out redirections, here-documents and comments", () => {
    assert.deepEqual(argvs("make 2>&1 >out.log | tee -a log < in &> all >> more"), [["make"], ["tee", "-a", "log"]]);
    assert.deepEqual(argvs("cat <<EOF\nagent-desk board move pay Done\nEOF\nls -la"), [["cat"], ["ls", "-la"]]);
    assert.deepEqual(argvs("cat <<-'END' | wc\n\tagent-desk board move\n\tEND\nb"), [["cat"], ["wc"], ["b"]]);
    assert.deepEqual(argvs("grep x <<< 'agent-desk board move'"), [["grep", "x"]]);
    assert.deepEqual(argvs("a # agent-desk board move\nb#c"), [["a"], ["b#c"]]);
  });

  it("finds where a substitution ends as it reads the line, past here-documents, $'…', comments, case patterns and ${ }", () => {
    const write = ["agent-desk", "board", "tick", "pay", "wire"];
    const commit = "git commit -m \"$(cat <<'EOF'\nDo not touch what we don't own\nEOF\n)\" && agent-desk board tick pay wire";
    assert.deepEqual(argvs(commit), [["cat"], ["git", "commit", "-m", "$(cat <<'EOF'\nDo not touch what we don't own\nEOF\n)"], write]);
    const writes = [
      commit,
      "echo $(echo $'\\')'; agent-desk board tick pay wire; echo y)",
      "echo $(true # )'\nagent-desk board tick pay wire\necho \"'\")",
      "git commit -m \"$(cat <<-'EOF'\n\tDon't ) stop\n\tEOF\n)\" && agent-desk board tick pay wire",
      "git commit -m \"$(cat <<EOF\nDon't ) stop\nEOF\n)\" && agent-desk board tick pay wire",
      'git commit -m "$(cat <<"EOF"\nDon\'t ) stop\nEOF\n)" && agent-desk board tick pay wire',
      "echo \"$(cat <<A <<'B'\nit's ) \nA\nB ) it's\nB\n)\"; agent-desk board tick pay wire",
      "echo `cat <<EOF\nit's\nEOF\n`; agent-desk board tick pay wire",
      "echo \"$(echo $'a\\\\'; echo $'\\')')\"; agent-desk board tick pay wire",
      "echo \"$(\n# it's ) here\necho a\n)\"; agent-desk board tick pay wire",
      "echo \"$(# it's )\nagent-desk board tick pay wire\n)\"",
      'echo "$(case a in a) agent-desk board tick pay wire;; esac)"',
      'echo "$(case a in (a) echo C;; b|c) echo D;& *) case b in b) true;; esac;; esac; agent-desk board tick pay wire)"',
      'echo "$(echo ${x:-)} ; agent-desk board tick pay wire)"',
      "echo \"${x:-'}'} \\\"} $(agent-desk board tick pay wire)\"",
    ];
    for (const line of writes) assert.deepEqual(argvs(line).filter((argv) => argv[0] === "agent-desk"), [write], line);
    const mentions = [
      "git commit -m \"$(cat <<'EOF'\nRun agent-desk board tick pay wire when it's done\nEOF\n)\"",
      "cat <<-EOF\n\tagent-desk board tick pay wire\n\tEOF",
      'echo "$(echo hi # agent-desk board tick pay wire\n)"',
      'echo "${x:-agent-desk board tick pay wire}"',
      'echo "$(case a in a) echo agent-desk board tick pay wire;; esac)"',
    ];
    for (const line of mentions) assert.deepEqual(argvs(line).filter((argv) => argv[0] === "agent-desk"), [], line);
    assert.deepEqual(argvs("echo $(cat <<EOF) after\nagent-desk board tick pay wire\nEOF"), [["cat"], ["echo", "$(cat <<EOF)", "after"], write, ["EOF"]], "a here-document a substitution leaves unended ends with it, as in bash");
    assert.throws(() => simpleCommands("x=$(cat <<EOF\nhi\nEOF)\nagent-desk board tick pay wire\nEOF\n)"), /^UnreadableCommandLine: shell command line ends a here-document in a substitution with its delimiter and `\)` on one line, which shells read differently/);
  });

  it("reads an unquoted here-document's body as bash expands it, and leaves a quoted one's as written", () => {
    const write = ["agent-desk", "board", "tick", "pay", "wire"];
    const writes = [
      "git commit -m \"$(cat <<EOF\nRun `agent-desk board tick pay wire` when done\nEOF\n)\"",
      "cat <<EOF\n$(agent-desk board tick pay wire)\nEOF",
      "cat <<-EOF\n\t${x:-$(agent-desk board tick pay wire)}\n\tEOF",
      "cat <<EOF\nit's \"$(agent-desk board tick pay wire)\"\nEOF",
      "cat <<EOF\n'$(agent-desk board tick pay wire)'\nEOF",
      "cat <<EOF\n\\\\$(agent-desk board tick pay wire)\nEOF",
      "cat <<EOF\n${x:-'$(agent-desk board tick pay wire)'}\nEOF",
      "cat <<EOF\na\\\nEOF\n' $(agent-desk board tick pay wire)\nEOF",
      "cat <<'EOF'\na\\\nEOF\nagent-desk board tick pay wire",
      "cat <<EOF\n$(echo\nEOF\nagent-desk board tick pay wire\n)\nEOF",
      "echo \"${x:-'$(agent-desk board tick pay wire)'}\"",
      "echo \"${x:-${y:-$'$(agent-desk board tick pay wire)'}}\"",
    ];
    for (const line of writes) assert.deepEqual(argvs(line).filter((argv) => argv[0] === "agent-desk"), [write], line);
    const mentions = [
      "cat <<'EOF'\n$(agent-desk board tick pay wire) `agent-desk board tick pay wire` ${x:-$(agent-desk board tick pay wire)}\nEOF",
      'cat <<"EOF"\n$(agent-desk board tick pay wire)\nEOF',
      "cat <<E\\OF\n$(agent-desk board tick pay wire)\nEOF",
      "cat <<-'EOF'\n\t`agent-desk board tick pay wire`\n\tEOF",
      "cat <<EOF\n\\$(agent-desk board tick pay wire) \\`agent-desk board tick pay wire\\`\nEOF",
      "cat <<EOF\na\\\nEOF\nagent-desk board tick pay wire\nEOF",
      "echo ${x:-'$(agent-desk board tick pay wire)'}",
    ];
    for (const line of mentions) assert.deepEqual(argvs(line).filter((argv) => argv[0] === "agent-desk"), [], line);
    assert.deepEqual(argvs("cat <<EOF | wc\n$(a) `b`\nEOF\nc"), [["cat"], ["wc"], ["a"], ["b"], ["c"]]);
  });

  it("reads arithmetic to its end, its << a shift and not a here-document, and the substitutions in it", () => {
    const write = ["agent-desk", "board", "tick", "pay", "wire"];
    const writes = [
      "(( n <<= 1 ))\nagent-desk board tick pay wire",
      "n=1; (( n << 2 ))\nagent-desk board tick pay wire",
      "for (( i=1; i<<2 < 0; )); do :; done\nagent-desk board tick pay wire",
      "echo $[ 1 << 2 ]\nagent-desk board tick pay wire",
      "echo \"$((1<<2))\"\nagent-desk board tick pay wire",
      "(( $(agent-desk board tick pay wire) ))",
      "echo $(( `agent-desk board tick pay wire` + 1 ))",
      "echo $(( '$(agent-desk board tick pay wire)' ))",
      "echo $[ '$(agent-desk board tick pay wire)' ]",
      "echo $(( 1 # $(agent-desk board tick pay wire)\n))",
      "echo $((true) ; (agent-desk board tick pay wire))",
      "((true) ; (agent-desk board tick pay wire))",
    ];
    for (const line of writes) assert.deepEqual(argvs(line).filter((argv) => argv[0] === "agent-desk"), [write], line);
    assert.deepEqual(argvs("echo $((1<<2)) $[2<<1]; (( n <<= 1 ))"), [["echo", "$((1<<2))", "$[2<<1]"]]);
    assert.deepEqual(argvs("echo $((a) | (b))"), [["a"], ["b"], ["echo", "$((a) | (b))"]], "subshells in a substitution, read as commands");
    assert.deepEqual(argvs("echo $(($(a)) ; (b))"), [["a"], ["$(a)"], ["b"], ["echo", "$(($(a)) ; (b))"]], "what a failed (( read is dropped before the re-read");
    for (const line of ["echo $(( ${x:-1 ))\nagent-desk board tick pay wire", "echo $[${x:-1 ]\nagent-desk board tick pay wire", "echo $(( $[ 1 ))\nagent-desk board tick pay wire", "cat <<EOF\n`agent-desk board tick pay wire`\\\n"]) {
      assert.deepEqual(argvs(line).filter((argv) => argv[0] === "agent-desk"), [["agent-desk", "board", "tick", "pay", "wire"]], line);
    }
  });

  it("refuses a line too long, too deep or too costly to read with its own error, at once, rather than reading half of it, and reads a long hostile one fast", () => {
    // This thread's CPU time, not the wall clock: a loaded machine queues the thread but does not make it work more.
    const fast = (what: string, line: string, run: () => void) => {
      const started = process.threadCpuUsage();
      run();
      const spent = process.threadCpuUsage(started);
      assert.ok((spent.user + spent.system) / 1000 < 2000, `${what} fast: ${line.slice(0, 40)}`);
    };
    const refused = (line: string, reason: RegExp) =>
      fast("refused", line, () => assert.throws(() => simpleCommands(line), (error) => error instanceof UnreadableCommandLine && reason.test(error.message), line.slice(0, 40)));
    const deep = /^shell command line nested more than 32 levels deep/;
    refused(`${"$(".repeat(40)}a${")".repeat(40)}`, deep);
    refused(`${"$(".repeat(33)}a${")".repeat(33)}; agent-desk board move pay Done`, deep);
    refused("$(".repeat(20000), deep);
    refused("${".repeat(20000), deep);
    refused('"${x:-"$('.repeat(20000), deep);
    refused('"$('.repeat(20000), deep);
    refused(`${"env ".repeat(20000)}agent-desk board add x`, deep);
    refused(`${"eval ".repeat(40)}x`, deep);
    refused("env ".repeat(200000), /^shell command line costs more than 4000000 characters and words to read/);
    refused(`${'bash -c "$('.repeat(20)}x${')"'.repeat(20)}`, /^shell command line costs more than/); // each level read twice over
    refused("a".repeat(1_000_001), /^shell command line of 1000001 characters, more than the 1000000 read/);
    assert.deepEqual(argvs(`${"$(".repeat(5)}a${")".repeat(5)}`)[0], ["a"]);
    assert.deepEqual(argvs(`${"env ".repeat(30)}a`).at(-1), ["a"], "wrappers within the depth are read");
    assert.equal(simpleCommands(`$(${"a;".repeat(300000)})`).length, 300001, "a long flat line is read whole");
    const read = (line: string, commands: number) => fast("read", line, () => assert.equal(simpleCommands(line).length, commands, line.slice(0, 40)));
    read(`"$(${"case a in a) b;; esac;".repeat(45000)})"`, 90001);
    read(`$(cat <<'EOF'\n${"it's ) # `\n".repeat(80000)}EOF\n)`, 2);
    read(`$(cat <<EOF\n${"it's ) # `\n".repeat(80000)}EOF\n)`, 40002); // each pair of backticks a substitution bash runs
    read(`echo "$(${"echo ${x:-')'} \"$(a)\" $'\\'';".repeat(30000)})"`, 60001);
    read(`${"cat <<a ".repeat(90000)}\n${"a\n".repeat(90000)}`, 1);
  });
});
