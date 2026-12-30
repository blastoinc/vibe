// Shared by the local Blasto Vibe server and the file:// preview.
const interview = (() => {
  const questions = {
    interests: "What subjects or activities do you keep coming back to?",
    background: "What field or community do you know from the inside?",
    skills: "What skills, tools or experience can you build on?",
    target_users: "Who would benefit most from this project?",
    goals: "What would make this worth building, financially or otherwise?",
    constraints: "What time, platform or budget limits should shape the first release?",
  };
  const suggestions = {
    interests: ["Urban gardening", "Music production", "Personal finance", "Fitness", "Local travel"],
    background: ["Teaching", "Healthcare", "Small business", "Community organizing", "Design"],
    skills: ["JavaScript", "Python", "Swift", "Flutter", "UX research", "No-code tools"],
    target_users: ["Beginners", "Students", "Independent creators", "Small teams", "Local families"],
    goals: ["Validate demand", "Build a portfolio", "Earn subscription income", "Save time each week"],
    constraints: ["Two weekends", "No paid services", "Web only", "iOS only", "Android only", "Offline first"],
  };

  function normalizeAnswer({ answer, selected, custom }) {
    const values = [answer, selected].filter(value => value !== undefined).flat();
    if (custom !== undefined) {
      if (typeof custom !== "string") return "";
      values.push(custom);
    }
    if (values.some(value => typeof value !== "string")) return "";
    return [...new Set(values.map(value => value.trim()).filter(Boolean))].join("; ");
  }

  const categories = { interests: "interest", background: "background", skills: "background",
    target_users: "project_learning", goals: "goal", constraints: "preference" };
  const aliases = { domain: "background", experience: "skills", monetization: "goals",
    time_scope: "constraints", audience: "target_users", preferences: "constraints", interest: "interests", goal: "goals" };

  function advance(session) {
    const keys = Object.keys(questions);
    const missing = keys.filter(key => !session.profile[key]);
    const id = missing[0];
    const topic = session.profile.interests;
    const text = id === "target_users" && topic ? "Who would you like to help with " + topic + "?" : questions[id];
    session.next_question = id ? {
      id, text, question: text, allow_custom: true,
      input_type: ["interests", "background", "skills"].includes(id) ? "multiselect" : "select",
      options: suggestions[id].map((value, index) => ({
        value, label: value, recommended: index === 0 && ["goals", "constraints"].includes(id),
      })),
    } : null;
    session.progress = { completed: keys.length - missing.length, total: keys.length };
    session.ready_to_generate = !id;
    return session;
  }

  function profileFrom(known_context) {
    const profile = {};
    for (const row of known_context) {
      let field = Object.keys(categories).find(key => categories[key] === row.category);
      let value = row.content;
      if (row.category === "project_learning") field = null;
      const label = value.match(/^(skills|experience|target users|audience):\s*(.+)/i);
      if (label) {
        field = /skills|experience/i.test(label[1]) ? "skills" : "target_users";
        value = label[2];
      }
      if (field) profile[field] = [profile[field], value].filter(Boolean).join(", ");
    }
    return profile;
  }

  // A fresh start asks every question again. The saved context still informs the ideas.
  function start(id, entries, context_prompt, fresh = false) {
    // The server already selected and ranked each tier. Keep offline previews unchanged.
    const known_context = context_prompt === undefined
      ? entries.filter(row => row.active).sort((a, b) => b.pinned - a.pinned) : entries;
    const session = { id, profile: fresh ? {} : profileFrom(known_context), known_context, ideas: [], refinements: [] };
    if (context_prompt !== undefined) session.context_prompt = context_prompt;
    return advance(session);
  }

  function answer(session, value) {
    const field = session.next_question.id;
    // Accept additional labeled answers in the same turn.
    for (const part of value.split(/[;\n]+/)) {
      if (!part.trim()) continue;
      const [label, detail] = part.trim().split(/:(.*)/s);
      const key = label.toLowerCase().replace(/\s+/g, "_");
      const name = Object.hasOwn(aliases, key) ? aliases[key] : key;
      if (detail?.trim() && Object.hasOwn(questions, name)) session.profile[name] = detail.trim();
      else session.profile[field] = [session.profile[field], part.trim()].filter(Boolean).join("; ");
    }
    return advance(session);
  }

  function stackFor(text) {
    if (/vue/i.test(text)) return ["Vue", "TypeScript", "IndexedDB"];
    if (/svelte/i.test(text)) return ["Svelte", "TypeScript", "IndexedDB"];
    if (/flutter|dart/i.test(text)) return ["Flutter", "Dart", "SQLite"];
    if (/swift|ios/i.test(text)) return ["SwiftUI", "SwiftData"];
    if (/android|mobile|native/i.test(text)) return ["React Native", "TypeScript", "SQLite"];
    if (/python|django/i.test(text)) return ["Python", "Django", "SQLite"];
    if (/react|typescript/i.test(text)) return ["React", "TypeScript", "IndexedDB"];
    if (/offline|local/i.test(text)) return ["JavaScript", "IndexedDB", "Service worker"];
    if (/web|node|javascript/i.test(text)) return ["JavaScript", "Node.js", "SQLite"];
    return null;
  }

  // The answer that picks the stack of a session: the limits first, then what was learned, then the skills.
  function stackText(session) {
    const { skills, constraints } = session.profile;
    const notes = session.known_context.filter(row => ["convention", "project_learning"].includes(row.category))
      .map(row => row.content).join(", ");
    return [constraints, notes, skills].find(stackFor) ?? "";
  }

  function generate(session) {
    const { interests, background, skills, target_users, goals, constraints } = session.profile;
    const notes = session.known_context.filter(row => ["convention", "project_learning"].includes(row.category))
      .map(row => row.content).join(", ");
    const stack = stackFor(stackText(session) || "web");
    const platform = platformFor(stack);
    const topic = interests.split(",")[0].slice(0, 40);
    const paid = /sell|subscription|revenue|income|paid/i.test(goals);
    const concepts = [
      ["Field Notes", "track progress in " + interests + " and spot what works",
        ["Log a dated observation", "Tag by technique", "Compare weekly trends"], "One log and a weekly summary"],
      ["Matchboard", "find a partner for a shared " + interests + " project",
        ["Post an offer", "Match by availability", "Request an introduction"], "One group and a searchable offer board"],
      ["Sprint", "practice " + interests + " in short guided challenges",
        ["Choose a difficulty", "Start a timed exercise", paid ? "Unlock a paid lesson pack" : "Review a streak calendar"],
        paid ? "One free exercise and a paid pack" : "Five exercises and a completion tracker"],
    ];
    session.ideas = concepts.map(([name, action, core_features, scope], index) => ({
      id: "idea-" + (index + 1), title: topic + " " + name,
      pitch: "Help " + target_users + " " + action + ".", target_user: target_users,
      core_features, recommended_stack: stack, platform,
      mvp_scope: scope + " (" + constraints + ").",
      why_it_fits: "Draw on " + background + " and " + skills + " to pursue " + goals + "." +
        (notes ? " Apply what you learned from " + notes + "." : ""),
    }));
    session.selected = session.ideas[0].id;
    return session.ideas;
  }

  function platformFor(stack) {
    return /Flutter|SwiftUI|React Native/.test(stack[0]) ? "Mobile" : "Web";
  }

  function refine(session, idea, feedback) {
    const stack = stackFor(feedback);
    if (stack) {
      idea.recommended_stack = stack;
      idea.platform = platformFor(stack);
    }
    const extras = [
      [/reminder|notification/i, idea.platform === "Mobile" ? "Local notifications" : "Notifications API"],
      [/map[s]?\b/i, idea.platform === "Mobile" ? "MapLibre Native" : "MapLibre GL JS"],
      [/offline/i, idea.platform === "Mobile" ? "SQLite" : "IndexedDB"],
      [/camera|photo/i, idea.platform === "Mobile" ? "Camera API" : "MediaDevices API"],
      [/payment|subscription/i, "Stripe Checkout"],
    ];
    for (const [pattern, tool] of extras) {
      if (pattern.test(feedback) && !idea.recommended_stack.includes(tool)) {
        idea.recommended_stack = [...idea.recommended_stack, tool];
      }
    }
    const request = feedback.replace(/[.!?]+$/, "") || feedback;
    const feature = request.replace(/^.*?\band (add|include|support) /i, "$1 ");
    const remove = feature.match(/^(?:remove|drop|skip) (.+)/i);
    if (remove) {
      idea.core_features = idea.core_features.filter(item => !item.toLowerCase().includes(remove[1].toLowerCase()));
    } else {
      idea.core_features.unshift(feature[0].toUpperCase() + feature.slice(1));
    }
    idea.pitch += " " + request + ".";
    idea.mvp_scope = request + " in the first release. " + idea.mvp_scope;
    session.refinements.push({ idea_id: idea.id, feedback });
    session.selected = idea.id;
    return idea;
  }

  function project(session, idea, id, name = idea.title) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const app = (/^[a-z]/.test(slug) ? slug : "app-" + slug).slice(0, 48);
    const blasto_spec = { app, revision: 1, buildService: "Codemagic", buildStatus: "recommended",
      connections: [], secretReferences: [] };
    const starter_brief = [name, idea.pitch, "For " + idea.target_user, ...idea.core_features.map(x => "• " + x),
      idea.platform + " · " + idea.recommended_stack.join(", "), idea.mvp_scope, idea.why_it_fits, ...(idea.planning_decisions ?? [])].join("\n");
    const refinements = session.refinements.filter(row => row.idea_id === idea.id);
    const project = { id, name, app, revision: 1, idea, refinements, starter_brief, blasto_spec };
    return { project, starter_brief, blasto_spec };
  }

  function learning(session) {
    const known = profileFrom(session.known_context);
    return Object.entries(categories).flatMap(([key, category]) => {
      if (key === "target_users" || key === "constraints") return [];
      const content = (key === "skills" ? "Skills: " : "") + session.profile[key];
      if (known[key] === session.profile[key]) return [];
      return [{ category, content, source_service: "vibe", source_ref: "idea-generator:" + session.id }];
    });
  }

  return { start, normalizeAnswer, answer, generate, refine, project, learning, stackFor, stackText };
})();

if (typeof module !== "undefined") module.exports = interview;
