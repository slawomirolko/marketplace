#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const MAX_HTML_BYTES = 900 * 1024;
const MAX_MERMAID_CHARS = 50000;
const MAX_MERMAID_EDGES = 500;

const KNOWN_DIAGRAM_TYPES = new Set([
  "flowchart",
  "graph",
  "sequenceDiagram",
  "stateDiagram",
  "stateDiagram-v2",
  "classDiagram",
  "classDiagram-v2",
  "erDiagram",
  "gantt",
  "journey",
  "timeline",
  "mindmap",
  "quadrantChart",
  "pie",
  "architecture-beta",
  "C4Context",
  "C4Container",
  "C4Component",
  "C4Dynamic",
  "C4Deployment",
  "block-beta",
  "block",
  "sankey-beta",
  "sankey",
  "gitGraph",
  "requirementDiagram",
  "xychart-beta",
  "xychart",
  "packet-beta",
  "packet",
  "kanban",
  "radar-beta",
  "treemap-beta",
  "venn-beta",
  "zenuml",
]);

const usage = () => {
  console.log([
    "Usage: node validate-diagrams.mjs [--mmdc] [--require-mmdc] <file.html|file.md|file.mmd>...",
    "",
    "Validates self-contained HTML diagram files and Mermaid diagram blocks offline.",
    "  --mmdc          also render Mermaid blocks with mmdc when it is available",
    "  --require-mmdc  fail when mmdc is required but not available",
    "",
    "Renderer: MMDC_PATH override, planGraphsMermaidRenderer from project config, or mmdc on PATH.",
  ].join("\n"));
};

const parseArgs = (argv) => {
  const options = { mmdc: false, requireMmdc: false, files: [], help: false };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--mmdc") options.mmdc = true;
    else if (arg === "--require-mmdc") { options.mmdc = true; options.requireMmdc = true; }
    else if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
    else options.files.push(arg);
  }
  return options;
};

const countMatches = (text, pattern) => (text.match(pattern) ?? []).length;

