// Just enough DOM to run the shared top bar and app switcher in Node: a tree, simple selectors, events that capture and
// bubble up to window, and a parser for the plain HTML of a page's top bar. Real browsers run in CI.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
let loads = 0;

class Target {
  listeners = [];
  addEventListener(type, fn, capture = false) {
    if (!this.listeners.some((l) => l.type === type && l.fn === fn && l.capture === !!capture)) this.listeners.push({ type, fn, capture: !!capture });
  }
  removeEventListener(type, fn, capture = false) {
    this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn || l.capture !== !!capture);
  }
  dispatchEvent(event) { this.run(event, false); return true; }
  run(event, capture) {
    for (const l of [...this.listeners]) if (l.type === event.type && l.capture === capture) l.fn.call(this, event);
  }
}

class Element extends Target {
  nodeType = 1; childNodes = []; parentNode = null; attributes = new Map(); style = {};
  constructor(document, tag) { super(); this.ownerDocument = document; this.localName = tag; }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  get id() { return this.getAttribute("id") ?? ""; }
  set id(value) { this.setAttribute("id", value); }
  get className() { return this.getAttribute("class") ?? ""; }
  set className(value) { this.setAttribute("class", value); }
  get hidden() { return this.hasAttribute("hidden"); }
  set hidden(value) { if (value) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get href() { return this.hasAttribute("href") ? new URL(this.getAttribute("href"), this.ownerDocument.baseURI).href : ""; }
  set href(value) { this.setAttribute("href", value); }
  get src() { return this.getAttribute("src") ?? ""; }
  get lang() { return this.getAttribute("lang") ?? ""; }
  set lang(value) { this.setAttribute("lang", value); }
  get classList() {
    const node = this, list = () => node.className.split(/\s+/).filter(Boolean);
    return {
      contains: (name) => list().includes(name),
      add: (name) => { node.className = [...new Set([...list(), name])].join(" "); },
      remove: (name) => { node.className = list().filter((n) => n !== name).join(" "); },
    };
  }
  get dataset() {
    const attribute = (key) => "data-" + key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
    return new Proxy({}, {
      get: (_, key) => this.getAttribute(attribute(key)) ?? undefined,
      set: (_, key, value) => { this.setAttribute(attribute(key), value); return true; },
      deleteProperty: (_, key) => { this.removeAttribute(attribute(key)); return true; },
    });
  }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstElementChild() { return this.children[0] ?? null; }
  get textContent() { return this.childNodes.map((n) => (typeof n === "string" ? n : n.textContent)).join(""); }
  set textContent(text) { this.replaceChildren(...(text === "" ? [] : [String(text)])); }
  get parentElement() { return this.parentNode; }
  get protocol() { return new URL(this.href).protocol; }
  get isConnected() { return this.ownerDocument.documentElement.contains(this); }
  contains(other) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; }
  insert(index, nodes) {
    for (const n of nodes) if (n instanceof Element) {
      if (n.parentNode === this && this.childNodes.indexOf(n) < index) index--;
      n.remove();
      n.parentNode = this;
    }
    this.childNodes.splice(index, 0, ...nodes);
  }
  append(...nodes) { this.insert(this.childNodes.length, nodes); }
  appendChild(node) { this.append(node); return node; }
  before(...nodes) { for (const node of nodes) this.parentNode.insert(this.parentNode.childNodes.indexOf(this), [node]); }
  after(...nodes) { for (const node of nodes.reverse()) this.parentNode.insert(this.parentNode.childNodes.indexOf(this) + 1, [node]); }
  insertAdjacentElement(where, node) {
    assert.equal(where, "afterend");
    this.parentNode.insert(this.parentNode.childNodes.indexOf(this) + 1, [node]);
  }
  replaceChildren(...nodes) {
    for (const n of this.children) n.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this);
    this.parentNode = null;
  }
  matches(selectors) {
    return selectors.split(",").some((selector) => {
      const [, ancestor, own] = selector.trim().match(/^(?:(.+)\s+)?(\S+)$/);
      if (ancestor && !this.parentNode?.closest(ancestor)) return false;
      const parts = own.match(/^[\w-]+|#[\w-]+|\.[\w-]+|\[[^\]]+\]/g);
      assert.equal(parts?.join(""), own, "unsupported selector " + selector);
      return parts.every((part) => {
        if (part[0] === "#") return this.id === part.slice(1);
        if (part[0] === ".") return this.classList.contains(part.slice(1));
        if (part[0] !== "[") return this.localName === part;
        const [, name, value] = part.match(/^\[([\w-]+)(?:="(.*)")?\]$/);
        return this.hasAttribute(name) && (value === undefined || this.getAttribute(name) === value);
      });
    });
  }
  closest(selector) { for (let n = this; n instanceof Element; n = n.parentNode) if (n.matches(selector)) return n; return null; }
  querySelectorAll(selector) { return this.children.flatMap((n) => [...(n.matches(selector) ? [n] : []), ...n.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  scrollIntoView() {}
  showModal() { this.open = true; this.setAttribute("open", ""); }
  close() { this.open = false; this.removeAttribute("open"); }
  focus() { this.ownerDocument.activeElement = this; }
  click(init) { return this.ownerDocument.fire(this, "click", { button: 0, ...init }); }
}

function parse(document, parent, html) {
  const open = [parent];
  for (const [, comment, end, tag, attributes, text] of html.matchAll(/(<!--[\s\S]*?-->)|<\/([\w-]+)>|<([\w-]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    if (comment) continue;
    if (end) { if (open.at(-1).localName === end) open.pop(); }
    else if (text) { if (text.trim()) open.at(-1).append(text.trim()); }
    else {
      const node = document.createElement(tag);
      for (const [, name, value = ""] of attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) node.setAttribute(name, value);
      open.at(-1).append(node);
      if (!["img", "input", "path", "br"].includes(tag)) open.push(node);
    }
  }
}

export const settle = () => new Promise(resolve => setTimeout(resolve, 5));

// Opens the top bar of a page with the scripts that page loads, in the page's own order. fetch(path, options) answers the
// server calls, `assigned` records navigations and resize(true) switches to a phone.
export async function openPage(t, file, { url = "https://vibe.blasto.dev/vibe/", lang = "en", mobile = false, fetch }) {
  const html = read(file);
  const window = new Target(), document = new Target(), media = new Target(), assigned = [], opened = [];
  document.baseURI = url;
  document.cookie = "";
  document.createElement = document.createElementNS = (first, tag = first) => new Element(document, tag);
  document.createComment = () => new Element(document, "comment");
  document.documentElement = document.createElement("html");
  for (const [, name, value = ""] of html.match(/<html([^>]*)>/)[1].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) document.documentElement.setAttribute(name, value);
  document.body = document.activeElement = document.createElement("body");
  document.documentElement.append(document.body);
  document.querySelectorAll = selector => document.documentElement.querySelectorAll(selector);
  document.querySelector = selector => document.documentElement.querySelector(selector);
  document.getElementById = id => document.querySelectorAll("[id]").find(node => node.id === id) ?? null;
  document.fire = (target, type, init = {}) => {
    const event = { type, target, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, stopped: false, ...init };
    event.preventDefault = () => { event.defaultPrevented = true; };
    event.stopPropagation = () => { event.stopped = true; };
    const path = [];
    for (let node = target; node; node = node.parentNode) path.push(node);
    path.push(document, window);
    for (const node of [...path].reverse()) if (!event.stopped) node.run(event, true);
    for (const node of path) if (!event.stopped) {
      node.run(event, false);
      if (type === "click") node.onclick?.(event);
    }
    return event;
  };
  parse(document, document.body, html.match(/<header[\s\S]*?<\/header>/)[0]);

  const location = Object.assign(new URL(url), { assign: href => assigned.push(href) });
  location.search = "?locale=" + lang;
  const matchMedia = query => query.includes("max-width")
    ? { get matches() { return mobile; }, addEventListener: (type, fn) => media.addEventListener(type, fn) }
    : { matches: false, addEventListener() {} };
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  Object.assign(window, { document, location, matchMedia, open: (...args) => opened.push(args) });
  runInNewContext(read("website/public/vibe/blasto-ui.js"), { window, document, location, setTimeout, clearTimeout, localStorage: storage,
    CustomEvent, Event, CSS: { escape: text => text } });
  const globals = { window, document, location, matchMedia, localStorage: storage, sessionStorage: {}, BlastoUI: window.BlastoUI,
    BroadcastChannel: undefined, dispatchEvent: event => window.dispatchEvent(event), fetch: async (path, options) => fetch(String(path), options) };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  const scripts = [...html.matchAll(/<script type="module" src="[^"]*\/(ui|app-switcher)\.mjs"/g)].map(([, name]) => name);
  assert.deepEqual(scripts, ["ui", "app-switcher"], file + " builds the mobile menu before the app list");
  for (const name of scripts) await import(`../website/public/vibe/${name}.mjs?page=${++loads}`);
  await settle();
  const apps = root => root.querySelectorAll(".blasto-app-item").map(row => row.dataset.blastoApp);
  return { window, document, assigned, opened, apps,
    header: document.querySelector("header"), sheet: document.getElementById("vibe-nav"),
    trigger: document.querySelector("[data-blasto-app-switcher]"), menu: document.querySelector(".blasto-app-menu"),
    list: document.querySelector("[data-blasto-app-list]"), jump: document.getElementById("app-jump"),
    key: (name, init) => document.fire(document.activeElement, "keydown", { key: name, ...init }),
    resize(value) { mobile = value; media.dispatchEvent({ type: "change" }); } };
}
