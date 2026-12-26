import assert from "node:assert/strict";
import test from "node:test";
import { markdown } from "../website/public/vibe/markdown.mjs";

// A page that only knows how to create elements. Text is escaped here to tell it apart from real markup.
const escape = text => text.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
class Element {
  constructor(tag) { this.tag = tag; this.children = []; }
  append(child) { this.children.push(child); }
  get html() {
    const { tag, children, ...props } = this;
    const attributes = Object.entries(props).map(([name, value]) => ` ${name}="${escape(String(value))}"`).join("");
    return `<${tag}${attributes}>` + children.map(child => typeof child === "string" ? escape(child) : child.html).join("") +
      (["br", "hr", "input"].includes(tag) ? "" : `</${tag}>`);
  }
  get text() { return this.children.map(child => typeof child === "string" ? child : child.text).join(""); }
  all(tag) { return this.children.flatMap(child => typeof child === "string" ? [] : [...child.tag === tag ? [child] : [], ...child.all(tag)]); }
}
globalThis.document = { createElement: tag => new Element(tag) };

const html = text => markdown(text).html.replace(/^<div className="blasto-md">([\s\S]*)<\/div>$/, "$1");
const shows = cases => { for (const [text, expected] of cases) assert.equal(html(text), expected, JSON.stringify(text)); };
const external = ' target="_blank" rel="noopener noreferrer"';

test("text styles", () => shows([
  ["Plain text", "<p>Plain text</p>"],
  ["**bold** and __bold__", "<p><strong>bold</strong> and <strong>bold</strong></p>"],
  ["*it* and _it_", "<p><em>it</em> and <em>it</em></p>"],
  ["***both***", "<p><em><strong>both</strong></em></p>"],
  ["**bold with *italic* inside**", "<p><strong>bold with <em>italic</em> inside</strong></p>"],
  ["~~old~~ new, ~5 minutes", "<p><del>old</del> new, ~5 minutes</p>"],
  ["Use `a * b * c` and ``a`b``", "<p>Use <code>a * b * c</code> and <code>a`b</code></p>"],
  // Names, sums and escaped marks are not styles.
  ["snake_case_name and __init__.py", "<p>snake_case_name and <strong>init</strong>.py</p>"],
  ["2 * 3 * 4", "<p>2 * 3 * 4</p>"],
  [String.raw`\*not italic\* and \# no title`, "<p>*not italic* and # no title</p>"],
  // A style inside an unfinished one still works.
  ["*a **b** c", "<p>*a <strong>b</strong> c</p>"],
  ["**a _b**", "<p><strong>a _b</strong></p>"],
  ["one\ntwo\n\nthree", "<p>one<br>two</p><p>three</p>"],
  ["one\r\ntwo\\\nthree", "<p>one<br>two<br>three</p>"],
]));

test("headings, rules and quotes", () => shows([
  // The page title and the dialog titles use h1 and h2.
  ["# One", "<h3>One</h3>"],
  ["## Two ##", "<h4>Two</h4>"],
  ["###### Six **b**", "<h6>Six <strong>b</strong></h6>"],
  ["#hashtag", "<p>#hashtag</p>"],
  ["Title\n===\ntext", "<h3>Title</h3><p>text</p>"],
  ["Title\n---", "<h4>Title</h4>"],
  ["a\n\n---\n\n* * *\n___", "<p>a</p><hr><hr><hr>"],
  ["> one\n> two\n\nafter", "<blockquote><p>one<br>two</p></blockquote><p>after</p>"],
  ["> # T\n> - a\n>> deep", "<blockquote><h3>T</h3><ul><li>a</li></ul><blockquote><p>deep</p></blockquote></blockquote>"],
  ["text\n# Title\ntext", "<p>text</p><h3>Title</h3><p>text</p>"],
]));

test("lists", () => shows([
  ["- a\n- **b**\n* c\n+ d", "<ul><li>a</li><li><strong>b</strong></li><li>c</li><li>d</li></ul>"],
  ["3. a\n4) b", '<ol start="3"><li>a</li><li>b</li></ol>'],
  ["- a\n  - b\n    - c\n- d", "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>"],
  ["1. a\n   - b\n2. c", '<ol start="1"><li>a<ul><li>b</li></ul></li><li>c</li></ol>'],
  ["- a\n\t- b", "<ul><li>a<ul><li>b</li></ul></li></ul>"],
  ["- a\n\n- b\n\nafter", "<ul><li>a</li><li>b</li></ul><p>after</p>"],
  ["1. a\n\n   more\n\n2. b", '<ol start="1"><li><p>a</p><p>more</p></li><li>b</li></ol>'],
  ["- a\nstill a", "<ul><li>a<br>still a</li></ul>"],
  ["1. Run:\n   ```\n   npm test\n   ```\n2. Done", '<ol start="1"><li>Run:<pre tabIndex="0"><code>npm test</code></pre></li><li>Done</li></ol>'],
  ["Steps:\n- a", "<p>Steps:</p><ul><li>a</li></ul>"],
  ["It was\n1986. Then", "<p>It was<br>1986. Then</p>"],
  ["- [ ] open\n- [x] done", '<ul><li className="task"><input type="checkbox" disabled="true" checked="false"> open</li>' +
    '<li className="task"><input type="checkbox" disabled="true" checked="true"> done</li></ul>'],
]));

