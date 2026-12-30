const POLISH_INTERFACE_WORDS = ["Podłącz", "Uruchom", "Pomiary", "Koszt", "Brak", "Czas"];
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

const PREFIX_STEPS = ["m1-scope", "m2-skills", "m3-mcp", "m4-memory", "m5-optimizer"];
const FEATURE_WORKFLOW = "olko-software-factory-feature";

const approvePrefixSteps = () => {
  cy.contains(".optimize-steps-head button", "Steps…").click();
  cy.get('[role="dialog"]', { timeout: 20000 }).should("be.visible");
  cy.get('[role="dialog"] .steps-table tbody tr', { timeout: 20000 }).should("have.length.greaterThan", 0);
  PREFIX_STEPS.forEach((step) => {
    cy.get(`[role="dialog"] input[aria-label="select ${step}"]`).then(($box) => {
      if (!$box.is(":disabled") && !$box.is(":checked")) {
        cy.wrap($box).check();
      }
    });
  });
  cy.get('[role="dialog"]').then(($dialog) => {
    if ($dialog.find(".steps-table input[type=checkbox]:checked").length > 0) {
      cy.wrap($dialog).contains("button", "Apply selected").click();
      PREFIX_STEPS.forEach((step) => {
        cy.get(`[role="dialog"] input[aria-label="select ${step}"]`).should("be.disabled");
      });
    }
  });
  cy.get('[role="dialog"] button.modal-close').click();
  cy.get('[role="dialog"]').should("not.exist");
};

const openOptimizer = (height, workflow) => {
  cy.viewport(1200, height);
  cy.visit("/viewer/?mode=workflows");
  cy.get("html").should("have.attr", "lang", "en");
  if (workflow) {
    cy.get('[data-testid="workflow-select"]', { timeout: 20000 }).select(workflow);
  }
  cy.get('[data-testid="optimize-opencode"]', { timeout: 20000 }).should("be.visible").click();
  cy.contains("h2", workflow ? new RegExp(`OpenCode prefix for ${escapeRegExp(workflow)}`) : /OpenCode prefix/, { timeout: 20000 }).should("be.visible");
  cy.get('[data-testid="optimize-project"]').should("be.visible");
};

const startAnalysis = () => {
  cy.contains(".analysis-actions button", "Start analysis").click();
  cy.get('[role="dialog"], .analysis .analysis-stage', { timeout: 30000 }).should("exist");
  cy.get("body").then(($body) => {
    const dialog = $body.find('[role="dialog"]');
    if (dialog.length > 0 && /Consent fingerprint/i.test(dialog.text())) {
      cy.wrap(dialog).contains("button", "Start analysis").click();
    }
  });
  cy.get(".analysis .analysis-stage", { timeout: 30000 }).should("exist");
  cy.get(".analysis .analysis-stage", { timeout: 180000 }).should("not.exist");
};

describe("Workflows (config) view — OpenCode tab", () => {
  it("opens the OpenCode tab from Optimize for OpenCode, without a model run", () => {
    openOptimizer(800);
    cy.get('[data-testid="details-tab-opencode"]').should("have.attr", "aria-selected", "true");
    cy.get('[class*="optimize-total"]', { timeout: 20000 }).should("be.visible").and("contain", "tokens").and("contain", "estimated");
    cy.get('aside [role="alert"]').should("not.exist");
    cy.get("aside .error").should("not.exist");
    cy.get(".optimize-blocks tbody tr").should("have.length.greaterThan", 0);
    cy.get(".optimize-blocks tbody tr").should(($rows) => {
      const files = [...$rows].map((row) => row.querySelectorAll("td code")[1]?.textContent ?? "");
      expect(
        files.some((file) => /\.md\b/.test(file)),
        files.join(", "),
      ).to.equal(true);
    });
    cy.contains(".optimize-actions button", "Run optimization").should("be.visible");
    cy.document().then((doc) => {
      const polishWords = polishWordsIn(doc.body?.innerText ?? "");
      expect(polishWords, JSON.stringify(polishWords)).to.deep.equal([]);
    });
    cy.screenshot("opencode-tab");
  });

  it("runs a real analysis and shows the measured deltas and verdicts", () => {
    openOptimizer(1000, FEATURE_WORKFLOW);
    cy.get(".optimize-total", { timeout: 20000 }).should("contain", "tokens");

    approvePrefixSteps();
    startAnalysis();

    cy.get(".analysis", { timeout: 30000 }).should(($el) => {
      const text = $el.text();
      expect(text).to.match(/Last analysis:.*completed/i);
      expect(text).to.match(/baseline\s+[\d,]+\s+tokens/i);
      expect(text).not.to.match(/Running\s+/i);
    });
    cy.get(".analysis-history li", { timeout: 60000 }).first().should("contain", "completed");
    cy.get(".optimize-steps .steps-summary", { timeout: 60000 }).should(($el) => {
      expect($el.text()).to.match(/5 steps · improved 5 · unchanged 0 · worse 0/);
    });
    cy.get(".optimize-steps-table tbody tr", { timeout: 60000 }).should(($rows) => {
      const rowsById = new Map([...$rows].map((row) => [row.querySelector("code")?.textContent?.trim() ?? "", [...row.querySelectorAll("td")].map((cell) => cell.textContent?.trim() ?? "")]));
      PREFIX_STEPS.forEach((step) => {
        const cells = rowsById.get(step);
        expect(cells, `the ${step} row is shown`).to.not.equal(undefined);
        expect(cells[2], `${step} carries a negative measured delta`).to.match(/^-[\d,]+ measured$/);
        expect(cells[3], `${step} carries a measured verdict`).to.equal("improved");
      });
    });
    cy.get(".optimize-steps").scrollIntoView();
    cy.wait(200);
    cy.screenshot("opencode-analysis-complete");
  });
});
