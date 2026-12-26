// Shows GitHub-Flavored Markdown from an assistant. The text becomes plain nodes built with createElement,
// never HTML, so markup and scripts in a reply stay visible text. Unfinished Markdown shows as far as it goes.
const maxNesting = 12, maxOpen = 30;

const el = (tag, children = [], props = {}) => ({ tag, props, children });
const space = char => /\s/.test(char);
const punctuation = char => /[\p{P}\p{S}]/u.test(char);
const unescape = text => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

// Only web, mail and same-site addresses. Browsers drop control characters and read \ as /, so both are refused.
function safeLink(value) {
  if (/[\u0000-\u0020\u007f\\]/.test(value)) return;
  return /^(?:https?:\/\/[^/]|mailto:.|\/(?!\/))/i.test(value) ? value : undefined;
}
const link = (href, children) => el("a", children, { href, ...(/^http/i.test(href) && { target: "_blank", rel: "noopener noreferrer" }) });

// Punctuation after an address belongs to the sentence, except a bracket that the address opened.
function trimAddress(text) {
  let end = text.length, extra = text.split(")").length - text.split("(").length;
  for (; end; end--) {
    const char = text[end - 1];
    if (char === ")" ? extra-- <= 0 : !"?!.,:;*_~'".includes(char)) break;
  }
  return text.slice(0, end);
}

// Pairs *, _ and ~~ marks. A mark without a partner stays text.
const settled = items => items.map(item => item.mark ? item.mark.repeat(item.count) : item);
function emphasis(items) {
  const out = [], open = [];
  for (const item of items) {
    if (!item.mark) {
      out.push(item);
      continue;
    }
    const { mark, opens, closes } = item;
    let { count } = item;
    while (closes && count) {
      const at = open.findLastIndex(row => row.mark === mark);
      if (at < 0) break;
      const start = open[at], used = Math.min(start.count, count, 2);
      open.length = at + 1;
      out.push(el(mark === "~" ? "del" : used === 2 ? "strong" : "em", settled(out.splice(start.index + 1))));
      start.count -= used;
      count -= used;
      if (start.count) continue;
      out.splice(start.index, 1);
      open.pop();
    }
    if (!count) continue;
    const rest = { mark, count, index: out.length };
    out.push(rest);
    if (opens && open.push(rest) > maxOpen) open.shift();
  }
  return settled(out);
}