test("code blocks keep their text", () => shows([
  ["```js\nconst a = **1**;\n\n\tb < c\n```\nafter", '<pre tabIndex="0"><code>const a = **1**;\n\n\tb &lt; c</code></pre><p>after</p>'],
  ["~~~\n```\n~~~", '<pre tabIndex="0"><code>```</code></pre>'],
  ["````\n```\n````", '<pre tabIndex="0"><code>```</code></pre>'],
  ["text\n```\n# no\n| a |\n```", '<p>text</p><pre tabIndex="0"><code># no\n| a |</code></pre>'],
]));

test("tables scroll on their own, align and keep every column", () => {
  const table = (head, body) => `<div className="scroll" tabIndex="0"><table><thead><tr>${head}</tr></thead>${body && `<tbody>${body}</tbody>`}</table></div>`;
  shows([
    ["| Name | Cost |\n| --- | ---: |\n| **Pro** | $5 |\n| Free | |",
      table('<th>Name</th><th className="right">Cost</th>',
        '<tr><td><strong>Pro</strong></td><td className="right">$5</td></tr><tr><td>Free</td><td className="right"></td></tr>')],
    ["a | b\n:-: | :--\n1 | 2 | 3\n4", table('<th className="center">a</th><th>b</th>', '<tr><td className="center">1</td><td>2</td></tr>') + "<p>4</p>"],
    ["Plans:\n| a |\n|---|\n| `x\\|y` |\n\nafter", "<p>Plans:</p>" + table("<th>a</th>", "<tr><td><code>x|y</code></td></tr>") + "<p>after</p>"],
    ["| a | b |\n|---|---|", table("<th>a</th><th>b</th>", "")],
    // Not tables.
    ["a | b", "<p>a | b</p>"],
    ["| a | b |\n|---|\n| 1 | 2 |", "<p>| a | b |<br>|---|<br>| 1 | 2 |</p>"],
  ]);
});

test("links open only web, mail and same-site addresses", () => {
  shows([
    ["[Docs](https://blasto.dev/a_b_c)", `<p><a href="https://blasto.dev/a_b_c"${external}>Docs</a></p>`],
    ['[**Docs**](http://a.test/x_(y) "Title")', `<p><a href="http://a.test/x_(y)"${external}><strong>Docs</strong></a></p>`],
    ["[Mail](mailto:help@blasto.dev)", '<p><a href="mailto:help@blasto.dev">Mail</a></p>'],
    ["[Settings](/vibe/settings.html?project=a#trust)", '<p><a href="/vibe/settings.html?project=a#trust">Settings</a></p>'],
    ["See https://blasto.dev/a_b (or <https://a.test>).", `<p>See <a href="https://blasto.dev/a_b"${external}>https://blasto.dev/a_b</a> (or <a href="https://a.test"${external}>https://a.test</a>).</p>`],
    ["**https://a.test/x**, (https://a.test/y)", `<p><strong><a href="https://a.test/x"${external}>https://a.test/x</a></strong>, (<a href="https://a.test/y"${external}>https://a.test/y</a>)</p>`],
    ["[https://a.test](https://b.test)", `<p><a href="https://b.test"${external}>https://a.test</a></p>`],
    // Images never load on their own.
    ["![Chart](https://a.test/c.png)", `<p><a href="https://a.test/c.png"${external}>Chart</a></p>`],
    ["[ai/help.mjs](ai/help.mjs) and [1] and a[0](b)", "<p>ai/help.mjs and [1] and a0</p>"],
  ]);
  for (const address of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", "<java script:alert(1)>", "<\u0001javascript:alert(1)>",
    "data:text/html,<b>x</b>", "vbscript:x", "file:///etc/passwd", "blob:https://a.test/x", "//evil.test", "/\\evil.test", "/\\\\evil.test", "</\t/evil.test>",
    "&#106;avascript:alert(1)", "javascript&colon;alert(1)", "%6Aavascript:alert(1)", "https:evil.test", "https:///evil.test", "#top", "x.html"]) {
    for (const text of [`[x](${address})`, `![x](${address})`, `**[x](${address})**`, `| [x](${address}) |\n|---|`]) {
      assert.deepEqual(markdown(text).all("a").map(item => item.href), [], JSON.stringify(text));
    }
  }
});

