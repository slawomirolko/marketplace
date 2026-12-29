import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const VERDICTS = ["ok", "partial", "wrong", "skip"] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface Repetition {
  easiness: number;
  interval: number;
  repetitions: number;
  nextReview: string;
}

export interface Check {
  date: string;
  /** Question kind, e.g. recall, why, predict, find-the-flaw, tradeoff, transfer. */
  kind: string;
  verdict: Verdict;
  /** True when answered without being told the answer earlier in the session. */
  recall: boolean;
}

export interface SubskillProgress {
  name: string;
  level: number;
  checks: Check[];
  repetition: Repetition;
}

export interface TopicProgress {
  topic: string;
  subskills: Record<string, SubskillProgress>;
}

export interface TopicEntry {
  title: string;
  created: string;
}

export interface LearningIndex {
  topics: Record<string, TopicEntry>;
}

export interface PlanSubskill {
  id: string;
  name: string;
}

export interface Plan {
  topic: string;
  subskills: PlanSubskill[];
}

export interface SubskillView {
  slug: string;
  title: string;
  subskill: string;
  progress: SubskillProgress;
}

/** A question prepared ahead: asked as stored, graded against its hidden key points and model answer. */
export interface QueuedQuestion {
  subskill: string;
  kind: string;
  /** Question text; any visual it needs is inline text, such as a fenced mermaid block. */
  question: string;
  keyPoints: string[];
  modelAnswer: string;
}

export interface QuestionQueue {
  questions: QueuedQuestion[];
}

export interface DueItem {
  slug: string;
  title: string;
  subskill: string;
  name: string;
  nextReview: string;
}

/** SM-2 (Wozniak, 1990) constants used by scheduleReview. */
export const DEFAULT_EASINESS = 2.5;
export const MIN_EASINESS = 1.3;
export const EASINESS_STEP = 0.1;
export const EASINESS_PENALTY_BASE = 0.08;
export const EASINESS_PENALTY_SLOPE = 0.02;
export const MAX_QUALITY = 5;
export const PASS_QUALITY = 3;
export const WRONG_QUALITY = 1;
export const SKIP_QUALITY = 0;
export const FIRST_INTERVAL_DAYS = 1;
export const SECOND_INTERVAL_DAYS = 6;

/** Highest subskill level (5 = can teach it) and the longest gate-memory lesson line. */
export const MAX_LEVEL = 5;
export const MAX_MEMORY_LINE_LENGTH = 300;

/** Questions kept prepared ahead per topic, and the key-point range each one needs. */
export const QUEUE_TARGET = 3;
export const MIN_KEY_POINTS = 2;
export const MAX_KEY_POINTS = 4;

/** SM-2 answer quality per verdict: partial is the lowest pass; wrong and skip reset the schedule. */
const verdictQuality: Record<Verdict, number> = { ok: MAX_QUALITY, partial: PASS_QUALITY, wrong: WRONG_QUALITY, skip: SKIP_QUALITY };

export const idPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function isVerdict(value: string | undefined): value is Verdict {
  return VERDICTS.some((verdict) => verdict === value);
}

export function learningDir(): string {
  return process.env.OLKO_TUTOR_DIR ?? path.join(os.homedir(), ".agents", "learning");
}

