// Checks the shared renderer the way Vibe uses it: what a reply looks like, and that nothing in it can act as markup.
import assert from "node:assert/strict";
import test from "node:test";
import "../website/public/vibe/i18n.mjs";
import "../website/public/vibe/blasto-ui.js";

// The page parses this HTML. Here it is kept as text.
globalThis.document = { createElement: () => ({ get firstElementChild() { return this.innerHTML; } }), documentElement: {}, querySelectorAll: () => [],
  querySelector: () => null };
const render = globalThis.BlastoUI.renderMarkdown;
globalThis.BlastoUI = { renderMarkdown: render, setStrings() {}, initTheme() {} };
globalThis.window = { addEventListener() {}, location: { search: "" } };
globalThis.location = { search: "", hostname: "vibe.example.org" };
const { markdown } = await import("../website/public/vibe/ui.mjs");

const html = text => markdown(text).replace(/^<div class="blasto-md">([\s\S]*)<\/div>$/, "$1");
const shows = cases => { for (const [text, expected] of cases) assert.equal(html(text), expected, JSON.stringify(text)); };
const external = ' target="_blank" rel="noopener noreferrer"';
const unescape = text => text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name]);
const plain = text => unescape(text.replace(/<[^>]*>/g, ""));
const hrefs = text => [...markdown(text).matchAll(/ href="([^"]*)"/g)].map(([, href]) => unescape(href));

test("text, headings, lists and quotes", () => shows([
  ["**bold** and *it* and ~~old~~", "<p><strong>bold</strong> and <em>it</em> and <del>old</del></p>"],
  ["Use `a * b` in snake_case_name", "<p>Use <code>a * b</code> in snake_case_name</p>"],
  // ui.css shows the line break of the first one. A written break is not doubled.
  ["one\ntwo", "<p>one\ntwo</p>"],
  ["one  \ntwo\\\nthree", "<p>one  <br>two<br>three</p>"],
  ["# One\n## Two ##", "<h1>One</h1><h2>Two</h2>"],
  ["> one\n\n---", "<blockquote><p>one</p></blockquote><hr>"],
  ["- a\n  - b\n- c", "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>"],
  ["3. a\n4. b", '<ol start="3"><li>a</li><li>b</li></ol>'],
]));

test("code and tables keep their text and scroll with the keyboard", () => shows([
  ["```js\nconst a = **1** < 2;\n```", '<pre tabindex="0"><code class="language-js">const a = **1** &lt; 2;\n</code></pre>'],
  ["| a | b |\n|---|---:|\n| 1 | **2** |", '<div class="blasto-md-table" tabindex="0"><table><thead><tr><th>a</th><th class="blasto-md-right">b</th></tr></thead>' +
    '<tbody><tr><td>1</td><td class="blasto-md-right"><strong>2</strong></td></tr></tbody></table></div>'],
]));

test("links open only web, mail and same-site addresses", () => {
  shows([
    ["[Docs](https://blasto.dev/a_b_c)", `<p><a href="https://blasto.dev/a_b_c"${external}>Docs</a></p>`],
    ["See https://blasto.dev/a_b.", `<p>See <a href="https://blasto.dev/a_b"${external}>https://blasto.dev/a_b</a>.</p>`],
    ["[Mail](mailto:help@blasto.dev)", '<p><a href="mailto:help@blasto.dev">Mail</a></p>'],
    ["[Settings](/vibe/settings.html?project=a#trust)", '<p><a href="/vibe/settings.html?project=a#trust">Settings</a></p>'],
    // Images never load on their own.
    ["![Chart](https://a.test/c.png)", `<p><a href="https://a.test/c.png"${external}>Chart</a></p>`],
  ]);
  for (const address of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", "<java script:alert(1)>", "<\u0001javascript:alert(1)>",
    "data:text/html,<b>x</b>", "vbscript:x", "file:///etc/passwd", "blob:https://a.test/x", "//evil.test", "/\\evil.test", "/\\\\evil.test", "</\t/evil.test>",
    "&#106;avascript:alert(1)", "javascript&colon;alert(1)", "%6Aavascript:alert(1)", "https:evil.test", "https:///evil.test", "#top", "x.html"]) {
    for (const text of [`[x](${address})`, `![x](${address})`, `**[x](${address})**`, `| [x](${address}) |\n|---|`]) {
      assert.deepEqual(hrefs(text), [], JSON.stringify(text));
    }
  }
});

