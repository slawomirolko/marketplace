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

describe("Workflows (config) view — OpenCode tab", () => {
  it("opens the OpenCode tab from Optimize for OpenCode, without a model run", () => {
    cy.viewport(1200, 800);
    cy.visit("/viewer/?mode=workflows");
    cy.get("html").should("have.attr", "lang", "en");
    cy.get('[data-testid="optimize-opencode"]', { timeout: 20000 }).should("be.visible");
    cy.get('[data-testid="optimize-opencode"]').click();
    cy.get('[data-testid="details-tab-opencode"]').should("have.attr", "aria-selected", "true");
    cy.contains("h2", /OpenCode prefix/, { timeout: 20000 }).should("be.visible");
    cy.get('[data-testid="optimize-project"]').should("be.visible");
    cy.get('[class*="optimize-total"]', { timeout: 20000 }).should("be.visible").and("contain", "tokens").and("contain", "estimated");
    cy.get('aside [role="alert"]').should("not.exist");
    cy.get("aside").should(($aside) => {
      expect($aside.text()).not.to.match(/\b400\b/);
    });
    cy.get(".optimize-blocks tbody tr").should("have.length.greaterThan", 0);
    cy.get(".optimize-blocks tbody tr").should(($rows) => {
      const files = [...$rows].map((row) => row.querySelectorAll("td code")[1]?.textContent ?? "");
      expect(files.some((file) => /\.md\b/.test(file)), files.join(", ")).to.equal(true);
    });
    cy.contains(".optimize-actions button", "Run optimization").should("be.visible");
    cy.document().then((doc) => {
      const polishWords = polishWordsIn(doc.body?.innerText ?? "");
      expect(polishWords, JSON.stringify(polishWords)).to.deep.equal([]);
    });
    cy.screenshot("opencode-tab");
  });
});