const validateHtml = (filePath, text) => {
  const errors = [];
  const warnings = [];
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_HTML_BYTES) {
    errors.push(`HTML file is ${bytes} bytes, above the 900 KB limit`);
  }
  if (!/^\s*<!doctype html>/i.test(text)) {
    errors.push("missing <!doctype html> at the start");
  }
  if (!/<html\b[^>]*\blang\s*=\s*["'][^"']+["']/i.test(text)) {
    errors.push('<html> must declare a non-empty lang attribute');
  }
  if (!/<meta\b[^>]*charset\s*=\s*["']?utf-8/i.test(text)) {
    errors.push('missing <meta charset="utf-8">');
  }
  if (!/<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(text)) {
    errors.push('missing viewport meta tag');
  }
  if (!/<title\b[^>]*>\s*[^<\s][\s\S]*?<\/title>/i.test(text)) {
    errors.push("missing non-empty <title>");
  }

  const styleOpen = countMatches(text, /<style\b/gi);
  const styleClose = countMatches(text, /<\/style>/gi);
  const scriptOpen = countMatches(text, /<script\b/gi);
  const scriptClose = countMatches(text, /<\/script>/gi);
  if (styleOpen === 0) errors.push("missing inline <style> block");
  if (styleOpen !== styleClose) errors.push(`unbalanced <style> tags (${styleOpen} open, ${styleClose} close)`);
  if (scriptOpen === 0) errors.push("missing inline <script> block");
  if (scriptOpen !== scriptClose) errors.push(`unbalanced <script> tags (${scriptOpen} open, ${scriptClose} close)`);

  for (const tag of ["html", "body", "svg"]) {
    const open = countMatches(text, new RegExp(`<${tag}\\b`, "gi"));
    const close = countMatches(text, new RegExp(`</${tag}>`, "gi"));
    if (open !== close) errors.push(`unbalanced <${tag}> tags (${open} open, ${close} close)`);
  }

  if (!/@media\s+print/i.test(text)) {
    errors.push("missing @media print CSS for PDF/print output");
  }

  const externalPatterns = [
    [/\b(?:src|href)\s*=\s*["']\s*(?:https?:)?\/\//i, "external src/href reference"],
    [/@import\s+(?:url\(\s*)?["']?\s*(?:https?:)?\/\//i, "external CSS @import"],
    [/url\(\s*["']?\s*(?:https?:)?\/\//i, "external CSS url()"],
  ];
  for (const [pattern, label] of externalPatterns) {
    if (pattern.test(text)) errors.push(`external resource found: ${label}`);
  }
  if (/\son[a-z]+\s*=\s*["'][^"']*["']/i.test(text)) {
    errors.push("inline event-handler attribute found; attach listeners in the inline script");
  }
  if (/\beval\s*\(|new\s+Function\s*\(/.test(text)) {
    errors.push("dynamic code execution (eval/new Function) found");
  }
  if (/javascript:/i.test(text)) {
    errors.push("javascript: URL found");
  }

  const svgBlocks = [...text.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)].map((match) => match[0]);
  if (svgBlocks.length === 0) {
    errors.push("no inline <svg> diagram found");
  }
  svgBlocks.forEach((block, index) => {
    const label = `svg #${index + 1}`;
    const opening = block.slice(0, block.indexOf(">") + 1);
    const hasRoleImg = /\brole\s*=\s*["']img["']/i.test(opening);
    const hasLabel = /\baria-(?:label|labelledby)\s*=\s*["'][^"']+["']/i.test(opening);
    if (!hasRoleImg && !hasLabel) {
      errors.push(`${label}: missing role="img" or accessible name`);
    }
    if (!/<title\b[^>]*>\s*[^<\s][\s\S]*?<\/title>/i.test(block)) {
      errors.push(`${label}: missing non-empty <title>`);
    }
    if (!/<desc\b[^>]*>\s*[^<\s][\s\S]*?<\/desc>/i.test(block)) {
      errors.push(`${label}: missing non-empty <desc> text alternative`);
    }
    const labelledBy = /\baria-labelledby\s*=\s*["']([^"']+)["']/i.exec(opening);
    if (labelledBy) {
      for (const id of labelledBy[1].split(/\s+/).filter(Boolean)) {
        if (!new RegExp(`\\bid\\s*=\\s*["']${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`).test(text)) {
          errors.push(`${label}: aria-labelledby references missing id "${id}"`);
        }
      }
    }
    const describedBy = /\baria-describedby\s*=\s*["']([^"']+)["']/i.exec(opening);
    if (describedBy) {
      for (const id of describedBy[1].split(/\s+/).filter(Boolean)) {
        if (!new RegExp(`\\bid\\s*=\\s*["']${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`).test(text)) {
          errors.push(`${label}: aria-describedby references missing id "${id}"`);
        }
      }
    }
    if (!/\bviewBox\s*=\s*["']/i.test(opening)) {
      warnings.push(`${label}: missing viewBox; responsive scaling may suffer`);
    }
  });

  if (svgBlocks.length > 0 && !/legend/i.test(text) && /type-(?:client|service|data|edge|decision|warn)/i.test(text)) {
    warnings.push("diagram types detected but no visible legend text found");
  }
  if (svgBlocks.length > 7) {
    warnings.push(`HTML has ${svgBlocks.length} SVG views; consider splitting above 7 views`);
  }

  return { errors, warnings };
};

const validateMermaidBlock = (source, label) => {
  const errors = [];
  const warnings = [];
  const text = source.replace(/\r\n/g, "\n");
  const trimmed = text.trim();
  if (!trimmed) {
    return { errors: [`${label}: empty Mermaid block`], warnings };
  }
  if (text.length > MAX_MERMAID_CHARS) {
    errors.push(`${label}: Mermaid block exceeds ${MAX_MERMAID_CHARS} characters (GitHub render limit)`);
  } else if (text.length > 10000) {
    warnings.push(`${label}: Mermaid block is ${text.length} characters; consider splitting`);
  }

  const lines = text.split("\n");
  let index = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) index = end + 1;
  }
  while (index < lines.length) {
    const line = lines[index].trim();
    if (!line || line.startsWith("%%")) { index += 1; continue; }
    break;
  }
  const header = lines[index]?.trim() ?? "";
  const keywordMatch = /^([A-Za-z][A-Za-z0-9-]*)/.exec(header);
  if (!keywordMatch) {
    errors.push(`${label}: missing diagram type header`);
    return { errors, warnings };
  }
  const keyword = keywordMatch[1];
  if (!KNOWN_DIAGRAM_TYPES.has(keyword)) {
    errors.push(`${label}: unknown Mermaid diagram type "${keyword}"`);
  }

  const accTitle = /^\s*accTitle\s*:\s*(\S.*)$/m.exec(text);
  if (!accTitle) errors.push(`${label}: missing accTitle accessibility line`);
  if (!/^\s*accDescr\s*(?::\s*\S|\{\s*\S)/m.test(text)) {
    errors.push(`${label}: missing accDescr accessibility line`);
  }
  if (/<\s*script/i.test(text)) errors.push(`${label}: <script> is forbidden in Mermaid`);
  if (/javascript:/i.test(text)) errors.push(`${label}: javascript: URL is forbidden in Mermaid`);
  if (/^\s*click\s+/m.test(text)) errors.push(`${label}: click directives are forbidden in Mermaid`);

  const isFlowchart = keyword === "flowchart" || keyword === "graph";
  if (isFlowchart) {
    const subgraphs = lines.filter((line) => /^\s*subgraph\b/.test(line)).length;
    const ends = lines.filter((line) => /^\s*end\s*$/.test(line)).length;
    if (subgraphs !== ends) {
      errors.push(`${label}: unbalanced subgraph/end (${subgraphs} subgraph, ${ends} end)`);
    }
    const hasUnquotedParen = (line) => {
      for (const match of line.matchAll(/\[([^\]"]*)\]/g)) {
        const content = match[1].startsWith("(") && match[1].endsWith(")") ? match[1].slice(1, -1) : match[1];
        if (!content.trimStart().startsWith('"') && content.includes("(")) return true;
      }
      for (const match of line.matchAll(/\{([^}"]*)\}/g)) {
        if (!match[1].trimStart().startsWith('"') && match[1].includes("(")) return true;
      }
      return false;
    };
    const unquotedParen = lines.find((line) => hasUnquotedParen(line));
    if (unquotedParen) {
      errors.push(`${label}: unquoted node label with parentheses: ${unquotedParen.trim()}`);
    }
    const edges = countMatches(text, /(?:--+>|-\.->|==+>|--[xo]|-.->)/g);
    if (edges > MAX_MERMAID_EDGES) {
      errors.push(`${label}: about ${edges} edges exceeds the ${MAX_MERMAID_EDGES}-edge render limit`);
    } else if (edges > 200) {
      warnings.push(`${label}: about ${edges} edges; consider splitting the diagram`);
    }
  }

  if (keyword === "sequenceDiagram") {
    const openBlocks = lines.filter((line) => /^\s*(?:loop|alt|opt|par|critical|break|rect)\b/.test(line)).length;
    const ends = lines.filter((line) => /^\s*end\s*$/.test(line)).length;
    if (openBlocks !== ends) {
      errors.push(`${label}: unbalanced sequence block/end (${openBlocks} open, ${ends} end)`);
    }
  }

  if (isFlowchart) {
    const nodes = new Set([...text.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\s*(?:\[|\{|\(\(|\(\[|\{\{)/g)].map((match) => match[1]));
    if (nodes.size > 20) {
      warnings.push(`${label}: ${nodes.size} node shapes detected; split above 20 elements`);
    }
  }

  return { errors, warnings };
};

const validateMarkdown = (text) => {
  const errors = [];
  const warnings = [];
  const fenceLines = text.split(/\r?\n/).filter((line) => /^\s*```/.test(line));
  if (fenceLines.length % 2 !== 0) {
    errors.push("unbalanced triple-backtick code fences");
  }
  const blocks = [...text.matchAll(/```mermaid[^\n]*\n([\s\S]*?)```/g)];
  if (blocks.length === 0) {
    errors.push("no ```mermaid fenced block found");
  }
  blocks.forEach((match, index) => {
    const lineNumber = text.slice(0, match.index).split(/\r?\n/).length;
    const result = validateMermaidBlock(match[1], `mermaid block #${index + 1} (line ${lineNumber})`);
    errors.push(...result.errors);
    warnings.push(...result.warnings);
  });
  return { errors, warnings, blocks: blocks.map((match) => match[1]) };
};

const validateMmd = (text) => {
  const result = validateMermaidBlock(text, "mermaid block #1");
  return { errors: result.errors, warnings: result.warnings, blocks: [text] };
};

const findProjectRoot = (start) => {
  let dir = path.resolve(start);
  let agentRoot = null;
  while (true) {
    if (fs.existsSync(path.join(dir, ".git")) || fs.existsSync(path.join(dir, ".agents"))) return dir;
    if (!agentRoot && fs.existsSync(path.join(dir, "AGENTS.md"))) agentRoot = dir;
    const parent = path.dirname(dir);
    if (parent === dir) return agentRoot ?? path.resolve(start);
    dir = parent;
  }
};

const readConfiguredRenderer = (file) => {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, "utf8");
  const match = /^\s*planGraphsMermaidRenderer\s*:\s*(.+?)\s*$/m.exec(text);
  if (!match) return null;
  let value = match[1].trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  if (!value || ["none", "null", "~"].includes(value.toLowerCase())) return null;
  return value;
};

const resolveConfiguredRenderer = () => {
  const root = findProjectRoot(process.cwd());
  const sources = [
    path.join(root, ".agents", "skill-config.md"),
    path.join(root, ".agents", "skills", "olko-plan-graphs", "project.md"),
    path.join(root, "AGENTS.md"),
  ];
  for (const file of sources) {
    const value = readConfiguredRenderer(file);
    if (!value) continue;
    return path.isAbsolute(value) ? value : path.resolve(root, value);
  }
  return null;
};

const resolveMmdc = () => {
  const bin = process.env.MMDC_PATH?.trim() || resolveConfiguredRenderer() || "mmdc";
  const probe = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 15000 });
  if (probe.error || probe.status !== 0) return null;
  return bin;
};

const renderWithMmdc = (bin, blocks) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-graphs-"));
  const errors = [];
  try {
    blocks.forEach((block, index) => {
      const input = path.join(dir, `diagram-${index + 1}.mmd`);
      const output = path.join(dir, `diagram-${index + 1}.svg`);
      fs.writeFileSync(input, block, "utf8");
      const result = spawnSync(bin, ["-i", input, "-o", output, "-q"], { encoding: "utf8", timeout: 120000 });
      if (result.error || result.status !== 0) {
        const detail = (result.stderr || result.stdout || result.error?.message || "").trim().replace(/\s+/g, " ").slice(0, 300);
        errors.push(`mmdc render failed for block #${index + 1}: ${detail || `exit ${result.status}`}`);
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return errors;
};

const validateFile = (filePath, options) => {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return { errors: ["file does not exist or is not a regular file"], warnings: [], blocks: [] };
  }
  const extension = path.extname(filePath).toLowerCase();
  const text = fs.readFileSync(filePath, "utf8");
  let result;
  if (extension === ".html" || extension === ".htm") {
    result = validateHtml(filePath, text);
    result.blocks = [];
  } else if (extension === ".md" || extension === ".markdown") {
    result = validateMarkdown(text);
  } else if (extension === ".mmd" || extension === ".mermaid") {
    result = validateMmd(text);
  } else {
    result = { errors: [`unsupported file extension: ${extension || "(none)"}`], warnings: [], blocks: [] };
  }

  if (options.mmdc && result.blocks.length > 0 && result.errors.length === 0) {
    if (!options.mmdcBin) {
      result.warnings.push("mmdc unavailable; structural Mermaid validation only");
    } else {
      result.errors.push(...renderWithMmdc(options.mmdcBin, result.blocks));
    }
  }
  return result;
};

const main = () => {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    usage();
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    usage();
    return;
  }
  if (options.files.length === 0) {
    usage();
    process.exitCode = 2;
    return;
  }

  options.mmdcBin = options.mmdc ? resolveMmdc() : null;
  if (options.mmdc && !options.mmdcBin && options.requireMmdc) {
    console.error("FAIL mmdc is required but was not found (set MMDC_PATH, configure planGraphsMermaidRenderer, or install it on PATH)");
    process.exitCode = 1;
    return;
  }

  let valid = 0;
  let invalid = 0;
  for (const filePath of options.files) {
    const result = validateFile(filePath, options);
    if (result.errors.length === 0) {
      valid += 1;
      console.log(`PASS ${filePath}`);
    } else {
      invalid += 1;
      console.log(`FAIL ${filePath}`);
    }
    for (const error of result.errors) console.log(`  ERROR: ${error}`);
    for (const warning of result.warnings) console.log(`  WARN: ${warning}`);
  }
  console.log(`${valid} valid, ${invalid} invalid`);
  if (invalid > 0) process.exitCode = 1;
};

main();