test("markup in a reply stays text", () => {
  const tag = /^<\/?(?:div|p|h[1-6]|strong|em|del|code|pre|br|hr|ul|ol|li|blockquote|table|thead|tbody|tr|th|td)(?: (?:class="(?:blasto-md(?:-table|-center|-right|-left)?|language-[\w+#.-]*)"|tabindex="0"|start="\d+"))*>$/;
  const link = /^<a href="https:\/\/a\.test[^"<>]*"(?: title="[^"<>]*")? target="_blank" rel="noopener noreferrer">$|^<\/a>$/;
  for (const payload of ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", '<a href="javascript:alert(1)">x</a>', "<svg/onload=alert(1)>",
    "</code></pre><script>alert(1)</script>", '" onmouseover="alert(1)', "' onmouseover='alert(1)", "<iframe srcdoc='<script>1</script>'>", "<!-- <b> -->",
    "<style>*{}</style>", "<br>\n<img src=x>"]) {
    for (const wrap of [text => text, text => "# " + text, text => "- " + text, text => "> " + text, text => "**" + text + "**", text => "`" + text + "`",
      text => "```" + text + "\n" + text + "\n```", text => "| " + text + " |\n|---|\n| " + text + " |", text => "[" + text + "](https://a.test)",
      text => "[x](https://a.test/" + text + ")", text => '[x](https://a.test "' + text + '")']) {
      const shown = markdown(wrap(payload));
      // Every < and > belongs to a tag the renderer writes itself, with only its own attributes.
      for (const [part] of shown.matchAll(/<[^>]*>?/g)) assert.ok(tag.test(part) || link.test(part), wrap(payload) + " => " + part);
      assert.doesNotMatch(shown.replace(/<[^>]*>/g, ""), /[<>"]/);
    }
  }
  assert.equal(plain(markdown("`<img src=x>`")), "<img src=x>");
});

test("a reply that is still arriving shows as far as it goes", () => {
  shows([["", ""], [undefined, ""], [null, ""], ["**bol", "<p>**bol</p>"], ["`cod", "<p>`cod</p>"], ["[Docs](/vi", "<p>[Docs](/vi</p>"],
    ["```js\nlet a", '<pre tabindex="0"><code class="language-js">let a\n</code></pre>']]);
  const reply = "# Plan\n\nUse **bold**, `code` and [docs](https://a.test).\n\n| a | b |\n|:--|--:|\n| 1 | ~~2~~ |\n\n1. one\n   - two\n\n> quote\n\n```js\nlet a;\n```\n";
  const letters = text => text.replace(/[^a-z0-9]/gi, "");
  for (let end = 0; end <= reply.length; end++) markdown(reply.slice(0, end));
  assert.equal(letters(plain(markdown(reply))), "PlanUseboldcodeanddocsab12onetwoquoteleta");
});

test("hostile input stays fast and shallow", () => {
  const many = 20000, start = Date.now();
  for (const part of ["*a ", "a* ", "**a", "_a_ *", "[", "![", "](", "[]( ", "[a](b ", "`", "`a``", "> ", "- ", "  - ", "|", "|-", "~~a", "<", "https://a.test/)", "\\", "#", "# ", " ", "\t", "1. ", "((((", "[x](https://a.test) "]) {
    for (const text of [part.repeat(many), (part + "\n").repeat(many / 10), "| a |\n|---|\n" + part.repeat(many / 10), "```\n" + part.repeat(many)]) markdown(text);
  }
  markdown(Array.from({ length: 400 }, (_, depth) => "  ".repeat(depth) + "- x").join("\n"));
  assert.ok(Date.now() - start < 20000, "took " + (Date.now() - start) + " ms");
});