/** The learner's local calendar date, so "due today" matches their day. */
export function today(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

export function newRepetition(date: string): Repetition {
  return { easiness: DEFAULT_EASINESS, interval: 0, repetitions: 0, nextReview: date };
}

function nextInterval(reviewNumber: number, previousInterval: number, easiness: number): number {
  const fixedIntervals = [FIRST_INTERVAL_DAYS, SECOND_INTERVAL_DAYS];
  return fixedIntervals[reviewNumber - 1] ?? Math.round(previousInterval * easiness);
}

/** SM-2 update: easiness moves by answer quality; a failed answer restarts the interval sequence. */
export function scheduleReview(previous: Repetition, verdict: Verdict, date: string): Repetition {
  const quality = verdictQuality[verdict];
  const miss = MAX_QUALITY - quality;
  const easiness = Math.max(MIN_EASINESS, previous.easiness + EASINESS_STEP - miss * (EASINESS_PENALTY_BASE + miss * EASINESS_PENALTY_SLOPE));
  if (quality < PASS_QUALITY) {
    return { easiness, interval: FIRST_INTERVAL_DAYS, repetitions: 0, nextReview: addDays(date, FIRST_INTERVAL_DAYS) };
  }
  const repetitions = previous.repetitions + 1;
  const interval = nextInterval(repetitions, previous.interval, easiness);
  return { easiness, interval, repetitions, nextReview: addDays(date, interval) };
}

export function readText(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

export function readJson<T>(file: string, fallback: T): T {
  const text = readText(file);
  return text === "" ? fallback : (JSON.parse(text) as T);
}

function ensureParentDir(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

export function writeJson(file: string, value: unknown): void {
  ensureParentDir(file);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temporary, file);
}

export function indexPath(root: string): string {
  return path.join(root, "index.json");
}

export function progressPath(root: string, slug: string): string {
  return path.join(root, "progress", `${slug}.json`);
}

export function planPath(root: string, slug: string): string {
  return path.join(root, "plans", `${slug}.json`);
}

export function queuePath(root: string, slug: string): string {
  return path.join(root, "queues", `${slug}.json`);
}

export function gateMemoryPath(root: string): string {
  return path.join(root, "web-gate-memory.md");
}

export function readIndex(root: string): LearningIndex {
  return readJson<LearningIndex>(indexPath(root), { topics: {} });
}

export function readProgress(root: string, slug: string): TopicProgress | null {
  return readJson<TopicProgress | null>(progressPath(root, slug), null);
}

/** Never-checked subskills are not due: their review date is only the plan date. */
export function isDue(progress: SubskillProgress, date: string): boolean {
  return progress.checks.length > 0 && progress.repetition.nextReview <= date;
}

export function allSubskills(root: string): SubskillView[] {
  const views: SubskillView[] = [];
  for (const [slug, entry] of Object.entries(readIndex(root).topics)) {
    if (!idPattern.test(slug)) {
      continue;
    }
    const progress = readProgress(root, slug);
    for (const [subskill, subskillProgress] of Object.entries(progress?.subskills ?? {})) {
      views.push({ slug, title: entry.title, subskill, progress: subskillProgress });
    }
  }
  return views;
}

export function dueItems(root: string, date: string): DueItem[] {
  return allSubskills(root)
    .filter((view) => isDue(view.progress, date))
    .map((view) => ({
      slug: view.slug,
      title: view.title,
      subskill: view.subskill,
      name: view.progress.name,
      nextReview: view.progress.repetition.nextReview,
    }))
    .sort((left, right) => left.nextReview.localeCompare(right.nextReview));
}

export function initTopic(root: string, slug: string, date: string): { slug: string; subskills: number } {
  const plan = readJson<Plan | null>(planPath(root, slug), null);
  if (plan === null || plan.subskills.length === 0) {
    throw new Error(`Write ${planPath(root, slug)} with at least one subskill before init.`);
  }
  const previous = readProgress(root, slug)?.subskills ?? {};
  const progress: TopicProgress = { topic: plan.topic, subskills: {} };
  for (const subskill of plan.subskills) {
    if (!idPattern.test(subskill.id)) {
      throw new Error(`Subskill id must match ${idPattern.source}.`);
    }
    progress.subskills[subskill.id] = Object.hasOwn(previous, subskill.id)
      ? previous[subskill.id]
      : { name: subskill.name, level: 0, checks: [], repetition: newRepetition(date) };
  }
  writeJson(progressPath(root, slug), progress);
  const index = readIndex(root);
  if (!Object.hasOwn(index.topics, slug)) {
    index.topics[slug] = { title: plan.topic, created: date };
  }
  writeJson(indexPath(root), index);
  return { slug, subskills: Object.keys(progress.subskills).length };
}

function updateSubskill(root: string, slug: string, subskill: string, change: (current: SubskillProgress) => SubskillProgress): SubskillProgress {
  const progress = readProgress(root, slug);
  if (progress === null) {
    throw new Error(`No progress file for topic '${slug}'. Create the plan first.`);
  }
  const current = Object.hasOwn(progress.subskills, subskill) ? progress.subskills[subskill] : undefined;
  if (current === undefined) {
    throw new Error(`Topic '${slug}' has no subskill '${subskill}'.`);
  }
  const updated = change(current);
  progress.subskills[subskill] = updated;
  writeJson(progressPath(root, slug), progress);
  return updated;
}

export function recordCheck(root: string, slug: string, subskill: string, check: Check): SubskillProgress {
  return updateSubskill(root, slug, subskill, (current) => ({
    ...current,
    checks: [...current.checks, check],
    repetition: scheduleReview(current.repetition, check.verdict, check.date),
  }));
}

export function setLevel(root: string, slug: string, subskill: string, level: number): SubskillProgress {
  if (!Number.isInteger(level) || level < 0 || level > MAX_LEVEL) {
    throw new Error(`Level must be an integer from 0 to ${MAX_LEVEL}.`);
  }
  return updateSubskill(root, slug, subskill, (current) => ({ ...current, level }));
}

function lessonPrefix(lesson: string): string {
  return `- ${lesson} (added: `;
}

export function addGateLesson(root: string, lesson: string): "added" | "duplicate" {
  const line = lesson.trim();
  if (line.length === 0 || line.length > MAX_MEMORY_LINE_LENGTH || /[\r\n]/.test(line)) {
    throw new Error(`A lesson is one line of 1-${MAX_MEMORY_LINE_LENGTH} characters.`);
  }
  const memoryFile = gateMemoryPath(root);
  const existing = readText(memoryFile);
  if (existing.split(/\r?\n/).some((entry) => entry.startsWith(lessonPrefix(line)))) {
    return "duplicate";
  }
  ensureParentDir(memoryFile);
  const date = today();
  fs.appendFileSync(memoryFile, `${existing === "" ? "# Web gate memory\n\n" : ""}${lessonPrefix(line)}${date}, verified: ${date})\n`, "utf8");
  return "added";
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseQueuedQuestion(value: unknown, subskills: Record<string, SubskillProgress>): QueuedQuestion {
  const item = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const { subskill, kind, question, keyPoints, modelAnswer } = item;
  if (typeof subskill !== "string" || !idPattern.test(subskill) || !Object.hasOwn(subskills, subskill)) {
    throw new Error(`Each question needs a subskill of the topic that matches ${idPattern.source}.`);
  }
  if (typeof kind !== "string" || !idPattern.test(kind)) {
    throw new Error(`Kind must match ${idPattern.source}.`);
  }
  if (!isNonEmptyText(question) || !isNonEmptyText(modelAnswer)) {
    throw new Error("Each question needs non-empty question and modelAnswer text.");
  }
  if (!Array.isArray(keyPoints) || keyPoints.length < MIN_KEY_POINTS || keyPoints.length > MAX_KEY_POINTS || !keyPoints.every(isNonEmptyText)) {
    throw new Error(`Each question needs ${MIN_KEY_POINTS}-${MAX_KEY_POINTS} non-empty keyPoints.`);
  }
  return { subskill, kind, question, keyPoints, modelAnswer };
}

function topicSubskills(root: string, slug: string): Record<string, SubskillProgress> {
  const progress = readProgress(root, slug);
  if (progress === null) {
    throw new Error(`No progress file for topic '${slug}'. Create the plan first.`);
  }
  return progress.subskills;
}

export function readQueue(root: string, slug: string): QueuedQuestion[] {
  return readJson<QuestionQueue>(queuePath(root, slug), { questions: [] }).questions;
}

export function addQueuedQuestions(root: string, slug: string, input: unknown): { added: number; queued: number } {
  const subskills = topicSubskills(root, slug);
  const items = Array.isArray(input) ? input : [input];
  if (items.length === 0) {
    throw new Error("Give at least one question.");
  }
  const added = items.map((item) => parseQueuedQuestion(item, subskills));
  const questions = [...readQueue(root, slug), ...added];
  writeJson(queuePath(root, slug), { questions });
  return { added: added.length, queued: questions.length };
}

export function takeNextQuestion(root: string, slug: string): { question: QueuedQuestion | null; remaining: number; refill: boolean } {
  const subskills = topicSubskills(root, slug);
  const current = readQueue(root, slug).filter((item) => Object.hasOwn(subskills, item.subskill));
  const [question = null, ...rest] = current;
  writeJson(queuePath(root, slug), { questions: rest });
  return { question, remaining: rest.length, refill: rest.length < QUEUE_TARGET };
}

export function clearQueue(root: string, slug: string): { cleared: number } {
  const cleared = readQueue(root, slug).length;
  writeJson(queuePath(root, slug), { questions: [] });
  return { cleared };
}
