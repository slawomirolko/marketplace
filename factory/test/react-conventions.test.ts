import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const FACTORY_DIR = path.resolve(import.meta.dirname, "..");
const MARKETPLACE_DIR = path.resolve(FACTORY_DIR, "..");
const APP_SRC = path.join(FACTORY_DIR, "app", "src");
const SESSIONS_DIR = path.join(APP_SRC, "sessions");
const SESSIONS_FILE = path.join(APP_SRC, "Sessions.tsx");

const read = (file: string): string => fs.readFileSync(file, "utf8");

const relative = (file: string): string => path.relative(FACTORY_DIR, file);

const filesUnder = (dir: string): string[] => fs.readdirSync(dir, { recursive: true })
  .filter((entry) => typeof entry === "string")
  .map((entry) => path.join(dir, entry))
  .filter((file) => fs.statSync(file).isFile());

const textUnder = (dir: string): string => filesUnder(dir).map(read).join("\n");

const requirePhrase = (target: string, phrase: string): void => {
  assert.ok(fs.existsSync(target), `${target} exists`);
  const text = fs.statSync(target).isDirectory() ? textUnder(target) : read(target);
  assert.ok(text.includes(phrase), `${target} contains "${phrase}"`);
};

const CONVENTION_PHRASES = [
  "`const` arrow functions",
  "`function` declaration",
  "`Intl.DateTimeFormat`",
  "never add a date library",
];

const CONVENTION_DOCS = [
  path.join(MARKETPLACE_DIR, "AGENTS.md"),
  path.join(MARKETPLACE_DIR, "skills", "react", "olko-react-style", "workflow.md"),
];

const componentFiles = (): string[] => [
  SESSIONS_FILE,
  ...fs.readdirSync(SESSIONS_DIR)
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => path.join(SESSIONS_DIR, name))
    .sort(),
];

test("every sessions component declares and exports its own props interface", () => {
  for (const file of componentFiles()) {
    const name = path.basename(file, ".tsx");
    assert.match(read(file), new RegExp(`export interface ${name}Props\\b`), `${relative(file)} exports ${name}Props`);
  }
});

test("the sessions React source has no JSDoc and no function declarations", () => {
  for (const file of [...filesUnder(SESSIONS_DIR), SESSIONS_FILE]) {
    const source = read(file);
    assert.ok(!source.includes("/**"), `${relative(file)} contains no JSDoc comment`);
    assert.ok(!source.includes("function "), `${relative(file)} contains no function declaration`);
  }
});

test("the React rules and agents name the conventions", () => {
  requirePhrase(path.join(MARKETPLACE_DIR, "skills", "react", "olko-react-architecture"), "Every React component declares an exported");
  requirePhrase(path.join(MARKETPLACE_DIR, "skills", "react", "olko-react-style"), "Never write a comment above a function");
  for (const doc of CONVENTION_DOCS) {
    for (const phrase of CONVENTION_PHRASES) {
      requirePhrase(doc, phrase);
    }
  }
  requirePhrase(path.join(MARKETPLACE_DIR, "agents", "opencode", "olko-react-implementer.md"), "Cypress");
  requirePhrase(path.join(MARKETPLACE_DIR, "agents", "opencode", "olko-review-react-lens.md"), "Cypress");
});