test("markup in a reply stays text", () => {
  const allowed = new Set("div p h3 h4 h5 h6 strong em del code pre a br hr ul ol li input blockquote table thead tbody tr th td".split(" "));
  const props = new Set(["tag", "children", "className", "tabIndex", "href", "target", "rel", "start", "type", "disabled", "checked"]);
  const check = item => {
    assert.ok(allowed.has(item.tag), item.tag);
    for (const name of Object.keys(item)) assert.ok(props.has(name), name);
    for (const child of item.children) if (typeof child !== "string") check(child);
  };
  for (const payload of ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", '<a href="javascript:alert(1)">x</a>', "<svg/onload=alert(1)>",
    "</code></pre><script>alert(1)</script>", '" onmouseover="alert(1)', "<iframe srcdoc='<script>1</script>'>", "<!-- <b> -->", "<style>*{}</style>"]) {
    for (const wrap of [text => text, text => "# " + text, text => "- " + text, text => "> " + text, text => "**" + text + "**", text => "`" + text + "`",
      text => "```" + text + "\n" + text + "\n```", text => "| " + text + " |\n|---|\n| " + text + " |", text => "[" + text + "](https://a.test)",
      text => "[x](https://a.test/" + text + ")", text => '[x](https://a.test "' + text + '")']) {
      const shown = markdown(wrap(payload));
      check(shown);
      assert.ok(shown.all("a").every(item => /^https:\/\/a\.test/.test(item.href)), wrap(payload));
    }
    assert.equal(markdown("`" + payload + "`").all("code")[0].text, payload);
  }
});

test("a reply that is still arriving shows as far as it goes", () => {
  shows([
    ["", ""], [undefined, ""], [null, ""], ["\n\n", ""],
    ["**bol", "<p>**bol</p>"], ["`cod", "<p>`cod</p>"], ["[Docs", "<p>[Docs</p>"], ["[Docs](/vi", "<p>[Docs](/vi</p>"],
    ["```js\nlet a", '<pre tabIndex="0"><code>let a</code></pre>'], ["```", '<pre tabIndex="0"><code></code></pre>'],
    ["- ", "<ul><li></li></ul>"], ["Text\n-", "<p>Text<br>-</p>"], ["#", "<h3></h3>"],
  ]);
  // The heading row turns into a table as soon as the line below it starts.
  assert.equal(markdown("| a | b |\n|--").all("th").length, 2);
  assert.equal(markdown("| a | b |\n|---|---|\n| 1").all("td").length, 2);
  const reply = "# Plan\n\nUse **bold**, `code` and [docs](https://a.test).\n\n| a | b |\n|:--|--:|\n| 1 | ~~2~~ |\n\n1. one\n   - two\n\n> quote\n\n```js\nlet a;\n```\n";
  const letters = text => text.replace(/[^a-z0-9]/gi, "");
  for (let end = 0; end <= reply.length; end++) {
    // Nothing already shown is lost. Only marks, addresses and the language of a code block are left out.
    const shown = letters(markdown(reply.slice(0, end)).text);
    if (/[a-z0-9]\n*$/.test(reply.slice(0, end)) && end < reply.indexOf("](")) assert.equal(shown, letters(reply.slice(0, end)));
  }
  assert.equal(letters(markdown(reply).text), "PlanUseboldcodeanddocsab12onetwoquoteleta");
});

test("hostile input stays fast and shallow", () => {
  const many = 20000, start = Date.now();
  for (const part of ["*a ", "a* ", "**a", "_a_ *", "[", "![", "](", "[]( ", "[a](b ", "`", "`a``", "> ", "- ", "  - ", "|", "|-", "~~a", "<", "https://", "https://a.test/)", "https://a.....", "\\", "#", "# ", " ", "\t", "1. ", "((((", "[x](https://a.test) "]) {
    for (const text of [part.repeat(many), (part + "\n").repeat(many / 10), "| a |\n|---|\n" + part.repeat(many / 10), "```\n" + part.repeat(many)]) markdown(text);
  }
  markdown(Array.from({ length: 400 }, (_, depth) => "  ".repeat(depth) + "- x").join("\n"));
  assert.ok(Date.now() - start < 20000, "took " + (Date.now() - start) + " ms");
});
