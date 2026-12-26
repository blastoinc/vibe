// Passwords and keys of the open project. A value is typed here once, goes to Blasto Core and never comes back to a page.
const el = (tag, props = {}, ...children) => {
  const item = document.createElement(tag);
  Object.assign(item, props);
  item.append(...children);
  return item;
};

/** api, submit and button are the coding page's own, so errors, approvals and busy controls work as everywhere there. */
export function keysPanel({ dialog, api, submit, button, copy }) {
  const s = (key, values) => copy("keys." + key, values);
  const [form, list, title, label, value] = ["form", "[data-keys]", "h3", "[name=label]", "[name=value]"].map(part => dialog.querySelector(part));
  let replacing;

  function edit(key) {
    replacing = key;
    form.reset();
    title.textContent = key ? s("replace_title", { label: key.label }) : s("add");
    label.closest("label").hidden = !!key;
    label.required = !key;
    (key ? value : label).focus();
  }
  async function load() {
    const { keys } = await api("keys");
    list.replaceChildren(...keys.map(key => el("li", {}, el("b", {}, key.label), el("small", {}, s(key.shared ? "shared" : "known_as", { name: key.name })),
      ...(key.shared ? [] : [button(s("replace"), async () => edit(key)),
        button(s("remove"), async () => {
          await api("keys/" + key.id, {}, "DELETE");
          await load();
        }, "bad", s("confirm_remove", { label: key.label }))]))));
    if (!keys.length) list.append(el("li", {}, el("small", {}, s("none"))));
  }
  submit(form, async () => {
    const typed = value.value;
    if (replacing) await api("keys/" + replacing.id, { value: typed }, "PATCH");
    else await api("keys", { label: label.value.trim(), value: typed });
    edit();
    await load();
  });
  // Nothing typed stays behind in a closed window.
  dialog.addEventListener("close", () => { form.reset(); });
  return async () => {
    // Without access to the keys the window stays closed and the page says why.
    await load();
    dialog.showModal();
    edit();
  };
}
