import { dueItems, learningDir, today } from "./store.ts";

const MAX_TITLE_LENGTH = 60;

/** Titles reach every session's context, so keep them short and printable. */
function safeTitle(title: string): string {
  return title.replace(/[^\p{L}\p{N} .,:()'/+-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_LENGTH);
}

/** A SessionStart hook must never block a session, so a broken store only skips the reminder. */
try {
  const due = dueItems(learningDir(), today());
  if (due.length > 0) {
    const topics = [...new Set(due.map((item) => safeTitle(item.title)))].join(", ");
    console.log(`Learning reviews due: ${due.length} subskill(s) in ${topics}. Ask to "review my learning" or "quiz me" to practise.`);
  }
} catch {
}
