import { action, trackForm } from "./ui.mjs";
import { t, showSuspension, translatedValue } from "./i18n.mjs";
import { localeFor } from "./languages.mjs";
import { formatDateTime, formatTime, localTimeZone } from "./datetime.mjs";
import { markdown } from "./markdown.mjs";
import { enhanceRepoInput } from "./repo-picker.mjs";

function node(tag, ...items) {
  const item = document.createElement(tag);
  item.append(...items);
  return item;
}

export function triggerLabel(trigger, lang) {
  if (trigger.kind === "daily") return t("schedules.dailyAt", lang, {
    time: formatTime(trigger.time, lang), zone: trigger.timezone || "UTC",
  });
  if (trigger.kind === "event") return t("schedules.onEvent", lang, { event: trigger.event_type });
  const seconds = trigger.every_seconds ?? trigger.every_minutes * 60;
  const minutes = seconds % 60 === 0;
  const count = new Intl.NumberFormat(localeFor(lang)).format(minutes ? seconds / 60 : seconds);
  return t(minutes ? "schedules.everyMinutes" : "schedules.everySeconds", lang, { count });
}

export function mountSchedules(host, project, api, lang) {
  const label = (key, values) => t("schedules." + key, lang, values);
  const canEdit = ["admin", "editor"].includes(project.role);
  const path = "/" + encodeURIComponent(project.id) + "/schedules";
  const daily = { kind: "daily", time: "09:00", timezone: localTimeZone() };
  const panel = node("div");
  const status = node("p");
  status.setAttribute("role", "status");
  const editor = node("div");
  const list = node("div");
  const toolbar = node("div", node("h2", label("title")), button("refresh", load));
  toolbar.className = "row";
  panel.append(toolbar, status, editor, list);
  host.replaceChildren(panel);
  host.hidden = false;

  let busy = false;
  async function run(task, control) {
    if (busy) return;
    busy = true;
    status.textContent = label("working");
    try {
      if (control) {
        const result = await action(control, task, { errorBox: node("div") });
        if (result.error) throw result.error;
      } else await task();
      status.textContent = "";
    } catch (error) {
      if (showSuspension(status, error.data, lang)) return;
      const code = error.code || error.data?.code;
      status.textContent = translatedValue("schedules." + code, lang,
        error.trust || error.data?.api_version === "v1" ? error.message : label("error"));
    } finally {
      busy = false;
    }
  }

  function button(key, task, question) {
    const item = node("button", label(key));
    item.type = "button";
    item.onclick = () => {
      if (!question || confirm(question)) return run(task, item);
    };
    return item;
  }

  function edit(schedule, preset = false) {
    const form = node("form");
    function field(key, value, type = "text") {
      const input = node(["textarea", "select"].includes(type) ? type : "input");
      if (input.tagName === "INPUT") input.type = type;
      input.value = value;
      input.required = true;
      form.append(node("label", label(key), input));
      return input;
    }
    const name = field("name", schedule?.name ?? (preset ? label("bugs") : ""));
    const repo = field("repo", schedule?.task.repo ?? project.repo ?? "");
    repo.required = preset;
    enhanceRepoInput(repo, { allowEmpty: !preset, ariaLabel: label("repo"), project: project.id });
    const prompt = field("prompt", schedule?.task.prompt ?? (preset ? label("bugPrompt") : ""), "textarea");
    const trigger = schedule?.trigger ?? daily;
    const frequency = field("trigger", "", "select");
    for (const type of ["daily", "interval", "event"]) {
      if (type !== "event" || trigger.kind === "event") frequency.add(new Option(label(type), type));
    }
    frequency.value = trigger.kind;
    const time = field("time", trigger.time ?? daily.time, "time");
    const timezone = field("timezone", trigger.timezone ?? daily.timezone);
    const seconds = trigger.every_seconds ?? (trigger.every_minutes ?? 60) * 60;
    const useSeconds = seconds % 60 !== 0;
    const interval = field(useSeconds ? "seconds" : "minutes", useSeconds ? seconds : seconds / 60, "number");
    interval.min = useSeconds ? 60 : 1;
    interval.step = "any";
    const event = field("event", trigger.event_type ?? "");
    frequency.onchange = () => {
      for (const [input, type] of [[time, "daily"], [timezone, "daily"], [interval, "interval"], [event, "event"]]) {
        input.parentNode.hidden = input.disabled = frequency.value !== type;
      }
    };
    frequency.onchange();
    function readTrigger() {
      const kind = frequency.value;
      if (kind === "daily") return { kind, time: time.value, timezone: timezone.value.trim() };
      if (kind === "interval") return { kind, every_seconds: interval.valueAsNumber * (useSeconds ? 1 : 60) };
      return { ...trigger, event_type: event.value.trim() };
    }
    const original = JSON.stringify(readTrigger());
    form.append(node("button", label("save")), button("cancel", () => editor.replaceChildren()));
    const saveForm = trackForm(form);
    form.onsubmit = e => {
      e.preventDefault();
      const data = { name: name.value.trim(), prompt: prompt.value.trim(), repo: repo.value.trim() || null };
      if (preset) data.preset = "daily_bug_review";
      // Sending an unchanged trigger would reset the deadline in Core.
      const next = readTrigger();
      if (!schedule || JSON.stringify(next) !== original) data.trigger = next;
      run(() => saveForm(() => save(schedule ? "/" + schedule.id : "", schedule ? "PATCH" : "POST", data)),
        e.submitter || form.querySelector("button"));
    };
    editor.replaceChildren(form);
    (preset ? repo : name).focus();
  }

  function runView(run, latest = false) {
    const state = translatedValue("schedules." + (run.job_status || run.status), lang, label("submitted"));
    const date = formatDateTime(run.started_at, lang);
    const item = node("div", node("small", (latest ? label("last", { date }) : date) + " · " + state));
    if (run.status === "failed" && run.error) {
      const reason = translatedValue("trust." + run.error, lang, "");
      if (reason) item.append(node("small", reason));
    }
    if (run.job_id) item.append(node("small", label("job", { id: run.job_id })));
    if (run.findings) {
      const report = node("details", node("summary", label("findings")), markdown(run.findings));
      report.open = latest;
      item.append(report);
    }
    return item;
  }

  function card(schedule, latest) {
    const suffix = "/" + encodeURIComponent(schedule.id);
    const paused = schedule.status === "paused";
    const badge = node("span", label(paused ? "paused" : "active"));
    badge.className = paused ? "bot" : "human";
    const item = node("div", badge, node("strong", schedule.name),
      node("p", [triggerLabel(schedule.trigger, lang), schedule.task.repo].filter(Boolean).join(" · ")),
      node("small", label("next", { date: schedule.next_run_at ? formatDateTime(schedule.next_run_at, lang) : label("none") })),
      latest ? runView(latest, true) : node("small", label("never")));
    item.className = "entry";
    const history = node("div");
    async function page(offset = 0) {
      const { runs, next_offset } = await api(path + suffix + "/runs?offset=" + offset);
      history.querySelector("button")?.remove();
      if (!runs.length) history.append(label("never"));
      for (const run of runs) history.append(runView(run));
      if (next_offset != null) history.append(button("more", () => page(next_offset)));
    }
    const actions = node("div", button("history", () => history.childNodes.length ? history.replaceChildren() : page()));
    actions.className = "row";
    if (canEdit) {
      const toggle = paused ? "resume" : "pause";
      actions.append(button("run", () => save(suffix + "/run", "POST", {})),
        button("edit", () => edit(schedule)), button(toggle, () => save(suffix + "/" + toggle, "POST", {})),
        button("delete", () => save(suffix, "DELETE"), label("confirm", { name: schedule.name })));
    }
    item.append(actions, history);
    return item;
  }

  async function save(suffix, method, body) {
    await api(path + suffix, method, body);
    editor.replaceChildren();
    await load();
  }

  async function load() {
    const { schedules, runs } = await api(path);
    create.hidden = !canEdit;
    const latest = new Map(runs.map(run => [run.schedule_id, run]));
    list.replaceChildren(...schedules.map(row => card(row, latest.get(row.id) ?? row.last_run)));
    if (!schedules.length) list.append(label("empty"));
  }

  const preset = button("bugs", () => project.repo
    ? save("", "POST", { preset: "daily_bug_review", trigger: daily, name: label("bugs"), prompt: label("bugPrompt") })
    : edit(null, true));
  preset.title = triggerLabel(daily, lang);
  const create = node("div", preset, button("create", () => edit()));
  create.hidden = true;
  toolbar.append(create);
  run(load);
}
