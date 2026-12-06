---
name: grill-with-docs
version: 1.9.0
description: A grilling session that stress-tests a plan against the project's documented domain model — sharpens fuzzy terminology, challenges it against the existing glossary, cross-references it with the code, and updates documentation (CONTEXT.md, ADRs) inline as decisions crystallize. The domain-aware variant of grill-me — use this instead when the repo has (or should have) a CONTEXT.md glossary or docs/adr/ decision records. Triggers include "grill with docs", "stress-test this against our domain model", "does this match our language", "check this against our glossary", "grill this and update the docs", or any time a non-trivial plan needs to be reconciled with the project's documented decisions.
origin: vendored
---

# Grill With Docs

Interview the user about every material part of the plan until you reach shared understanding. Ask exactly ONE question per turn. Record the user's answer in the plan tracker BEFORE asking the next question. Recommend an answer for the question you ask.

Wait for the answer before asking anything else. If an answer raises a new question, ask it in the next turn. If the codebase can answer a question, inspect it instead of asking the user.

A batch of questions may be enumerated in the plan tracker as one decision set. That bookkeeping does not change the presentation rule: the user still sees exactly one question per turn, and the full re-validation cycle still runs only after the last question in the batch is closed.

## Answered-question recall (MANDATORY)

Before drafting any question, re-read the whole conversation with the user and the plan tracker. A question whose answer is already present is a skill violation, equal in severity to an unanswerable question.

- **An answer is any stated intent**, not only a numbered reply: a decision list, a directive ("do X"), a recommendation embedded in an instruction, a rejection naming the wanted outcome, or an approval that fixes the shape of the result. Treat it as the decision even when it arrived before the grill started or inside a message about something else.
- **Sweep before you draft.** Take the topic's own key noun from the option you are about to write and search three places: this conversation, the tracker, the decision registry. Any hit that settles the topic means act on it — record the decision, then move to the next topic.
- **Ambiguity is not absence.** If the user answered partially or in different words, quote the sentence and ask only about the genuine remainder; never re-ask the settled half.
- **A rejected question is an answer.** When the user says a question was already answered, record the answer they pointed at and continue with the remaining work. Do not apologise and then re-ask it in another turn, under another number, or inside a report.
- **Report lines are not questions.** Never smuggle an undecided topic into a `Missing …` line, a "not ready" list, or a summary. If a topic is genuinely open, it becomes its own next question only after the recall sweep confirms no answer exists.

A turn that re-asks a settled topic is a defect of the same class as a fabricated fact: it wastes the user's decision and makes the decision register untrustworthy.

## Question content (MANDATORY)

A question the user cannot evaluate is a skill violation. Every question MUST contain, in this order:

1. **Problem** — one or two short lines: what is undecided, and the verified fact that forces a decision (`file:line` when the fact comes from code).
2. **Why I am asking** — what breaks, or what becomes unverifiable, if nobody decides.
3. **Glossary** — every domain term used in the question is defined in one clause. Never make the user decode internal names.
4. **Options** — exactly 3. The first is the recommendation, marked as recommended. Per option, BOTH consequences as one-line bullets:
   - **Business** — what the user will see or be able to conclude; what stays unverifiable; what risk is accepted.
   - **Change scope** — concrete footprint: files to create/change, migrations, new producers, tests, config keys. Write "no change" only when it is truly zero.

The recommendation states its reason in one line. Never present a known-broken option as its equal: if an option carries a defect, name that defect inside the option.

### Question eligibility

A question covers business scope, domain terminology, or a trade-off — never the form of an artifact. Before it is shown:

- **Worth asking at all.** Ask only when two or more legal options produce materially different behaviour, scope, risk, or verification AND no convention, sibling precedent, code fact, or locked decision picks one. Otherwise decide it, record a derived decision naming that precedent, and move on. Labels, criterion ids, naming, file order, formatting, casing, and message wording follow the repo's conventions — deciding them is the work, not a question.
- **Options differ.** A turn whose three options all declare `Change scope: no change` decides nothing; derive the answer instead.
- **No self-consistency questions.** A contradiction between an artifact and verified code, or between an artifact and a decision already locked, is a defect to fix in the same change — never a question and never an option.
- **Every option must be legal.** If an option would leave an artifact contradicting a verified fact or a locked decision, delete it and re-derive the set. An option whose outcome is "leave the specification broken" is not a choice.
- **Recall-checked, never re-litigated.** The topic survived the recall sweep above, and no answer already exists under other wording; an option that undoes or postpones a decision is forbidden unless the user themself changed it.
- **Genuinely open.** If the proposed decision record already settles what the question asks, act on it and drop the wording.
- **Name the deliverables.** A question states which artifacts the answer will change; one whose answer changes nothing is not asked.

