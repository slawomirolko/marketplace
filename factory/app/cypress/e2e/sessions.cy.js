const POLISH_INTERFACE_WORDS = ["Sesje", "Dołącz", "Podłącz", "Uruchom", "Brak", "nieznany", "Pomiary", "Koszt", "Źródło", "Wejście", "Wyjście", "Czas"];
const POLISH_DATE = /^\d{2}\.\d{2}\.\d{4}/;
const TERMINAL_STATUSES = ["done", "stopped", "cancelled", "failed"];
const MAX_ATTACH_ROWS = 25;

const audit = { lang: null, text: [], sessionDates: [], measurementDates: [] };
const checks = [];

const check = (name, ok, detail = null) => {
  const passed = Boolean(ok);
  checks.push({ name, ok: passed, detail });
  expect(passed, `${name}${detail === null ? "" : `: ${detail}`}`).to.equal(true);
  return passed;
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const polishWordsIn = (text) => {
  const found = [];
  for (const word of POLISH_INTERFACE_WORDS) {
    const pattern = new RegExp(`(^|[^\\p{L}])${escapeRegExp(word)}([^\\p{L}]|$)`, "iu");
    if (pattern.test(String(text))) {
      found.push(word);
    }
  }
  return found;
};

const poll = (read, done, label, timeoutMs) => {
  let started = null;
  const attempt = () => cy.document().then((doc) => {
    if (started === null) {
      started = Date.now();
    }
    const value = read(doc);
    if (done(value)) {
      return { ok: true, value };
    }
    if (Date.now() - started > timeoutMs) {
      return { ok: false, value };
    }
    return cy.wait(250).then(attempt);
  });
  return attempt();
};

const sessionRows = (doc) => [...doc.querySelectorAll("table.session-table tbody tr")].map((row) => ({
  project: row.children[0]?.textContent?.trim() ?? null,
  title: row.children[1]?.textContent?.trim() ?? null,
}));

const activityState = (doc) => {
  const activity = doc.querySelector('[aria-label="Session activity"]');
  if (!activity) {
    return null;
  }
  const measured = activity.innerText.match(/(\d+)\s+requests?\s+measured/);
  const rows = [...activity.querySelectorAll("table.measurements tbody tr")];
  return {
    title: activity.querySelector(".session-title")?.textContent?.trim() ?? null,
    meta: activity.querySelectorAll("p")[1]?.textContent?.trim() ?? "",
    requests: measured ? Number(measured[1]) : null,
    rows: rows.length,
    provenance: rows.map((row) => row.lastElementChild?.textContent?.trim() ?? ""),
    text: activity.innerText,
  };
};

const settled = (state) => state !== null && (state.rows > 0 || (/No measurement is available|requests measured/.test(state.text) && !/Loading measurements/.test(state.text)));

const chromeSnapshot = (doc) => {
  const parts = [];
  const push = (value) => {
    if (value) {
      parts.push(String(value));
    }
  };
  const header = doc.querySelector("header");
  if (header) {
    push(header.innerText);
  }
  const view = doc.querySelector('[aria-label="View"]');
  if (view) {
    push(view.innerText);
  }
  for (const heading of doc.querySelectorAll("th")) {
    push(heading.textContent);
  }
  for (const button of doc.querySelectorAll("button")) {
    push(button.textContent);
  }
  const activity = doc.querySelector('[aria-label="Session activity"]');
  if (activity) {
    push(activity.querySelector("h2")?.textContent);
    const summary = [...activity.querySelectorAll("p")].find((node) => /requests? measured|No measurement is available|Loading measurements/.test(node.textContent || ""));
    push(summary?.textContent);
  }
  const progress = doc.querySelector('[aria-label="Factory progress"]');
  if (progress) {
    for (const node of progress.querySelectorAll("h2, p")) {
      push(node.textContent);
    }
  }
  return {
    text: parts.join("\n"),
    sessionDates: [...doc.querySelectorAll("table.session-table tbody tr")].map((row) => row.children[4]?.textContent?.trim() ?? ""),
    measurementDates: [...doc.querySelectorAll("table.measurements tbody tr")].map((row) => row.children[1]?.textContent?.trim() ?? ""),
  };
};

const scanInterface = () => cy.document().then((doc) => {
  const snapshot = chromeSnapshot(doc);
  audit.text.push(snapshot.text);
  audit.sessionDates.push(...snapshot.sessionDates);
  audit.measurementDates.push(...snapshot.measurementDates);
});

const radioSelected = (label) => cy.get('[aria-label="Session tool"] [role="radio"]').then(($radios) => {
  const radio = [...$radios].find((node) => new RegExp(label, "i").test(node.textContent || ""));
  check(`${label} is selected`, radio ? radio.getAttribute("aria-checked") === "true" : false);
});

const waitForRows = (label, timeoutMs) => poll((doc) => {
  const rows = sessionRows(doc);
  if (rows.length > 0) {
    return rows;
  }
  const note = doc.querySelector(".session-list > p.muted");
  return note && !/Loading sessions/.test(note.textContent || "") ? rows : null;
}, (value) => value !== null, label, timeoutMs);

const clickText = (text) => cy.contains("button, [role=radio]", new RegExp(text, "i")).click();

const waitForEnabledAttach = () => poll(
  (doc) => [...doc.querySelectorAll("table.session-table tbody tr button")].some((button) => !button.disabled),
  (value) => value,
  "an enabled Attach button",
  30000,
);

const clickAttach = (index) => cy.document().then((doc) => {
  const row = doc.querySelectorAll("table.session-table tbody tr")[index];
  const button = row ? row.querySelector("button") : null;
  if (!button || button.disabled) {
    return false;
  }
  button.click();
  return true;
});

const attachMeasuredSession = (rows, attempts) => {
  const limit = Math.min(MAX_ATTACH_ROWS, rows.length);
  const attempt = (index) => {
    if (index >= limit) {
      return cy.wrap({ attached: null, attempts });
    }
    const previousMeta = { value: null };
    return cy.document().then((doc) => {
      previousMeta.value = activityState(doc)?.meta ?? null;
    }).then(() => waitForEnabledAttach()).then((enabled) => {
      if (!enabled.ok) {
        attempts.push({ row: index, error: "the Attach button was not clickable" });
        return attempt(index + 1);
      }
      return clickAttach(index);
    }).then((clicked) => {
      if (clicked === false) {
        attempts.push({ row: index, error: "the Attach button was not clickable" });
        return attempt(index + 1);
      }
      return poll(
        (doc) => activityState(doc),
        (state) => settled(state) && state.meta !== previousMeta.value,
        `measurements of row ${index}`,
        60000,
      ).then((result) => {
        const state = result.ok ? result.value : null;
        if (state === null) {
          attempts.push({ row: index, title: rows[index]?.title ?? null, error: "the measurements did not settle" });
          return attempt(index + 1);
        }
        attempts.push({ row: index, title: rows[index]?.title ?? null, requests: state.requests ?? null, rows: state.rows ?? null });
        if (state.rows > 0 && state.requests > 0) {
          return { attached: { index, state }, attempts };
        }
        return attempt(index + 1);
      });
    });
  };
  return attempt(0);
};

const terminalOf = (doc) => {
  const region = doc.querySelector('[aria-label="Factory progress"]');
  if (!region) {
    return null;
  }
  const match = region.innerText.match(/Run\s+(\S+)\s+·\s+([a-z_]+)/);
  if (!match) {
    return null;
  }
  return TERMINAL_STATUSES.includes(match[2]) ? { runId: match[1], status: match[2], text: region.innerText } : null;
};

const sessionIdOf = (meta) => String(meta ?? "").split("·").map((part) => part.trim())[1] ?? null;

describe("Sessions view", () => {
  it("shows the sessions, the measurements and the diagnostic run", () => {
    cy.visit("/viewer/?mode=sessions");
    cy.document().then((doc) => {
      audit.lang = doc.documentElement.lang;
    });
    cy.get('[aria-label="Session tool"]', { timeout: 20000 }).should("exist");

    cy.get('[aria-label="Session tool"] [role="radio"]').then(($radios) => {
      const labels = [...$radios].map((node) => node.textContent.trim());
      check(
        "the tool switch lists OpenCode and Codex",
        labels.length === 2 && labels.some((label) => /OpenCode/i.test(label)) && labels.some((label) => /Codex/i.test(label)),
        JSON.stringify(labels),
      );
    });

    clickText("OpenCode");
    radioSelected("OpenCode");

    let rows = [];
    waitForRows("OpenCode session rows", 120000).then((result) => {
      rows = result.value ?? [];
      check("the session list shows at least one row", rows.length > 0, `${rows.length} row(s)`);
      return cy.screenshot("01-sessions-opencode").then(() => scanInterface());
    });

    let attached = null;
    const attempts = [];
    cy.then(() => attachMeasuredSession(rows, attempts)).then((result) => {
      attached = result.attached;
      check("a session within the first five rows reports measurements", attached !== null, JSON.stringify(attempts));
      const state = attached.state;
      check("the attached session shows at least one measurement row", state.rows > 0, `${state.rows} row(s)`);
      check("the measurement rows carry the measured provenance", state.provenance.some((value) => value === "measured"), JSON.stringify(state.provenance.slice(0, 5)));
      return cy.screenshot("02-session-measured").then(() => scanInterface());
    });

    cy.contains("button", /Run diagnosis/i).click();
    cy.get('[aria-label="Factory progress"]', { timeout: 60000 }).should("exist");
    cy.then(() => check("the Factory progress region is shown", true));
    cy.screenshot("03-factory-progress");
    cy.then(() => scanInterface());

    let terminal = null;
    poll((doc) => terminalOf(doc), (value) => value !== null, "a terminal run status", 90000).then((result) => {
      terminal = result.ok ? result.value : null;
      check(
        "the diagnostic run reaches a terminal status",
        terminal !== null && TERMINAL_STATUSES.includes(terminal.status),
        terminal ? terminal.status : "the run stayed non-terminal",
      );
      return cy.screenshot("04-factory-done");
    });

    clickText("Codex");
    radioSelected("Codex");

    let codexRows = [];
    waitForRows("Codex session rows", 120000).then((result) => {
      codexRows = result.value ?? [];
      check("the Codex rows are listed", true, `${codexRows.length} row(s)`);
      return cy.screenshot("05-codex-rows").then(() => scanInterface());
    });

    cy.then(() => {
      const sessionId = sessionIdOf(attached.state.meta);
      const state = attached.state;
      check("the document language is English", audit.lang === "en", JSON.stringify(audit.lang));
      const polishWords = [...new Set(audit.text.flatMap((text) => polishWordsIn(text)))];
      check("the interface chrome contains no Polish interface words", polishWords.length === 0, JSON.stringify(polishWords));
      const dates = [...new Set([...audit.sessionDates, ...audit.measurementDates].map((value) => String(value).trim()).filter((value) => value && POLISH_DATE.test(value)))];
      check("the rendered dates use an English format", dates.length === 0, JSON.stringify(dates.slice(0, 5)));
      const meta = {
        title: "Sessions view browser E2E",
        ok: checks.every((entry) => entry.ok),
        passed: checks.filter((entry) => entry.ok).length,
        failed: checks.filter((entry) => !entry.ok).length,
        session: { sessionId, title: state.title, requests: state.requests, measurementRows: state.rows },
        runId: terminal?.runId ?? null,
        runStatus: terminal?.status ?? null,
        assertions: checks,
        shots: ["01-sessions-opencode.png", "02-session-measured.png", "03-factory-progress.png", "04-factory-done.png", "05-codex-rows.png"],
        interface: { lang: audit.lang, scans: audit.text.length, polishWords, dates },
      };
      return cy.writeFile("e2e/out/meta.json", meta);
    });
  });
});
