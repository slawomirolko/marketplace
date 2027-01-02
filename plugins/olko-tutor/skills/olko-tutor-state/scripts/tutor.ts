import fs from "node:fs";
import {
  addGateLesson,
  addQueuedQuestions,
  clearQueue,
  dueItems,
  gateMemoryPath,
  idPattern,
  initTopic,
  isVerdict,
  learningDir,
  readIndex,
  readProgress,
  readQueue,
  readText,
  recordCheck,
  setLevel,
  takeNextQuestion,
  today,
  VERDICTS,
} from "./store.ts";

function requireId(label: string, value: string | undefined): string {
  if (value === undefined || !idPattern.test(value)) {
    throw new Error(`${label} must match ${idPattern.source}.`);
  }
  return value;
}

function record(root: string, args: string[]): unknown {
  const positionals = args.filter((arg) => !arg.startsWith("--"));
  const [slug, subskill, verdict, kind] = positionals;
  if (positionals.length !== 4 || !isVerdict(verdict)) {
    throw new Error(`Usage: record <slug> <subskill> <${VERDICTS.join("|")}> <kind> [--recall]`);
  }
  return recordCheck(root, requireId("Topic slug", slug), requireId("Subskill id", subskill), {
    date: today(),
    kind: requireId("Kind", kind),
    verdict,
    recall: args.includes("--recall"),
  });
}

/** Lessons come on stdin only, so the shell never expands model-written text. */
function gateMemory(root: string, args: string[]): unknown {
  if (args[0] === "show") {
    const memoryFile = gateMemoryPath(root);
    return { path: memoryFile, content: readText(memoryFile) };
  }
  if (args[0] === "add" && args[1] === "-" && args.length === 2) {
    return { result: addGateLesson(root, fs.readFileSync(0, "utf8")) };
  }
  throw new Error("Usage: gate-memory show | gate-memory add - (lesson on stdin)");
}

function queue(root: string, args: string[]): unknown {
  const [action, slugArg, ...extra] = args;
  const usage = "Usage: queue add <slug> - (JSON question or array on stdin) | queue next <slug> | queue list <slug> | queue clear <slug>";
  if (action === "add" && extra.length === 1 && extra[0] === "-") {
    return addQueuedQuestions(root, requireId("Topic slug", slugArg), JSON.parse(fs.readFileSync(0, "utf8")));
  }
  if (extra.length > 0) {
    throw new Error(usage);
  }
  switch (action) {
    case "next":
      return takeNextQuestion(root, requireId("Topic slug", slugArg));
    case "list": {
      const questions = readQueue(root, requireId("Topic slug", slugArg));
      return { count: questions.length, questions };
    }
    case "clear":
      return clearQueue(root, requireId("Topic slug", slugArg));
    default:
      throw new Error(usage);
  }
}

function run(args: string[]): unknown {
  const root = learningDir();
  const [command, ...rest] = args;
  switch (command) {
    case "init":
      return initTopic(root, requireId("Topic slug", rest[0]), today());
    case "record":
      return record(root, rest);
    case "level":
      return setLevel(root, requireId("Topic slug", rest[0]), requireId("Subskill id", rest[1]), Number(rest[2]));
    case "due":
      return dueItems(root, today());
    case "status":
      return rest[0] === undefined ? { root, topics: readIndex(root).topics } : readProgress(root, requireId("Topic slug", rest[0]));
    case "gate-memory":
      return gateMemory(root, rest);
    case "queue":
      return queue(root, rest);
    default:
      throw new Error("Commands: init, record, level, due, status, gate-memory, queue");
  }
}

try {
  console.log(JSON.stringify(run(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
