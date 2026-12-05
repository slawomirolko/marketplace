import { Markdown } from "../src/markdown.tsx";
import { render, screen } from "./test-utils/index.ts";

describe("Markdown", () => {
  test("renders headings, bullet lists and the inline forms a model writes", () => {
    render(<Markdown text={"## Findings\n\n- **Bold** and `code`\n- plain with *italic*\n\nA sentence with ~~strike~~."} />);

    expect(screen.getByRole("heading", { level: 4 })).toHaveTextContent("Findings");
    expect(screen.getByRole("list").querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByText("Bold").tagName).toBe("STRONG");
    expect(screen.getByText("code").tagName).toBe("CODE");
    expect(screen.getByText("italic").tagName).toBe("EM");
    expect(screen.getByText("strike").tagName).toBe("DEL");
  });

  test("keeps a single line break inside a paragraph, so a list of lines does not run together", () => {
    render(<Markdown text={"first line\nsecond line"} />);

    const paragraph = screen.getByText(/first line/);
    expect(paragraph.querySelector("br")).not.toBeNull();
    expect(paragraph.textContent).toBe("first linesecond line");
  });

  test("renders a fenced block as code and never parses the text inside it", () => {
    render(<Markdown text={"```json\n{\"a\": 1, \"b\": \"**not bold**\"}\n```"} />);

    const code = screen.getByText(/\"a\": 1/);
    expect(code.tagName).toBe("CODE");
    expect(code.textContent).toContain("**not bold**");
    expect(code.querySelector("strong")).toBeNull();
  });

  test("renders nested and numbered lists", () => {
    const { container } = render(<Markdown text={"1. first\n2. second\n   - child\n   - other"} />);

    const outer = container.querySelector("ol");
    expect(outer?.children).toHaveLength(2);
    const inner = outer?.querySelector("ul");
    expect(inner?.querySelectorAll("li")).toHaveLength(2);
  });

  test("renders a table with a header row and body rows", () => {
    render(<Markdown text={"| rule | node |\n| --- | --- |\n| gate | `stack` |"} />);

    expect(screen.getByRole("columnheader", { name: "rule" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "stack" }).tagName).toBe("TD");
  });

  test("shows raw HTML as text and refuses a non-http link", () => {
    const { container } = render(<Markdown text={"<img src=x onerror=alert(1)> [bad](javascript:alert(1))"} />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  test("does not italicize underscores inside an identifier", () => {
    const { container } = render(<Markdown text={"snake_case_name stays plain"} />);

    expect(container.querySelector("em")).toBeNull();
    expect(screen.getByText("snake_case_name stays plain")).toBeInTheDocument();
  });
});