const tokens = /\\([!-/:-@[-`{-~\n])|(`+)|(\*+|_+|~+)|(!?\[)|(\])|<((?:https?:\/\/|mailto:)[^\s<>]+)>|(https?:\/\/[^\s<>[\]`|"]+)|\n/gi;
const destination = /\(\s*(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\([^\s()]*\))*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/y;

function inline(text) {
  const out = [], scan = new RegExp(tokens), unclosed = new Set();
  let brackets = [], last = 0;
  for (let match; (match = scan.exec(text)); last = scan.lastIndex) {
    const [, escaped, ticks, run, opening, closing, angle, bare] = match;
    if (match.index > last) out.push(text.slice(last, match.index));
    if (escaped && escaped !== "\n") out.push(escaped);
    else if (ticks) {
      const from = scan.lastIndex, next = /`+/g;
      let end;
      next.lastIndex = from;
      if (!unclosed.has(ticks.length)) do end = next.exec(text); while (end && end[0].length !== ticks.length);
      if (end) {
        const code = text.slice(from, end.index).replaceAll("\n", " ");
        out.push(el("code", [/^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code]));
        scan.lastIndex = next.lastIndex;
      } else {
        unclosed.add(ticks.length);
        out.push(ticks);
      }
    } else if (run) {
      const before = text[match.index - 1] ?? " ", after = text[scan.lastIndex] ?? " ", mark = run[0];
      const left = !space(after) && (!punctuation(after) || space(before) || punctuation(before));
      const right = !space(before) && (!punctuation(before) || space(after) || punctuation(after));
      const inWord = mark === "_" && left && right;
      out.push((mark === "~" ? run.length !== 2 : run.length > 3) ? run : { mark, count: run.length,
        opens: left && (!inWord || punctuation(before)), closes: right && (!inWord || punctuation(after)) });
    } else if (opening) {
      brackets.push(out.length);
      out.push(opening);
    } else if (closing) {
      const from = brackets.pop();
      destination.lastIndex = scan.lastIndex;
      const target = from === undefined ? null : destination.exec(text);
      if (!target) out.push("]");
      else {
        scan.lastIndex = destination.lastIndex;
        // Images load from other sites, so they show as links. A refused address leaves its label.
        const href = safeLink(unescape(target[1] ?? target[2]));
        const label = out.splice(from).slice(1).flatMap(item => item.tag === "a" ? item.children : [item]);
        if (href) {
          out.push(link(href, label.length ? emphasis(label) : [href]));
          brackets = [];
        } else for (const item of label) out.push(item);
      }
    } else if (angle || bare) {
      const address = angle ?? trimAddress(bare);
      if (bare) scan.lastIndex = match.index + address.length;
      out.push(safeLink(address) ? link(address, [address]) : address);
    } else out.push(el("br"));
  }
  if (last < text.length) out.push(text.slice(last));
  return emphasis(out);
}

const fence = /^\s*(`{3,}|~{3,})[^`]*$/;
const heading = /^\s*(#{1,6})(?:\s+(.*))?$/;
const quote = /^\s*>\s?/;
const bullet = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const isRule = line => /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.replace(/\s/g, ""));
const columns = line => /^[ \t]*/.exec(line)[0].replaceAll("\t", "    ").length;
const outdent = (line, count) => " ".repeat(Math.max(0, columns(line) - count)) + line.trimStart();

function cells(line) {
  const text = line.trim(), row = [""];
  for (const part of text.match(/\\\||[^|\\]+|\\|\|/g) ?? []) {
    if (part === "|") row.push("");
    else row[row.length - 1] += part === "\\|" ? "|" : part;
  }
  if (row.length > 1 && !row[0].trim()) row.shift();
  if (row.length > 1 && !row.at(-1).trim()) row.pop();
  return row.map(cell => cell.trim());
}
// The column marks below a table heading. The last line of a reply may still be arriving.
function tableAt(lines, index) {
  const line = lines[index + 1];
  if (!line?.includes("-") || !line.includes("|") || !lines[index].includes("|")) return;
  const marks = cells(line), width = cells(lines[index]).length;
  if (!marks.every(mark => /^:?-+:?$/.test(mark))) return;
  return marks.length === width || index + 2 === lines.length && marks.length < width ? marks : undefined;
}

// Whether a line ends the paragraph above it.
function startsBlock(lines, index) {
  const line = lines[index], item = bullet.exec(line);
  return fence.test(line) || heading.test(line) || quote.test(line) || isRule(line) ||
    !!item?.[3] && (!/\d/.test(item[2]) || parseInt(item[2]) === 1) || !!tableAt(lines, index);
}

function table(lines, index, marks) {
  const head = cells(lines[index]);
  const align = head.map((_, column) => {
    const mark = marks[column] ?? "";
    return mark.endsWith(":") ? mark.startsWith(":") ? "center" : "right" : "";
  });
  const row = (tag, values) => el("tr", head.map((_, column) =>
    el(tag, inline(values[column] ?? ""), align[column] ? { className: align[column] } : {})));
  const rows = [];
  for (index += 2; lines[index]?.includes("|"); index++) rows.push(row("td", cells(lines[index])));
  const parts = [el("thead", [row("th", head)]), ...(rows.length ? [el("tbody", rows)] : [])];
  return [el("div", [el("table", parts)], { className: "scroll", tabIndex: 0 }), index];
}

function list(lines, index, depth) {
  const first = bullet.exec(lines[index]), base = columns(first[1]), ordered = /\d/.test(first[2]), items = [];
  for (let found; (found = bullet.exec(lines[index] ?? "")) && /\d/.test(found[2]) === ordered && !isRule(lines[index]);) {
    const task = /^\[([ x])\]\s+/i.exec(found[3] ?? ""), inner = columns(found[1]) + found[2].length + 1;
    const body = [(found[3] ?? "").slice(task?.[0].length ?? 0)];
    for (index++; index < lines.length; index++) {
      const line = lines[index];
      if (!line.trim()) body.push("");
      else if (columns(line) >= base + 2) body.push(outdent(line, inner));
      else if (!body.at(-1) || bullet.test(line) || startsBlock(lines, index)) break;
      else body.push(line);
    }
    const parts = blocks(body, depth + 1), single = parts.filter(part => part.tag === "p").length === 1;
    const children = single ? parts.flatMap(part => part.tag === "p" ? part.children : [part]) : parts;
    items.push(task ? el("li", [el("input", [], { type: "checkbox", disabled: true, checked: task[1] !== " " }), " ", ...children],
      { className: "task" }) : el("li", children));
  }
  return [ordered ? el("ol", items, { start: parseInt(first[2]) }) : el("ul", items), index];
}

function blocks(lines, depth = 0) {
  const out = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index], code = fence.exec(line), title = heading.exec(line);
    const marks = tableAt(lines, index), nested = depth < maxNesting;
    let block;
    if (!line.trim()) index++;
    else if (code) {
      const body = [], indent = columns(line);
      const ends = text => text.startsWith(code[1]) && !text.replaceAll(code[1][0], "");
      for (index++; index < lines.length && !ends(lines[index].trim()); index++) {
        body.push(indent ? outdent(lines[index], indent) : lines[index]);
      }
      index++;
      out.push(el("pre", [el("code", [body.join("\n")])], { tabIndex: 0 }));
    } else if (title) {
      // The page itself owns the first two heading levels.
      out.push(el("h" + Math.min(6, title[1].length + 2), inline((title[2] ?? "").trim().replace(/(?:^|\s)#+$/, ""))));
      index++;
    } else if (isRule(line)) {
      out.push(el("hr"));
      index++;
    } else if (nested && quote.test(line)) {
      const body = [];
      for (; index < lines.length && (quote.test(lines[index]) ||
        body.at(-1)?.trim() && lines[index].trim() && !startsBlock(lines, index)); index++) body.push(lines[index].replace(quote, ""));
      out.push(el("blockquote", blocks(body, depth + 1)));
    } else if (nested && bullet.test(line)) {
      [block, index] = list(lines, index, depth);
      out.push(block);
    } else if (marks) {
      [block, index] = table(lines, index, marks);
      out.push(block);
    } else {
      const body = [line.trim()];
      let tag = "p";
      for (index++; index < lines.length && lines[index].trim(); index++) {
        const under = /^\s*(?:(=)=+|--+)\s*$/.exec(lines[index]);
        if (under) {
          tag = under[1] ? "h3" : "h4";
          index++;
          break;
        }
        if (startsBlock(lines, index)) break;
        body.push(lines[index].trim());
      }
      out.push(el(tag, inline(body.join("\n"))));
    }
  }
  return out;
}

function build({ tag, props, children }) {
  const item = Object.assign(document.createElement(tag), props);
  for (const child of children) item.append(typeof child === "string" ? child : build(child));
  return item;
}

/** One element with the formatted text. Style it with .blasto-md. */
export function markdown(text) {
  return build(el("div", blocks(String(text ?? "").split(/\r\n?|\n/)), { className: "blasto-md" }));
}