A derived decision names the convention, precedent (`file:line` or sibling issue id) or code fact it follows, carries the same weight as an answer, and is recorded in the plan tracker — never left as an open item.

## Question format

NEVER use the `question` tool or any interactive picker for grilling questions. Collapsed option fields render as unreadable walls of text on desktop and do not work on phones. ALWAYS ask in chat prose: exactly one question per message, formatted for ANY device.

Render every question exactly like this example — short bold section labels, one-line bullets, a blank line between blocks, no tables, no walls of text:

```
## Question 1 of 3 — Retention window

**Problem:**
- `NotificationRetentionHostedService` deletes rows older than 90 days, but the inbox's first window is 7 days.
- Undecided: whether the acceptance run may rely on the sweep, or must create its own fixtures.

**Why I am asking:**
- Without this decision the acceptance run cannot tell "no data" from "data already swept".

**Glossary:**
- **retention sweep** — the 24h job that deletes notifications older than the retention window

**Options:**

**1. Own fixtures — RECOMMENDED**
- Why: the run is independent of the sweep schedule.
- Business: the acceptance run always shows the same result.
- Change scope: no change; reuses the existing test builders.

**2. Wait for the sweep**
- Business: the result depends on the job having run — the run is flaky.
- Change scope: no change.

**3. Shorten retention to 1 day**
- Business: real user data is lost after a day — defect: unacceptable data loss.
- Change scope: `NotificationRetention__RetentionDays` default in config.

---

**Answer: 1, 2, or 3** (or your own words).
```

Rules:

1. The **first** option is always the recommended answer; mark it RECOMMENDED and state its reason in one line.
2. The other two are genuine alternative paths the user might prefer.
3. Do NOT add a manual catch-all option as one of the three — the user may always answer in prose.
4. Keep the option label short; put the two consequences as one-line bullets in the option body.
5. Accept a single digit (1/2/3) as the answer.

Each question must render **exactly 3 options**. A grilling turn that asks a question without the per-option business consequence AND change-scope consequence is a skill violation, even if the reasoning is correct.

This skill is the domain-aware sibling of `max:grill-me`. `grill-me` reports ambiguities by dimension. `grill-with-docs` checks the plan against the project's terms and decisions, then updates the relevant docs as decisions are made.

---

## Adaptation

1. Read `.agents/skill-config.md` when present.
2. If `projectAdapter` is not `false`, load `.agents/skills/grill-with-docs/project.md` when present.
3. Apply rules in this order: Configuration, Project Adapter, AGENTS.md, then Marketplace Skill.
4. Run with the defaults below when no higher-priority layer overrides them.

## Language and decision recording

- Read `userResponseLanguage` from `.agents/skill-config.md`. Use that language for every question, explanation, and user-facing response in the grill. If the user explicitly requests another language for the current conversation, that request overrides the configured default for that conversation.
- When recording a user answer in a repository plan/tracker, use `userDecisionRecordLanguage` and `userDecisionRecordStyle`. Translate the decision into a concise, faithful statement in the configured language; preserve identifiers and any exact wording whose meaning or approval depends on the original. Do not add interpretation or change the decision while compressing it.
- Defaults when unset: response language = detect from the user's current message; decision record language = repository documentation language; record style = concise translation.

Recognized configuration keys:

- `projectAdapter`: default `true`; controls loading the project adapter.
- `conventionDiscovery`: default `false`; when `true`, inspect the repository to find context docs, ADRs, and code answers.
- `grillQuestionMode`: default `one-per-turn`; ask exactly one question, record the answer, then ask the next.
- `grillExploration`: default `code-and-docs-when-answerable`; inspect code/docs instead of asking when the answer is discoverable and allowed.
- `userResponseLanguage`: language for questions and user-facing grill responses; default `auto-detect`.
- `userDecisionRecordLanguage`: language for concise tracker records of user decisions; default repository documentation language.
- `userDecisionRecordStyle`: how to record user decisions; default `concise-translation`.
- `contextMapPath`: default `CONTEXT-MAP.md`; overrides the multi-context map path.
- `contextFileName`: default `CONTEXT.md`; overrides context glossary file name.
- `adrDirectory`: default `docs/adr`; overrides ADR directory.

Defaults:

- Domain-aware: reconcile plans with glossary language, ADRs, and code behavior.
- Isolated: do not load other skills unless the project adapter explicitly declares `uses`.
- Lazy writes: create context and ADR files only when there is resolved content to capture.

- Sections moved to [SKILL-domain-and-session.md](./SKILL-domain-and-session.md): ## Domain awareness, ## During the session
