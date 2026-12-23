// ai/check-in.mjs
import { createHash, createPublicKey, verify } from "node:crypto";
import { Buffer as Buffer2 } from "node:buffer";

// website/public/vibe/locales/en.json
var en_default = {
  "license.unpaid": "Your license is suspended for non-payment. Your data is preserved.",
  "license.denied": "License verification failed.",
  "license.renew": "Renew license",
  "idea.title": "Idea Generator \xB7 Blasto Vibe",
  "idea.context": "System Context",
  "idea.offline": "Offline preview \xB7 Changes last until you reload.",
  "idea.workspace": "Workspace",
  "idea.ideas": "Idea Generator",
  "idea.plan": "Planning Worksheet",
  "idea.reset": "Start over",
  "idea.topic": "Project topic",
  "idea.example": "Community garden calendar",
  "idea.new": "New worksheet",
  "idea.current": "Use current interview",
  "idea.loading": "Loading your interview\u2026",
  "idea.close": "Close",
  "idea.auto": "Learn automatically when I create projects or submit worksheets",
  "idea.saved": "Changes to saved context apply to new interviews.",
  "idea.category": "Category",
  "idea.remember": "What should Blasto Vibe remember?",
  "idea.newContext": "New context",
  "idea.add": "Add entry",
  "vcs.title": "Source control \xB7 Blasto Vibe",
  "vcs.control": "Source control",
  "vcs.repository": "Repository",
  "vcs.provider": "Provider",
  "vcs.detect": "Detect provider",
  "vcs.origin": "Origin",
  "vcs.url": "Repository URL",
  "vcs.connect": "Connect",
  "vcs.active": "Active repository",
  "vcs.temporary": "Connections and links last until the server stops.",
  "vcs.pulls": "Pull requests",
  "vcs.refresh": "Refresh",
  "vcs.name": "Title",
  "vcs.head": "Source branch",
  "vcs.base": "Target branch",
  "vcs.create": "Create PR",
  "vcs.review": "Review and merge",
  "vcs.number": "PR number",
  "vcs.inspect": "Inspect PR",
  "vcs.decision": "Review decision",
  "vcs.comment": "Comment",
  "vcs.approve": "Approve",
  "vcs.request_changes": "Request changes",
  "vcs.message": "Review message",
  "vcs.submit": "Submit review",
  "vcs.strategy": "Merge strategy",
  "vcs.merge": "merge",
  "vcs.squash": "squash",
  "vcs.rebase": "rebase",
  "vcs.mergePr": "Merge PR",
  "vcs.actions": "Actions & pipelines",
  "vcs.gateway": "Origin requires an Actions gateway configured on the server.",
  "vcs.workflow": "Workflow file or custom pipeline",
  "vcs.branch": "Branch",
  "vcs.run": "Run",
  "vcs.links": "Workspace links",
  "vcs.product": "Product",
  "vcs.workspace": "Workspace",
  "vcs.https": "HTTPS workspace URL",
  "vcs.link": "Link workspace",
  "signup.email": "Email",
  "signup.password": "Password",
  "signup.minimum": "At least 12 characters",
  "signup.token": "Owner key or invitation token",
  "signup.login": "Sign in",
  "signup.signup": "Create account",
  "signup.forgot": "Forgot password?",
  "signup.code": "Invite code",
  "signup.need": "Need an invite? Request waitlist access",
  "signup.name": "Name",
  "signup.send": "Join the waitlist",
  "signup.site": "Request access on blasto.dev",
  "signup.sent": "Your request is pending.",
  "signup.INVITE_REQUIRED": "Invite code required.",
  "signup.INVITE_INVALID": "Invalid invite code.",
  "signup.INVITE_REVOKED": "Invite code revoked.",
  "signup.INVITE_EXPIRED": "Invite code expired.",
  "signup.INVITE_EXHAUSTED": "Invite code exhausted.",
  "signup.INVITE_SERVICE_UNAVAILABLE": "Invite service unavailable. Try again later.",
  "signup.RATE_LIMITED": "Too many attempts. Try again later.",
  "signup.ADMIN_UNAVAILABLE": "Service unavailable. Try again later.",
  "signup.Invalid input": "Invalid input",
  "signup.failed": "Check your account details and try again.",
  "idea.created": "Blasto Vibe project created",
  "idea.brief": "Starter brief",
  "idea.spec": "Blasto Vibe spec",
  "idea.download": "Download project JSON",
  "idea.direction": "Choose a direction",
  "idea.first": "First release",
  "idea.fit": "Why it fits",
  "idea.feedback": "Feedback",
  "idea.change": "What would you change?",
  "idea.refine": "Refine idea",
  "idea.planIdea": "Plan this idea",
  "idea.create": "Create Blasto Vibe Project",
  "idea.progress": "{count} of {total} topics covered",
  "idea.ready": "Ready to explore your ideas?",
  "idea.using": "Using saved context",
  "idea.continue": "Continue \u2192",
  "idea.generate": "Generate ideas",
  "idea.choose": "Choose an option or type an answer.",
  "idea.entry": "Context",
  "idea.save": "Save",
  "idea.unpin": "Unpin",
  "idea.pin": "Pin",
  "idea.forget": "Forget",
  "idea.recommended": "Recommended",
  "idea.option": "Choose an option\u2026",
  "idea.details": "Share a few details\u2026",
  "idea.custom": "Custom answer (optional)",
  "idea.project": "New project",
  "idea.applied": "Decisions applied",
  "idea.draft": "Draft saved",
  "idea.sheet": "Blasto Vibe \xB7 Planning Worksheet",
  "idea.sections": "Worksheet sections",
  "idea.notes": "Notes (optional)",
  "idea.review": "Review the suggested answers before submitting.",
  "idea.saveDraft": "Save draft",
  "idea.export": "Export Markdown",
  "idea.apply": "Submit & Apply Decisions",
  "idea.answered": "{count} of {total} answered",
  "idea.unsaved": "Unsaved changes",
  "idea.failure": "Blasto Vibe is unavailable.",
  "vcs.working": "Working\u2026",
  "vcs.empty": "No entries",
  "vcs.inspectAction": "Inspect",
  "vcs.cancel": "Cancel",
  "vcs.confirmCancel": "Cancel run {id}?",
  "vcs.cancelledRequest": "Cancellation requested",
  "vcs.unknown": "Mergeability unknown",
  "vcs.mergeable": "Mergeable",
  "vcs.blocked": "Blocked",
  "vcs.reviewer": "Reviewer",
  "vcs.created": "Created #{id}",
  "vcs.confirmMerge": "{strategy} {repo} #{id} into {base}?",
  "vcs.merged": "Merged",
  "vcs.unconfirmed": "Merge not confirmed. Check provider status.",
  "vcs.requested": "Run requested",
  "vcs.failure": "failure",
  "idea.background": "Background",
  "idea.interest": "Interest",
  "idea.preference": "Preference",
  "idea.convention": "Convention",
  "idea.project_learning": "Project learning",
  "idea.goal": "Goal",
  "idea.interests": "Interests",
  "idea.skills": "Skills",
  "idea.target_users": "Target users",
  "idea.goals": "Goals",
  "idea.constraints": "Constraints",
  "idea.question.interests": "What subjects or activities do you keep coming back to?",
  "idea.question.background": "What field or community do you know from the inside?",
  "idea.question.skills": "What skills, tools or experience can you build on?",
  "idea.question.target_users": "Who would benefit most from this project?",
  "idea.question.goals": "What would make this worth building, financially or otherwise?",
  "idea.question.constraints": "What time, platform or budget limits should shape the first release?",
  "idea.audienceTopic": "Who would you like to help with {topic}?",
  "idea.section.direction": "Audience and outcome",
  "idea.section.scope": "First release",
  "idea.section.validation": "Pilot and feedback",
  "idea.question.audience": "Who should try it first?",
  "idea.question.outcome": "What would count as success?",
  "idea.question.features": "Which features belong in the first release?",
  "idea.question.platform": "Where will it run?",
  "idea.question.timeline": "What limits should shape the pilot?",
  "idea.question.experiment": "What will you test first?",
  "idea.summary": "Plan the first release of {topic}.",
  "idea.default": "Watch one participant complete the main task without help.",
  "idea.choice.Urban gardening": "Urban gardening",
  "idea.choice.Music production": "Music production",
  "idea.choice.Personal finance": "Personal finance",
  "idea.choice.Fitness": "Fitness",
  "idea.choice.Local travel": "Local travel",
  "idea.choice.Teaching": "Teaching",
  "idea.choice.Healthcare": "Healthcare",
  "idea.choice.Small business": "Small business",
  "idea.choice.Community organizing": "Community organizing",
  "idea.choice.Design": "Design",
  "idea.choice.UX research": "UX research",
  "idea.choice.No-code tools": "No-code tools",
  "idea.choice.Beginners": "Beginners",
  "idea.choice.Students": "Students",
  "idea.choice.Independent creators": "Independent creators",
  "idea.choice.Small teams": "Small teams",
  "idea.choice.Local families": "Local families",
  "idea.choice.Validate demand": "Validate demand",
  "idea.choice.Build a portfolio": "Build a portfolio",
  "idea.choice.Earn subscription income": "Earn subscription income",
  "idea.choice.Save time each week": "Save time each week",
  "idea.choice.Two weekends": "Two weekends",
  "idea.choice.No paid services": "No paid services",
  "idea.choice.Web only": "Web only",
  "idea.choice.iOS only": "iOS only",
  "idea.choice.Android only": "Android only",
  "idea.choice.Offline first": "Offline first",
  "idea.choice.Five early adopters": "Five early adopters",
  "idea.choice.One pilot team": "One pilot team",
  "idea.choice.Existing customers": "Existing customers",
  "idea.choice.Three repeat users": "Three repeat users",
  "idea.choice.One paid pilot": "One paid pilot",
  "idea.choice.An hour saved each week": "An hour saved each week",
  "idea.choice.Guided walkthrough": "Guided walkthrough",
  "idea.choice.Feedback form": "Feedback form",
  "idea.choice.Progress summary": "Progress summary",
  "idea.choice.Mobile": "Mobile",
  "idea.choice.Desktop": "Desktop",
  "idea.choice.One month": "One month",
  "idea.choice.Free tools only": "Free tools only",
  "vcs.open": "open",
  "vcs.closed": "closed",
  "vcs.approved": "approved",
  "vcs.commented": "commented",
  "vcs.changes_requested": "changes requested",
  "vcs.pending": "pending",
  "vcs.queued": "queued",
  "vcs.in_progress": "in progress",
  "vcs.completed": "completed",
  "vcs.failed": "failed",
  "vcs.success": "success",
  "vcs.cancelled": "cancelled",
  "vcs.declined": "declined",
  "vcs.running": "running",
  "vcs.stopped": "stopped",
  "health.heading": "System Health & Recovery",
  "health.settings": "Settings",
  "health.schema": "Schema version",
  "health.migration": "Migration status",
  "health.mode": "Safe mode",
  "health.watch": "Crash watchdog",
  "health.run": "Run migrations",
  "health.snapshots": "Recovery snapshots",
  "health.create": "Create Snapshot",
  "health.warning": "Rollback replaces current state with the selected snapshot. Save a snapshot first to keep current changes.",
  "health.unknown": "Unknown",
  "health.on": "On",
  "health.off": "Off",
  "health.rate": "{{count}} / {{limit}} per minute",
  "health.recovery": "Recovery",
  "health.empty": "No snapshots yet",
  "health.failed": "Verification failed",
  "health.good": "Last known good",
  "health.rollback": "Rollback",
  "health.saved": "Changes saved.",
  "health.invalid": "Invalid",
  "health.unsupported": "Unsupported",
  "health.interrupted": "Interrupted",
  "health.current": "Current",
  "health.pending": "Pending",
  "health.ready": "Ready",
  "health.rolled_back": "Rolled back",
  "health.rollback_unavailable": "Rollback unavailable",
  "health.invalid_journal": "Invalid journal",
  "health.migration_failed": "Migration failed",
  "health.startup_failed": "Startup failed",
  "health.crash_loop": "Crash loop",
  "health.error": "Operation failed. Check system health and snapshot integrity.",
  "health.busy": "Migration in progress",
  title: "Blasto Vibe",
  language: "Language",
  en: "English",
  es: "Espa\xF1ol",
  sample: "Sample",
  revision: "{{app}} \xB7 Revision {{revision}}",
  mode: "Blasto Vibe offline sample",
  reviewed: "Reviewed {{when}}",
  failure: "Could not load the sample.",
  invalid: "Check the offline sample and its revision.",
  invalidPick: "Use a listed flow, model and voice model.",
  expires: "Expires {{when}}",
  graceEnds: "Grace ends {{when}}",
  usage: "Use steakhouse, steakhouse@2, steakhouse@3, steakhouse@4 or shop with optional develop, build or deploy. Check the saved samples. Then optionally --flow chat, code or voice, and --model or --voice-model with auto or an ID from the README.",
  shop: "Shop",
  develop: "Develop",
  build: "Build",
  deploy: "Deploy",
  connected: "Connected",
  recommended: "Recommended",
  disconnected: "Disconnected",
  "steakhouse.develop": "Menu preview",
  "steakhouse.deploy": "Restaurant site",
  "shop.develop": "Catalog",
  "shop.deploy": "Shop page",
  mobile: "Mobile build",
  account: "Does this app already have a {{service}} account it can use for builds?",
  "help.open": "Help & Docs",
  "help.docs": "Docs",
  "help.assistant": "Help Assistant",
  "help.close": "Close",
  "help.search": "Search the guides",
  "help.all": "All categories",
  "help.empty": "No matching guides. Try fewer words.",
  "help.question": "Ask about Blasto Vibe",
  "help.send": "Send",
  "help.clear": "Clear chat",
  "help.waiting": "Looking through the guides\u2026",
  "help.intro": "Ask how to use Blasto Vibe. Open a source below an answer to read the full guide. Keep passwords and tokens out of chat.",
  "help.signin": "Sign in to Blasto Vibe to open Help.",
  "help.error": "Couldn\u2019t load help. Please try again.",
  "help.invalid": "Send 1 to 24 messages of up to 4,000 characters each. End with your question.",
  "help.fallback": "AI is unavailable. Check your Blasto Core connection and personal AI settings. Here are excerpts from the built-in guides.",
  "help.start.title": "Getting started with Blasto Vibe",
  "help.start.category": "First steps",
  "help.start.summary": "Create a project in your workspace or start with the Idea Generator.",
  "help.start.body": "In your workspace, enter a name under Projects and choose Create. Open the project and record the goal, the intended users and one result you can check. Use a subproject for work that needs its own scope.\n\nIf you need a starting point, open the Idea Generator. Describe a problem, review the suggestions and refine one idea. Promote it to a project when you can explain what the first version should do.",
  "help.start.keywords": "workspaces, projects, ideas, generator, create, start",
  "help.core.title": "Connect to Blasto Core and set up personal AI",
  "help.core.category": "Setup",
  "help.core.summary": "Use your own AI provider and model for help.",
  "help.core.body": "Verify your email in Blasto Vibe. Sign in to Blasto Core with your own account. Configure your AI provider, credentials and model there. Ask the workspace administrator to link your Blasto Vibe account to your personal Core token on the server. Never paste a token into chat.\n\nOpen Help Assistant and ask a question. Blasto Vibe sends the conversation and relevant guides to Blasto Core. If the connection or model is unavailable, you can still read the cited guides.",
  "help.core.keywords": "connection, provider, settings, model, token, per-user, ai",
  "help.planning.title": "Worksheets, context and project collaboration",
  "help.planning.category": "Planning",
  "help.planning.summary": "Record decisions and share a project with the right people.",
  "help.planning.body": "Open a Planning Worksheet and jump to each unfinished section. Review the suggested choices, add notes for exceptions and check progress before applying your decisions.\n\nReview learned context before syncing. Pin conventions you want to keep, edit inaccurate entries and forget obsolete ones.\n\nProjects are private by default. Under Project sharing, enter the recipient, choose the least access they need and save the share. Use Activity to post updates and filter marked milestones.",
  "help.planning.keywords": "worksheet, context, share, roles, sharing, milestones, sync",
  "help.git.title": "Version control (Git / VCS) and code handoffs",
  "help.git.category": "Development",
  "help.git.summary": "Prepare a branch for review and check whether it can merge.",
  "help.git.body": "Select the repository and branch in version control. For a code handoff, include the branch, the change, how to verify it and any unresolved questions in the pull request.\n\nReview the diff and pipeline results. Resolve conflicts and failed checks before merging. Confirm the target branch and merge method. The server rechecks permissions, open status, checks and mergeability.",
  "help.git.keywords": "git, vcs, github, bitbucket, merge, pipeline, branch, pull request",
  "help.apps.title": "Blasto Vibe Mobile and Desktop",
  "help.apps.category": "Apps",
  "help.apps.summary": "Access the same service from your phone or computer.",
  "help.apps.body": "In Blasto Vibe Mobile, use the server address supplied by your administrator and sign in with your workspace account. Check the mobile pairing step in setup. A phone needs a reachable address because localhost points to the phone itself.\n\nIn Blasto Vibe Desktop, check the server and account before opening a project. Use Help & Docs to read this release\u2019s guides. Help chat history stays in the current session on this device.",
  "help.apps.keywords": "mobile, desktop, phone, pairing, apps, electron",
  "help.support.title": "Troubleshooting and support",
  "help.support.category": "Support",
  "help.support.summary": "Diagnose access, connection and missing project issues.",
  "help.support.body": "Check the server address and network, then sign in again. If a project is missing, check the workspace and Shared with me. Ask the owner to verify your role before creating a duplicate.\n\nIf the problem persists, send your administrator the app version shown in Docs, the platform, steps to reproduce and the exact error. Remove personal information, credentials and private code from screenshots.",
  "help.support.keywords": "error, failed, login, missing, support, troubleshoot",
  "trust.title": "Trust & Guardrails",
  "trust.close": "Close",
  "trust.invalid_request": "Check the action details and try again.",
  "trust.unauthorized": "Sign in to manage guardrails.",
  "trust.forbidden": "Verify your account, Core permissions and multi-factor authentication.",
  "trust.carplay_forbidden": "Use another device for this action.",
  "trust.invalid_lease": "This task has no valid execution lease.",
  "trust.not_found": "This control or record is unavailable.",
  "trust.approval_required": "Approval required",
  "trust.approval_invalid": "The approval or target is no longer valid. Review the action again.",
  "trust.paused": "Execution is paused. Check active stops.",
  "trust.breaker_open": "A circuit breaker is open. Reset all open rules for this bot before resuming.",
  "trust.undo_unavailable": "This action can no longer be undone.",
  "trust.cap_exceeded": "Execution blocked. Check usage limits and provider bounds.",
  "trust.unavailable": "Blasto Core could not confirm the operation. Check the audit log before retrying.",
  "trust.cancelled": "Action cancelled",
  "trust.run": "Approve and run",
  "trust.deny": "Deny",
  "trust.approve": "Approve",
  "trust.approvals": "Pending approvals",
  "trust.read": "Read",
  "trust.write_reversible": "Reversible write",
  "trust.high_risk": "High risk",
  "trust.none": "No matching entries",
  "trust.kill": "Emergency controls",
  "trust.scope": "Scope",
  "trust.scopeId": "Scope ID",
  "trust.bot": "Bot",
  "trust.botId": "Bot ID (optional)",
  "trust.user": "My account",
  "trust.tenant": "Tenant",
  "trust.global": "Installation",
  "trust.org": "Organization",
  "trust.store": "Store",
  "trust.stop": "Emergency Stop",
  "trust.drained": "Stopped {{jobs}} jobs, cancelled {{approvals}} approvals and revoked {{leases}} leases.",
  "trust.resume": "Resume",
  "trust.reason": "Enter a reason (up to 1,000 characters).",
  "trust.done": "Blasto Core confirmed the change.",
  "trust.breakers": "Circuit breakers and alerts",
  "trust.resetHint": "Reset each open rule, then resume the bot separately. Stopped jobs stay stopped.",
  "trust.reset": "Reset",
  "trust.window": "{{count}} in {{seconds}} s",
  "trust.open": "Open",
  "trust.closed": "Closed",
  "trust.error": "Error",
  "trust.invariant": "Invariant violation",
  "trust.caps": "Usage and hard limits",
  "trust.usage": "Check usage",
  "trust.frozen": "Limit reached. Execution is frozen.",
  "trust.daily": "Daily",
  "trust.monthly": "Monthly",
  "trust.spend_usd": "Spend (USD)",
  "trust.tokens": "Tokens",
  "trust.tool_calls": "Tool calls",
  "trust.outbound_actions": "Outbound actions",
  "trust.dry_run": "Dry run",
  "trust.action": "Action name",
  "trust.payload": "JSON input (optional)",
  "trust.preview": "Preview",
  "trust.allow": "Allowed",
  "trust.audit": "Audit log",
  "trust.query": "Search terms",
  "trust.search": "Search",
  "trust.export": "Export CSV",
  "trust.undo": "Undo",
  "trust.setup": "Blasto Core enforces approvals and limits. Open Trust & Guardrails to review alerts or stop execution."
};

// website/public/vibe/locales/es.json
var es_default = {
  "license.unpaid": "Su licencia est\xE1 suspendida por falta de pago. Sus datos se conservan.",
  "license.denied": "No se pudo verificar su licencia.",
  "license.renew": "Renueve su licencia",
  "idea.title": "Generador de ideas \xB7 Blasto Vibe",
  "idea.context": "Contexto del sistema",
  "idea.offline": "Vista previa sin conexi\xF3n \xB7 Los cambios se perder\xE1n al recargar la p\xE1gina.",
  "idea.workspace": "Espacio de trabajo",
  "idea.ideas": "Generador de ideas",
  "idea.plan": "Hoja de planificaci\xF3n",
  "idea.reset": "Volver a empezar",
  "idea.topic": "Tema del proyecto",
  "idea.example": "Calendario del huerto comunitario",
  "idea.new": "Nueva hoja de planificaci\xF3n",
  "idea.current": "Usar la entrevista actual",
  "idea.loading": "Cargando su entrevista\u2026",
  "idea.close": "Cerrar",
  "idea.auto": "Aprender autom\xE1ticamente al crear proyectos o enviar hojas de planificaci\xF3n",
  "idea.saved": "Los cambios en el contexto guardado se aplican a las entrevistas nuevas.",
  "idea.category": "Categor\xEDa",
  "idea.remember": "\xBFQu\xE9 debe recordar Blasto Vibe?",
  "idea.newContext": "Nuevo contexto",
  "idea.add": "Agregar entrada",
  "vcs.title": "Control de versiones \xB7 Blasto Vibe",
  "vcs.control": "Control de versiones",
  "vcs.repository": "Repositorio",
  "vcs.provider": "Proveedor",
  "vcs.detect": "Detectar proveedor",
  "vcs.origin": "Origen",
  "vcs.url": "URL del repositorio",
  "vcs.connect": "Conectar",
  "vcs.active": "Repositorio activo",
  "vcs.temporary": "Las conexiones y los enlaces se conservan hasta que se detiene el servidor.",
  "vcs.pulls": "Solicitudes de integraci\xF3n",
  "vcs.refresh": "Actualizar",
  "vcs.name": "T\xEDtulo",
  "vcs.head": "Rama de origen",
  "vcs.base": "Rama de destino",
  "vcs.create": "Crear solicitud",
  "vcs.review": "Revisar y fusionar",
  "vcs.number": "N\xFAmero de solicitud",
  "vcs.inspect": "Examinar solicitud",
  "vcs.decision": "Decisi\xF3n de la revisi\xF3n",
  "vcs.comment": "Comentar",
  "vcs.approve": "Aprobar",
  "vcs.request_changes": "Solicitar cambios",
  "vcs.message": "Mensaje de revisi\xF3n",
  "vcs.submit": "Enviar revisi\xF3n",
  "vcs.strategy": "Estrategia de fusi\xF3n",
  "vcs.merge": "Fusionar",
  "vcs.squash": "Combinar en un solo cambio",
  "vcs.rebase": "Reaplicar cambios",
  "vcs.mergePr": "Fusionar solicitud",
  "vcs.actions": "Acciones y flujos de trabajo",
  "vcs.gateway": "El origen requiere una puerta de enlace de acciones configurada en el servidor.",
  "vcs.workflow": "Archivo de flujo de trabajo o proceso personalizado",
  "vcs.branch": "Rama",
  "vcs.run": "Ejecutar",
  "vcs.links": "Enlaces a espacios de trabajo",
  "vcs.product": "Producto",
  "vcs.workspace": "Espacio de trabajo",
  "vcs.https": "URL HTTPS del espacio de trabajo",
  "vcs.link": "Vincular espacio de trabajo",
  "signup.email": "Correo electr\xF3nico",
  "signup.password": "Contrase\xF1a",
  "signup.minimum": "Al menos 12 caracteres",
  "signup.token": "Clave del propietario o token de invitaci\xF3n",
  "signup.login": "Iniciar sesi\xF3n",
  "signup.signup": "Crear cuenta",
  "signup.forgot": "\xBFOlvid\xF3 su contrase\xF1a?",
  "signup.code": "C\xF3digo de invitaci\xF3n",
  "signup.need": "\xBFNecesita una invitaci\xF3n? Solicite acceso a la lista de espera",
  "signup.name": "Nombre",
  "signup.send": "Unirse a la lista de espera",
  "signup.site": "Solicitar acceso en blasto.dev",
  "signup.sent": "Su solicitud est\xE1 pendiente.",
  "signup.INVITE_REQUIRED": "Se requiere un c\xF3digo de invitaci\xF3n.",
  "signup.INVITE_INVALID": "El c\xF3digo de invitaci\xF3n no es v\xE1lido.",
  "signup.INVITE_REVOKED": "Se revoc\xF3 el c\xF3digo de invitaci\xF3n.",
  "signup.INVITE_EXPIRED": "El c\xF3digo de invitaci\xF3n venci\xF3.",
  "signup.INVITE_EXHAUSTED": "Se agotaron los usos del c\xF3digo de invitaci\xF3n.",
  "signup.INVITE_SERVICE_UNAVAILABLE": "El servicio de invitaciones no est\xE1 disponible. Vuelva a intentarlo m\xE1s tarde.",
  "signup.RATE_LIMITED": "Demasiados intentos. Vuelva a intentarlo m\xE1s tarde.",
  "signup.ADMIN_UNAVAILABLE": "Servicio no disponible. Vuelva a intentarlo m\xE1s tarde.",
  "signup.Invalid input": "Datos no v\xE1lidos",
  "signup.failed": "Revise los datos de su cuenta y vuelva a intentarlo.",
  "idea.created": "Proyecto de Blasto Vibe creado",
  "idea.brief": "Resumen inicial",
  "idea.spec": "Especificaci\xF3n de Blasto Vibe",
  "idea.download": "Descargar el proyecto en JSON",
  "idea.direction": "Elija un enfoque",
  "idea.first": "Primera versi\xF3n",
  "idea.fit": "Por qu\xE9 se adapta a sus necesidades",
  "idea.feedback": "Comentarios",
  "idea.change": "\xBFQu\xE9 cambiar\xEDa?",
  "idea.refine": "Perfeccionar la idea",
  "idea.planIdea": "Planificar esta idea",
  "idea.create": "Crear proyecto de Blasto Vibe",
  "idea.progress": "{count} de {total} temas tratados",
  "idea.ready": "\xBFDesea explorar sus ideas?",
  "idea.using": "Con el contexto guardado",
  "idea.continue": "Continuar \u2192",
  "idea.generate": "Generar ideas",
  "idea.choose": "Elija una opci\xF3n o escriba una respuesta.",
  "idea.entry": "Contexto",
  "idea.save": "Guardar",
  "idea.unpin": "Desfijar",
  "idea.pin": "Fijar",
  "idea.forget": "Olvidar",
  "idea.recommended": "Recomendado",
  "idea.option": "Elija una opci\xF3n\u2026",
  "idea.details": "Comparta algunos detalles\u2026",
  "idea.custom": "Respuesta personalizada (opcional)",
  "idea.project": "Proyecto nuevo",
  "idea.applied": "Decisiones aplicadas",
  "idea.draft": "Borrador guardado",
  "idea.sheet": "Blasto Vibe \xB7 Hoja de planificaci\xF3n",
  "idea.sections": "Secciones de la hoja de planificaci\xF3n",
  "idea.notes": "Notas (opcionales)",
  "idea.review": "Revise las respuestas sugeridas antes de enviarlas.",
  "idea.saveDraft": "Guardar borrador",
  "idea.export": "Exportar Markdown",
  "idea.apply": "Enviar y aplicar decisiones",
  "idea.answered": "{count} de {total} respuestas",
  "idea.unsaved": "Cambios sin guardar",
  "idea.failure": "Blasto Vibe no est\xE1 disponible.",
  "vcs.working": "Procesando\u2026",
  "vcs.empty": "Sin entradas",
  "vcs.inspectAction": "Examinar",
  "vcs.cancel": "Cancelar",
  "vcs.confirmCancel": "\xBFDesea cancelar la ejecuci\xF3n {id}?",
  "vcs.cancelledRequest": "Cancelaci\xF3n solicitada",
  "vcs.unknown": "Se desconoce si se puede fusionar",
  "vcs.mergeable": "Se puede fusionar",
  "vcs.blocked": "Bloqueada",
  "vcs.reviewer": "Responsable de la revisi\xF3n",
  "vcs.created": "Solicitud n.\xBA {id} creada",
  "vcs.confirmMerge": "\xBFDesea aplicar la estrategia \xAB{strategy}\xBB a {repo} n.\xBA {id} en {base}?",
  "vcs.merged": "Fusionada",
  "vcs.unconfirmed": "Fusi\xF3n sin confirmar. Consulte el estado del proveedor.",
  "vcs.requested": "Ejecuci\xF3n solicitada",
  "vcs.failure": "Error",
  "idea.background": "Experiencia",
  "idea.interest": "Inter\xE9s",
  "idea.preference": "Preferencia",
  "idea.convention": "Convenci\xF3n",
  "idea.project_learning": "Aprendizaje del proyecto",
  "idea.goal": "Objetivo",
  "idea.interests": "Intereses",
  "idea.skills": "Habilidades",
  "idea.target_users": "P\xFAblico objetivo",
  "idea.goals": "Objetivos",
  "idea.constraints": "Limitaciones",
  "idea.question.interests": "\xBFQu\xE9 temas o actividades le interesan de forma recurrente?",
  "idea.question.background": "\xBFQu\xE9 sector o comunidad conoce de primera mano?",
  "idea.question.skills": "\xBFQu\xE9 habilidades, herramientas o experiencia puede aprovechar?",
  "idea.question.target_users": "\xBFQui\xE9n se beneficiar\xEDa m\xE1s de este proyecto?",
  "idea.question.goals": "\xBFQu\xE9 beneficios econ\xF3micos o de otro tipo justificar\xEDan este proyecto?",
  "idea.question.constraints": "\xBFQu\xE9 l\xEDmites de tiempo, plataforma o presupuesto debe respetar la primera versi\xF3n?",
  "idea.audienceTopic": "\xBFA qui\xE9n le gustar\xEDa ayudar con {topic}?",
  "idea.section.direction": "P\xFAblico y resultado",
  "idea.section.scope": "Primera versi\xF3n",
  "idea.section.validation": "Prueba piloto y comentarios",
  "idea.question.audience": "\xBFQui\xE9n deber\xEDa probarlo primero?",
  "idea.question.outcome": "\xBFQu\xE9 resultado considerar\xEDa un \xE9xito?",
  "idea.question.features": "\xBFQu\xE9 funciones debe incluir la primera versi\xF3n?",
  "idea.question.platform": "\xBFD\xF3nde se ejecutar\xE1?",
  "idea.question.timeline": "\xBFQu\xE9 l\xEDmites debe respetar la prueba piloto?",
  "idea.question.experiment": "\xBFQu\xE9 probar\xE1 primero?",
  "idea.summary": "Planifique la primera versi\xF3n de {topic}.",
  "idea.default": "Observe c\xF3mo una persona completa la tarea principal sin ayuda.",
  "idea.choice.Urban gardening": "Horticultura urbana",
  "idea.choice.Music production": "Producci\xF3n musical",
  "idea.choice.Personal finance": "Finanzas personales",
  "idea.choice.Fitness": "Actividad f\xEDsica",
  "idea.choice.Local travel": "Turismo local",
  "idea.choice.Teaching": "Docencia",
  "idea.choice.Healthcare": "Atenci\xF3n m\xE9dica",
  "idea.choice.Small business": "Peque\xF1as empresas",
  "idea.choice.Community organizing": "Organizaci\xF3n comunitaria",
  "idea.choice.Design": "Dise\xF1o",
  "idea.choice.UX research": "Investigaci\xF3n de experiencia de usuario",
  "idea.choice.No-code tools": "Herramientas sin c\xF3digo",
  "idea.choice.Beginners": "Principiantes",
  "idea.choice.Students": "Estudiantes",
  "idea.choice.Independent creators": "Creadores independientes",
  "idea.choice.Small teams": "Equipos peque\xF1os",
  "idea.choice.Local families": "Familias locales",
  "idea.choice.Validate demand": "Validar la demanda",
  "idea.choice.Build a portfolio": "Crear un portafolio",
  "idea.choice.Earn subscription income": "Obtener ingresos por suscripciones",
  "idea.choice.Save time each week": "Ahorrar tiempo cada semana",
  "idea.choice.Two weekends": "Dos fines de semana",
  "idea.choice.No paid services": "Sin servicios de pago",
  "idea.choice.Web only": "Solo web",
  "idea.choice.iOS only": "Solo iOS",
  "idea.choice.Android only": "Solo Android",
  "idea.choice.Offline first": "Prioridad al uso sin conexi\xF3n",
  "idea.choice.Five early adopters": "Cinco usuarios iniciales",
  "idea.choice.One pilot team": "Un equipo piloto",
  "idea.choice.Existing customers": "Clientes actuales",
  "idea.choice.Three repeat users": "Tres usuarios recurrentes",
  "idea.choice.One paid pilot": "Una prueba piloto de pago",
  "idea.choice.An hour saved each week": "Una hora de ahorro semanal",
  "idea.choice.Guided walkthrough": "Recorrido guiado",
  "idea.choice.Feedback form": "Formulario de comentarios",
  "idea.choice.Progress summary": "Resumen de progreso",
  "idea.choice.Mobile": "M\xF3vil",
  "idea.choice.Desktop": "Escritorio",
  "idea.choice.One month": "Un mes",
  "idea.choice.Free tools only": "Solo herramientas gratuitas",
  "vcs.open": "Abierta",
  "vcs.closed": "Cerrada",
  "vcs.approved": "Aprobada",
  "vcs.commented": "Comentario",
  "vcs.changes_requested": "Cambios solicitados",
  "vcs.pending": "Pendiente",
  "vcs.queued": "En cola",
  "vcs.in_progress": "En curso",
  "vcs.completed": "Finalizada",
  "vcs.failed": "Fallida",
  "vcs.success": "Correcta",
  "vcs.cancelled": "Cancelada",
  "vcs.declined": "Rechazada",
  "vcs.running": "En curso",
  "vcs.stopped": "Detenida",
  "health.heading": "Estado del sistema y recuperaci\xF3n",
  "health.settings": "Configuraci\xF3n",
  "health.schema": "Versi\xF3n del esquema",
  "health.migration": "Estado de la migraci\xF3n",
  "health.mode": "Modo seguro",
  "health.watch": "Monitor de fallos",
  "health.run": "Ejecutar migraciones",
  "health.snapshots": "Instant\xE1neas de recuperaci\xF3n",
  "health.create": "Crear instant\xE1nea",
  "health.warning": "La restauraci\xF3n reemplaza el estado actual con la instant\xE1nea seleccionada. Guarde una instant\xE1nea antes para conservar los cambios actuales.",
  "health.unknown": "Desconocido",
  "health.on": "Activado",
  "health.off": "Desactivado",
  "health.rate": "{{count}} / {{limit}} por minuto",
  "health.recovery": "Recuperaci\xF3n",
  "health.empty": "A\xFAn no hay instant\xE1neas",
  "health.failed": "Error de verificaci\xF3n",
  "health.good": "\xDAltima versi\xF3n estable",
  "health.rollback": "Restaurar",
  "health.saved": "Cambios guardados.",
  "health.invalid": "No v\xE1lido",
  "health.unsupported": "No compatible",
  "health.interrupted": "Interrumpida",
  "health.current": "Al d\xEDa",
  "health.pending": "Pendiente",
  "health.ready": "Lista",
  "health.rolled_back": "Restauraci\xF3n completada",
  "health.rollback_unavailable": "Restauraci\xF3n no disponible",
  "health.invalid_journal": "Registro no v\xE1lido",
  "health.migration_failed": "Error de migraci\xF3n",
  "health.startup_failed": "Error de inicio",
  "health.crash_loop": "Fallos repetidos",
  "health.error": "La operaci\xF3n fall\xF3. Compruebe el estado del sistema y la integridad de las instant\xE1neas.",
  "health.busy": "Migraci\xF3n en curso",
  title: "Blasto Vibe",
  language: "Idioma",
  en: "English",
  es: "Espa\xF1ol",
  sample: "Ejemplo",
  revision: "{{app}} \xB7 Revisi\xF3n {{revision}}",
  mode: "Ejemplo sin conexi\xF3n de Blasto Vibe",
  reviewed: "Revisado el {{when}}",
  failure: "No se pudo cargar el ejemplo.",
  invalid: "Compruebe el ejemplo sin conexi\xF3n y su revisi\xF3n.",
  invalidPick: "Use un flujo, un modelo y un modelo de voz de la lista.",
  expires: "Caduca el {{when}}",
  graceEnds: "El per\xEDodo de gracia termina el {{when}}",
  usage: "Use steakhouse, steakhouse@2, steakhouse@3, steakhouse@4 o shop con la etapa opcional develop, build o deploy. Compruebe los ejemplos guardados. Despu\xE9s puede a\xF1adir --flow chat, code o voice y --model o --voice-model con auto o un identificador del README.",
  shop: "Tienda",
  develop: "Desarrollo",
  build: "Compilaci\xF3n",
  deploy: "Despliegue",
  connected: "Conectado",
  recommended: "Recomendado",
  disconnected: "Desconectado",
  "steakhouse.develop": "Vista previa del men\xFA",
  "steakhouse.deploy": "Sitio del restaurante",
  "shop.develop": "Cat\xE1logo",
  "shop.deploy": "P\xE1gina de la tienda",
  mobile: "Compilaci\xF3n m\xF3vil",
  account: "\xBFYa tiene esta aplicaci\xF3n una cuenta de {{service}} que pueda usar para las compilaciones?",
  "help.open": "Ayuda y Docs",
  "help.docs": "Docs",
  "help.assistant": "Asistente de ayuda",
  "help.close": "Cerrar",
  "help.search": "Buscar en las gu\xEDas",
  "help.all": "Todas las categor\xEDas",
  "help.empty": "No hay gu\xEDas que coincidan. Pruebe con menos palabras.",
  "help.question": "Pregunte sobre Blasto Vibe",
  "help.send": "Enviar",
  "help.clear": "Borrar chat",
  "help.waiting": "Consultando las gu\xEDas\u2026",
  "help.intro": "Pregunte c\xF3mo usar Blasto Vibe. Abra una fuente debajo de la respuesta para leer la gu\xEDa completa. Evite incluir contrase\xF1as y tokens en el chat.",
  "help.signin": "Inicie sesi\xF3n en Blasto Vibe para abrir la ayuda.",
  "help.error": "No se pudo cargar la ayuda. Vuelva a intentarlo.",
  "help.invalid": "Env\xEDe de 1 a 24 mensajes de hasta 4000 caracteres cada uno. Termine con su pregunta.",
  "help.fallback": "La IA no est\xE1 disponible. Compruebe la conexi\xF3n con Blasto Core y su configuraci\xF3n personal de IA. Aqu\xED tiene fragmentos de las gu\xEDas integradas.",
  "help.start.title": "Primeros pasos con Blasto Vibe",
  "help.start.category": "Inicio",
  "help.start.summary": "Cree un proyecto en su espacio de trabajo o comience con el generador de ideas.",
  "help.start.body": "En su espacio de trabajo, escriba un nombre en Proyectos y seleccione Crear. Abra el proyecto y anote el objetivo, a qui\xE9n va dirigido y un resultado que pueda comprobar. Use un subproyecto para tareas con un alcance propio.\n\nSi necesita inspiraci\xF3n, abra el generador de ideas. Describa un problema, revise las sugerencias y mejore una idea. Convi\xE9rtala en proyecto cuando pueda explicar qu\xE9 debe hacer la primera versi\xF3n.",
  "help.start.keywords": "espacios, proyectos, ideas, generador, crear, empezar",
  "help.core.title": "Conectar con Blasto Core y configurar la IA personal",
  "help.core.category": "Configuraci\xF3n",
  "help.core.summary": "Use su propio proveedor y modelo de IA para recibir ayuda.",
  "help.core.body": "Verifique su correo en Blasto Vibe. Inicie sesi\xF3n en Blasto Core con su cuenta. Configure all\xED el proveedor de IA, las credenciales y el modelo. Pida a quien administra el espacio de trabajo que vincule su cuenta de Blasto Vibe con su token personal de Core en el servidor. Nunca pegue un token en el chat.\n\nAbra el asistente de ayuda y haga una pregunta. Blasto Vibe env\xEDa la conversaci\xF3n y las gu\xEDas pertinentes a Blasto Core. Si falla la conexi\xF3n o el modelo, puede seguir leyendo las gu\xEDas citadas.",
  "help.core.keywords": "conexi\xF3n, proveedor, ajustes, modelo, token, usuario, ia",
  "help.planning.title": "Hojas de trabajo, contexto y colaboraci\xF3n en proyectos",
  "help.planning.category": "Planificaci\xF3n",
  "help.planning.summary": "Registre decisiones y comparta el proyecto con las personas adecuadas.",
  "help.planning.body": "Abra una hoja de planificaci\xF3n y vaya a cada secci\xF3n pendiente. Revise las opciones sugeridas, anote las excepciones y compruebe el progreso antes de aplicar sus decisiones.\n\nRevise el contexto aprendido antes de sincronizarlo. Fije las convenciones que quiera conservar, edite las entradas incorrectas y olvide las obsoletas.\n\nLos proyectos son privados de forma predeterminada. Para compartir un proyecto, indique el destinatario, elija el permiso m\xEDnimo necesario y guarde el cambio. En Actividad puede publicar novedades y filtrar los hitos marcados.",
  "help.planning.keywords": "hoja, contexto, compartir, roles, permisos, hitos, sincronizar",
  "help.git.title": "Control de versiones (Git / VCS) y entrega de c\xF3digo",
  "help.git.category": "Desarrollo",
  "help.git.summary": "Prepare una rama para revisi\xF3n y compruebe si se puede fusionar.",
  "help.git.body": "Seleccione el repositorio y la rama en el control de versiones. Para entregar el c\xF3digo, incluya en la solicitud de cambios la rama, el cambio, c\xF3mo verificarlo y las dudas pendientes.\n\nRevise las diferencias y los resultados de la integraci\xF3n continua. Resuelva los conflictos y las comprobaciones fallidas antes de fusionar. Confirme la rama de destino y el m\xE9todo de fusi\xF3n. El servidor vuelve a verificar los permisos, el estado abierto, las comprobaciones y la posibilidad de fusi\xF3n.",
  "help.git.keywords": "git, vcs, github, bitbucket, fusionar, integraci\xF3n, rama, pull request",
  "help.apps.title": "Blasto Vibe Mobile y Desktop",
  "help.apps.category": "Aplicaciones",
  "help.apps.summary": "Acceda al mismo servicio desde el tel\xE9fono o el ordenador.",
  "help.apps.body": "En Blasto Vibe Mobile, use la direcci\xF3n del servidor que le facilite el administrador e inicie sesi\xF3n con su cuenta del espacio de trabajo. Compruebe el paso de vinculaci\xF3n m\xF3vil en la configuraci\xF3n. El tel\xE9fono necesita una direcci\xF3n accesible porque localhost apunta al propio tel\xE9fono.\n\nEn Blasto Vibe Desktop, revise el servidor y la cuenta antes de abrir un proyecto. En Ayuda y Docs puede leer las gu\xEDas de esta versi\xF3n. El historial de ayuda se guarda en la sesi\xF3n actual de este dispositivo.",
  "help.apps.keywords": "m\xF3vil, escritorio, tel\xE9fono, vinculaci\xF3n, aplicaciones, electron",
  "help.support.title": "Soluci\xF3n de problemas y soporte",
  "help.support.category": "Soporte",
  "help.support.summary": "Diagnostique fallos de acceso, conexi\xF3n y proyectos ausentes.",
  "help.support.body": "Compruebe la direcci\xF3n del servidor y la red y vuelva a iniciar sesi\xF3n. Si falta un proyecto, revise el espacio de trabajo y la secci\xF3n Compartidos conmigo. Pida al propietario que compruebe su rol antes de crear un duplicado.\n\nSi el problema persiste, env\xEDe al administrador la versi\xF3n que aparece en Docs, la plataforma, los pasos para reproducirlo y el error exacto. Elimine los datos personales, las credenciales y el c\xF3digo privado de las capturas.",
  "help.support.keywords": "error, fallo, acceso, falta, soporte, problemas",
  "trust.title": "Confianza y controles",
  "trust.close": "Cerrar",
  "trust.invalid_request": "Revise los datos de la acci\xF3n y vuelva a intentarlo.",
  "trust.unauthorized": "Inicie sesi\xF3n para administrar los controles.",
  "trust.forbidden": "Verifique su cuenta, sus permisos en Blasto Core y la autenticaci\xF3n multifactor.",
  "trust.carplay_forbidden": "Utilice otro dispositivo para esta acci\xF3n.",
  "trust.invalid_lease": "Esta tarea no tiene un permiso temporal de ejecuci\xF3n v\xE1lido.",
  "trust.not_found": "Este control o registro no est\xE1 disponible.",
  "trust.approval_required": "Se requiere aprobaci\xF3n",
  "trust.approval_invalid": "La aprobaci\xF3n o el destino ya no es v\xE1lido. Revise la acci\xF3n de nuevo.",
  "trust.paused": "La ejecuci\xF3n est\xE1 en pausa. Revise las detenciones activas.",
  "trust.breaker_open": "Hay un interruptor abierto. Restablezca todas las reglas abiertas de este bot antes de reanudar la ejecuci\xF3n.",
  "trust.undo_unavailable": "Ya no se puede deshacer esta acci\xF3n.",
  "trust.cap_exceeded": "Ejecuci\xF3n bloqueada. Revise los l\xEDmites de uso y los del proveedor.",
  "trust.unavailable": "Blasto Core no pudo confirmar la operaci\xF3n. Revise el registro de auditor\xEDa antes de volver a intentarlo.",
  "trust.cancelled": "Acci\xF3n cancelada",
  "trust.run": "Aprobar y ejecutar",
  "trust.deny": "Denegar",
  "trust.approve": "Aprobar",
  "trust.approvals": "Aprobaciones pendientes",
  "trust.read": "Lectura",
  "trust.write_reversible": "Escritura reversible",
  "trust.high_risk": "Riesgo alto",
  "trust.none": "No hay registros coincidentes",
  "trust.kill": "Controles de emergencia",
  "trust.scope": "\xC1mbito",
  "trust.scopeId": "ID del \xE1mbito",
  "trust.bot": "Bot",
  "trust.botId": "ID del bot (opcional)",
  "trust.user": "Mi cuenta",
  "trust.tenant": "Inquilino",
  "trust.global": "Instalaci\xF3n",
  "trust.org": "Organizaci\xF3n",
  "trust.store": "Tienda",
  "trust.stop": "Detenci\xF3n de emergencia",
  "trust.drained": "Se detuvieron {{jobs}} trabajos, se cancelaron {{approvals}} aprobaciones y se revocaron {{leases}} permisos temporales.",
  "trust.resume": "Reanudar",
  "trust.reason": "Indique un motivo (hasta 1000 caracteres).",
  "trust.done": "Blasto Core confirm\xF3 el cambio.",
  "trust.breakers": "Interruptores autom\xE1ticos y alertas",
  "trust.resetHint": "Restablezca cada regla abierta y luego reanude el bot por separado. Los trabajos detenidos no se reanudan.",
  "trust.reset": "Restablecer",
  "trust.window": "{{count}} en {{seconds}} s",
  "trust.open": "Abierto",
  "trust.closed": "Cerrado",
  "trust.error": "Error",
  "trust.invariant": "Incumplimiento de una regla",
  "trust.caps": "Uso y l\xEDmites estrictos",
  "trust.usage": "Consultar uso",
  "trust.frozen": "Se alcanz\xF3 el l\xEDmite. La ejecuci\xF3n est\xE1 bloqueada.",
  "trust.daily": "Diario",
  "trust.monthly": "Mensual",
  "trust.spend_usd": "Gasto (USD)",
  "trust.tokens": "Tokens",
  "trust.tool_calls": "Llamadas a herramientas",
  "trust.outbound_actions": "Acciones salientes",
  "trust.dry_run": "Simulaci\xF3n",
  "trust.action": "Nombre de la acci\xF3n",
  "trust.payload": "Datos JSON (opcionales)",
  "trust.preview": "Vista previa",
  "trust.allow": "Permitida",
  "trust.audit": "Registro de auditor\xEDa",
  "trust.query": "T\xE9rminos de b\xFAsqueda",
  "trust.search": "Buscar",
  "trust.export": "Exportar CSV",
  "trust.undo": "Deshacer",
  "trust.setup": "Blasto Core controla las aprobaciones y los l\xEDmites. Abra Confianza y controles para revisar las alertas o detener la ejecuci\xF3n."
};

// website/public/vibe/languages.mjs
var SUPPORTED_LANGUAGES = ["en", "es"];
var DEFAULT_LANGUAGE = "en";
function normalizeLanguage(tag) {
  if (typeof tag !== "string") return null;
  const primary = tag.trim().toLowerCase().split("-")[0];
  return SUPPORTED_LANGUAGES.includes(primary) ? primary : null;
}
function languageFromAcceptLanguage(header = "") {
  let best = null;
  let weight = 0;
  for (const entry of (header ?? "").split(",")) {
    const [tag, ...params] = entry.split(";");
    const language = normalizeLanguage(tag);
    const quality = params.find((p) => /^\s*q\s*=/i.test(p));
    const q = quality ? Number(quality.slice(quality.indexOf("=") + 1)) : 1;
    if (language && q > weight && q <= 1) {
      best = language;
      weight = q;
    }
  }
  return best;
}
function resolveLanguage({ preferred_language, locale, languages = [], acceptLanguage } = {}) {
  return normalizeLanguage(preferred_language) ?? normalizeLanguage(locale) ?? languages.map(normalizeLanguage).find(Boolean) ?? languageFromAcceptLanguage(acceptLanguage) ?? DEFAULT_LANGUAGE;
}

// website/public/vibe/i18n.mjs
var catalogs = { en: en_default, es: es_default };
function t(key, lang, values = {}) {
  const catalog = catalogs[normalizeLanguage(lang) ?? DEFAULT_LANGUAGE];
  if (!Object.hasOwn(catalog, key)) throw new Error(`Missing translation: ${key}`);
  return catalog[key].replace(/{{(\w+)}}|{(\w+)}/g, (match, a, b) => values[a ?? b] ?? match);
}

// ai/check-in.mjs
function failure(status) {
  return {
    ok: false,
    api_version: "1",
    mode: "licensed",
    valid: false,
    status,
    entitlements: {},
    grace_until: null
  };
}
var hour = 36e5;
var record = (value) => value && typeof value === "object" && !Array.isArray(value);
var credential = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 8192;
function normalize(data, mode, tenant, blocked = false) {
  const products = data.entitlements?.products;
  if (tenant && data.tenant_id !== tenant || !Array.isArray(products) || !(products.includes("vibe") || products.includes("*"))) return failure("invalid");
  const now = Date.now();
  const date = (value) => typeof value === "string" ? Date.parse(value) : NaN;
  const due = date(data.nextCheckInAt);
  const expires = data.expires_at;
  const end = due + data.offlineGraceHours * hour;
  if (!Number.isFinite(data.offlineGraceHours) || data.offlineGraceHours < 0 || !Number.isFinite(end)) return failure("invalid");
  if (data.state === "expired" || expires !== null && now >= date(expires)) {
    return suspension(data, "expired");
  }
  if (data.state === "revoked") return suspension(data, "revoked");
  if (blocked || data.access !== "active" || !["active", "grace"].includes(data.state) || !(date(data.issuedAt) <= now) || !(expires === null || now < date(expires)) || now >= end) {
    return suspension(data, data.state === "suspended_unpaid" ? "suspended_unpaid" : "suspended");
  }
  const status = now < due ? "active" : "grace";
  const days = data.is_trial && expires !== null ? Math.ceil((date(expires) - now) / (24 * hour)) : null;
  return {
    ok: true,
    api_version: "1",
    mode,
    valid: true,
    status,
    plan: data.plan ?? "licensed",
    is_comped: data.is_comped === true,
    is_trial: data.is_trial === true,
    trial_days_remaining: days,
    expires_at: expires,
    entitlements: data.entitlements,
    grace_until: new Date(end).toISOString()
  };
}
function suspension(data, status = "suspended_unpaid") {
  let renewUrl = "https://blasto.dev/";
  try {
    const url = new URL(data?.renewUrl);
    if (url.protocol === "https:" && !url.username && !url.password) renewUrl = url.href;
  } catch {
  }
  return { ...failure(status), code: "LICENSE_SUSPENDED", renewUrl };
}
function verifyOffline(signed, spki, tenant, blocked = false, mode = "offline") {
  try {
    const [, payload, signature] = /^([\w-]+)\.([\w-]+)$/.exec(signed);
    const publicKey = createPublicKey(spki.startsWith("-----BEGIN PUBLIC KEY-----") ? spki.replaceAll("\\n", "\n") : { key: Buffer2.from(spki, "base64url"), type: "spki", format: "der" });
    const bytes = Buffer2.from(signature, "base64url");
    if (publicKey.asymmetricKeyType === "ed25519" && bytes.toString("base64url") === signature && verify(null, Buffer2.from(payload), publicKey, bytes)) {
      return normalize(JSON.parse(Buffer2.from(payload, "base64url")), mode, tenant, blocked);
    }
  } catch {
  }
  return failure("invalid");
}
async function post({ env, fetch: fetch2 = globalThis.fetch }, action, body) {
  try {
    const url = new URL(env.BLASTO_ADMIN_URL);
    if (url.protocol !== "https:" && !(env.BLASTO_LOCAL_MODE === "true" && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
      return failure("invalid");
    }
    const path = action === "checkin" ? "/api/v1/licenses/checkin" : "/api/licenses/" + action;
    const response = await fetch2(env.BLASTO_ADMIN_URL.replace(/\/+$/, "") + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8e3),
      redirect: "error"
    });
    const data = await response.json().catch(() => null);
    if (action === "checkin") {
      if (response.status >= 500) return failure("unavailable");
      if (response.status === 402 || response.status === 200 && data?.ok === true) {
        return { signed: data?.signed, blocked: response.status === 402 };
      }
      return failure("invalid");
    }
    if (response.status === 402 || data?.status === "suspended_unpaid" || data?.code === "LICENSE_SUSPENDED") return suspension(data ?? {});
    if (response.status >= 500) return failure("unavailable");
    return response.ok && record(data) ? data : failure("invalid");
  } catch {
    return failure("unavailable");
  }
}
var manifests = /* @__PURE__ */ new Map();
async function checkIn(settings, key = settings.env.BLASTO_LICENSE_KEY?.trim()) {
  if (!credential(key)) return failure("missing_key");
  const env = settings.env;
  if (!env.BLASTO_ADMIN_URL) return failure("admin_required");
  const spki = env.LICENSE_ED25519_PUBLIC_KEY || env.BLASTO_LICENSE_PUBLIC_KEY;
  if (!spki) return failure("invalid");
  const tenant = (env.LICENSE_TENANT_ID || env.BLASTO_LICENSE_TENANT_ID || env.BLASTO_TENANT_ID)?.trim();
  const id = createHash("sha256").update(JSON.stringify([env.BLASTO_ADMIN_URL, tenant, spki, key])).digest("hex");
  const data = await post(settings, "checkin", { license_key: key, tenant_id: tenant || void 0 });
  if (data.status === "unavailable") {
    return manifests.has(id) ? verifyOffline(manifests.get(id), spki, tenant) : data;
  }
  manifests.delete(id);
  const result = verifyOffline(data.signed, spki, tenant, data.blocked, "online");
  if (result.valid) {
    if (manifests.size >= 64) manifests.delete(manifests.keys().next().value);
    manifests.set(id, data.signed);
  }
  return result;
}
function denial(result, acceptLanguage) {
  const unpaid = result.status === "suspended_unpaid";
  const error = t(unpaid ? "license.unpaid" : "license.denied", languageFromAcceptLanguage(acceptLanguage));
  const unavailable = result.status === "unavailable";
  return {
    status: unavailable ? 503 : 402,
    body: { ...result, error, code: unavailable ? "LICENSE_REQUIRED" : "LICENSE_SUSPENDED" }
  };
}

// worker/fs-shim.mjs
var g = globalThis;
g.__vibeFiles ??= /* @__PURE__ */ new Map();
var files = g.__vibeFiles;
function norm(p) {
  return String(p).replace(/^file:\/\//, "");
}
function existsSync(p) {
  return files.has(norm(p));
}
function readFileSync(p, opts) {
  const k = norm(p);
  if (!files.has(k)) {
    const e = new Error("ENOENT: " + k);
    e.code = "ENOENT";
    throw e;
  }
  const b = files.get(k);
  return opts ? b.toString(typeof opts === "string" ? opts : opts.encoding) : b;
}
function writeFileSync(p, data) {
  const k = norm(p);
  const b = Buffer.from(data);
  files.set(k, b);
  g.__vibeSql.exec("INSERT OR REPLACE INTO vibe_files (path, data) VALUES (?, ?)", k, b);
}
function renameSync(a, b) {
  const ka = norm(a), kb = norm(b);
  const v = files.get(ka);
  files.delete(ka);
  files.set(kb, v);
  g.__vibeSql.exec("DELETE FROM vibe_files WHERE path = ?", ka);
  g.__vibeSql.exec("INSERT OR REPLACE INTO vibe_files (path, data) VALUES (?, ?)", kb, v);
}
function unsupported(name) {
  return function() {
    const e = new Error("ENOSYS: " + name + " is not available in the Vibe Worker");
    e.code = "ENOSYS";
    throw e;
  };
}
var mkdtempSync = unsupported("mkdtempSync");
var unlinkSync = unsupported("unlinkSync");
var rmdirSync = unsupported("rmdirSync");
var openSync = unsupported("openSync");
var closeSync = unsupported("closeSync");
var readSync = unsupported("readSync");
var fstatSync = unsupported("fstatSync");
var fsyncSync = unsupported("fsyncSync");

// ai/licensing.mjs
import { join } from "node:path";
function config({ env = process.env, dataDir = ".blasto", fetch: fetch2 = globalThis.fetch } = {}) {
  return {
    env,
    fetch: fetch2,
    dataDir,
    key: env.BLASTO_LICENSE_KEY?.trim(),
    activation: join(dataDir, "license.json")
  };
}
function read(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
async function getLicenseStatus(options) {
  const settings = config(options);
  return checkIn(settings, settings.key || read(settings.activation)?.key);
}
async function allowRequest(req, res, options) {
  let result;
  try {
    result = await getLicenseStatus(options);
  } catch {
    result = failure("unavailable");
  }
  if (result.valid) return true;
  const { status, body } = denial(result, req.headers["accept-language"]);
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
  return false;
}
function protect(server, options) {
  const [handler] = server.listeners("request");
  server.off("request", handler);
  return server.on("request", async (req, res) => {
    if (await allowRequest(req, res, options)) return handler.call(server, req, res);
  });
}

// ai/accounts.mjs
import { createHash as createHash2, randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";
var digest = (value) => createHash2("sha256").update(value).digest("hex");
var secret = () => randomBytes(32).toString("hex");
var minute = 6e4;
var day = 1440 * minute;
var derive = promisify(scrypt);
function accounts(file, now, readOnly = false) {
  let state = { users: [], tokens: [], sessions: [], attempts: [] };
  if (file) {
    try {
      state = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  function save() {
    for (const key of ["tokens", "sessions", "attempts"]) {
      state[key] = state[key].filter((row) => row.expires > now());
    }
    if (file) {
      writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 384 });
      renameSync(file + ".tmp", file);
    }
  }
  function issue(email, type) {
    const token = secret();
    const expires = now() + (type === "password_reset" ? 30 * minute : day);
    state.tokens = state.tokens.filter((row) => row.email !== email || row.type !== type);
    state.tokens.push({ email, type, hash: digest(token), expires });
    save();
    return token;
  }
  function lookup(rows, token, type) {
    if (typeof token !== "string") return;
    const hash = digest(token);
    return rows.find((row) => row.hash === hash && row.type === type && row.expires > now());
  }
  function consume(token, type) {
    const row = lookup(state.tokens, token, type);
    if (row) state.tokens.splice(state.tokens.indexOf(row), 1);
    return row;
  }
  function limited(email, action, max = 3) {
    const key = digest(action + email);
    if (state.attempts.length >= 4096) {
      state.attempts = state.attempts.filter((row) => row.expires > now());
      if (state.attempts.length >= 4096) return true;
    }
    if (state.attempts.filter((row) => row.key === key && row.expires > now()).length >= max) return true;
    state.attempts.push({ key, expires: now() + 15 * minute });
    save();
    return false;
  }
  if (!readOnly) save();
  return { state, save, issue, lookup, consume, limited };
}
function sessionUser(headers, database, env = process.env) {
  const bearer = headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  const cookie = headers.get("cookie")?.match(/(?:^|; *)vibe=([a-f0-9]+)/)?.[1];
  if (!bearer && !cookie) return;
  const { state, lookup } = database ?? accounts(env.VIBE_DB || ".vibe.json", Date.now, true);
  const session = lookup(state.sessions, bearer || cookie);
  if (session) return state.users.find((user) => user.email === session.email);
}

// ai/trust.mjs
var base = "/api/trust";
var flags = [
  "risk_tiers",
  "approvals",
  "hard_caps",
  "audit",
  "undo",
  "scoped_leases",
  "secret_redaction",
  "kill_switch",
  "dry_run",
  "circuit_breakers"
];
var codes = [
  "invalid_request",
  "unauthorized",
  "forbidden",
  "carplay_forbidden",
  "invalid_lease",
  "not_found",
  "approval_required",
  "approval_invalid",
  "paused",
  "breaker_open",
  "undo_unavailable",
  "cap_exceeded"
];
var pick = (data, names) => Object.fromEntries(names.filter((k) => Object.hasOwn(data, k)).map((k) => [k, data[k]]));
var object = (value) => value && typeof value === "object" && !Array.isArray(value);
var text = (value) => typeof value === "string" && value.trim();
var surface = "vibe";
var requestSurface = (headers, body) => headers.get("x-blasto-surface") === "carplay" || body?.surface === "carplay" ? "carplay" : surface;
var noStore = { "Cache-Control": "no-store" };
var TrustError = class extends Error {
  constructor(status = 502, code, details = {}) {
    super();
    this.status = status;
    this.code = codes.includes(code) ? code : "unavailable";
    this.details = pick(details, ["approval", "alerts", "headroom", "frozen", "metric", "mfa"]);
  }
};
function trustFailure(error, headers) {
  const { status, code, details } = error instanceof TrustError ? error : new TrustError();
  const language = resolveLanguage({ acceptLanguage: new Headers(headers).get("accept-language") });
  return Response.json(
    { ok: false, api_version: "v1", code, error: t("trust." + code, language), ...details },
    { status, headers: noStore }
  );
}
function checkWrite(headers, env) {
  const origin = headers.get("origin");
  const site = headers.get("sec-fetch-site");
  const expected = env.VIBE_URL ? [new URL(env.VIBE_URL).origin] : ["https://", "http://"].map((protocol) => protocol + headers.get("host"));
  if (site && !["same-origin", "none"].includes(site) || origin && !expected.includes(origin)) {
    throw new TrustError(403, "forbidden");
  }
}
async function core({ env = process.env, send = fetch }, path, token, body, origin = surface) {
  try {
    const url = new URL(env.VIBE_CORE_URL.replace(/\/+$/, "") + path);
    if (url.username || url.password || url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new TrustError();
    const headers = { "X-Blasto-Surface": origin };
    if (token) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = "application/json";
    return await send(url, {
      method: body ? "POST" : "GET",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(1e4)
    });
  } catch {
    throw new TrustError();
  }
}
async function discover(options) {
  if (!(options.env ?? process.env).VIBE_CORE_URL) return;
  const response = await core(options, "/api/capabilities");
  if (response.status === 404) return;
  const info = await response.json().catch(() => null);
  if (!response.ok || !object(info) || info.ok === false) throw new TrustError();
  const block = info.capabilities?.trust_guardrails;
  if (!block) return;
  if (block.api_version !== "v1" || block.base !== base) throw new TrustError();
  const result = { api_version: "v1", base };
  for (const key of flags) if (block[key] === true) result[key] = true;
  return result;
}
async function discoveryWithTrust(data, options = {}) {
  const trust_guardrails = await discover(options).catch(() => null);
  if (!trust_guardrails) return data;
  return Array.isArray(data.capabilities) ? { ...data, trust_guardrails } : { ...data, capabilities: { ...data.capabilities, trust_guardrails } };
}
function client(headers, options) {
  const env = options.env ?? process.env;
  const user = sessionUser(headers, options.database, env);
  if (!user) throw new TrustError(401, "unauthorized");
  if (!user.verified) throw new TrustError(403, "forbidden");
  let token, bot;
  try {
    token = JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}")[user.email];
    bot = JSON.parse(env.VIBE_CORE_BOTS || "{}")[user.email];
  } catch {
    throw new TrustError();
  }
  if (!text(token) || bot !== void 0 && !text(bot)) throw new TrustError(403, "forbidden");
  async function call(path, body) {
    const origin = requestSurface(headers, body);
    const response = await core(options, base + "/" + path, token, body, origin);
    if (response.status === 200 && path.startsWith("audit/export?") && response.headers.get("content-type")?.startsWith("text/csv")) {
      return new Response(response.body, { headers: {
        ...noStore,
        "Content-Type": "text/csv",
        "Content-Disposition": 'attachment; filename="audit.csv"'
      } });
    }
    const data = await response.json().catch(() => null);
    if (data?.api_version !== "v1") throw new TrustError();
    if (!response.ok && data.ok === false) throw new TrustError(response.status, data.code, data);
    if (response.status !== 200 || data.ok !== true) throw new TrustError();
    if (path !== "leases") delete data.lease_token;
    return data;
  }
  return { call, bot, user };
}
var reads = {
  approvals: ["approvals", "status", "bot", "user", "risk_tier"],
  caps: ["hard_caps"],
  usage: ["hard_caps", "bot_id"],
  breakers: ["circuit_breakers"],
  "kill-switch": ["kill_switch"],
  audit: ["audit", "actor", "bot", "tenant", "action", "risk_tier", "surface", "from", "to", "q", "limit"]
};
reads["audit/export"] = [...reads.audit, "format"];
async function management(req, options, features) {
  const url = new URL(req.url);
  let path = url.pathname.slice(base.length + 1);
  const { call } = client(req.headers, options);
  const enabled = (key) => {
    if (!features?.[key]) throw new TrustError(404, "not_found");
  };
  if (req.method === "GET" && Object.hasOwn(reads, path)) {
    const [flag, ...keys] = reads[path];
    enabled(flag);
    const query = new URLSearchParams(pick(Object.fromEntries(url.searchParams), keys));
    return call(path + (query.size ? "?" + query : ""));
  }
  if (req.method !== "POST") throw new TrustError(404, "not_found");
  checkWrite(req.headers, options.env ?? process.env);
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json") throw new TrustError(400, "invalid_request");
  const body = await req.json().catch(() => null);
  if (!object(body)) throw new TrustError(400, "invalid_request");
  const surface2 = requestSurface(req.headers, body);
  if (path === "dry-run") {
    enabled("dry_run");
    return call(path, { ...pick(body, [
      "action",
      "payload",
      "bot_id",
      "task_id",
      "store_id",
      "org_id",
      "usage",
      "risk_tier"
    ]), surface: surface2 });
  }
  const input2 = { surface: surface2 };
  if (body.reason !== void 0) {
    if (typeof body.reason !== "string" || body.reason.length > 1e3) throw new TrustError(400, "invalid_request");
    input2.reason = body.reason.trim();
  }
  if (path === "kill-switch/pause" || path === "kill-switch/resume") {
    enabled("kill_switch");
    if (!["bot", "user", "store", "org"].includes(body.scope)) throw new TrustError(400, "invalid_request");
    input2.scope = body.scope;
    if (body.scope !== "user") {
      if (!text(body.scope_id)) throw new TrustError(400, "invalid_request");
      input2.scope_id = body.scope_id;
    }
  } else {
    const match = /^(approvals|breakers|audit)\/([^/]+)\/(approve|deny|reset|undo)$/.exec(path);
    if (!match) throw new TrustError(404, "not_found");
    const [, group, encoded, verb] = match;
    enabled({
      "approvals/approve": "approvals",
      "approvals/deny": "approvals",
      "breakers/reset": "circuit_breakers",
      "audit/undo": "undo"
    }[group + "/" + verb]);
    path = group + "/" + encodeURIComponent(decodeURIComponent(encoded)) + "/" + verb;
  }
  if (/\/(reset|resume)$/.test(path) && !input2.reason) throw new TrustError(400, "invalid_request");
  return call(path, input2);
}
async function handleTrust(req, options = {}) {
  try {
    const data = await management(req, options, await discover(options));
    return data instanceof Response ? data : Response.json(data, { headers: noStore });
  } catch (error) {
    return trustFailure(error, req.headers);
  }
}
async function serveTrust(req, res, url, options) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 65536) {
      res.writeHead(413);
      return res.end();
    }
    chunks.push(Buffer.from(chunk));
  }
  const response = await handleTrust(new Request(url, {
    method: req.method,
    headers: req.headers,
    body: req.method === "POST" ? Buffer.concat(chunks) : void 0
  }), options);
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(await response.text());
}
function allowed(result, commit = false) {
  if (result.decision === "allow" && (!commit || text(result.audit_id))) return;
  const code = result.code || result.decision;
  if (!codes.includes(code)) throw new TrustError();
  throw new TrustError(code === "cap_exceeded" ? 429 : code === "forbidden" ? 403 : 409, code, result);
}
async function reserve(call, features, action, approval_id, execute) {
  if (!features.risk_tiers) throw new TrustError();
  if (!approval_id) allowed(await call("evaluate", action));
  const commit = { ...action };
  if (approval_id) commit.approval_id = approval_id;
  async function dispatch() {
    allowed(await call("actions/commit", commit), true);
    return execute();
  }
  if (!action.bot_id) return dispatch();
  if (!features.scoped_leases) throw new TrustError(403, "invalid_lease");
  const context = {
    ...pick(action, ["bot_id", "task_id", "store_id", "org_id", "surface"]),
    scopes: [action.action.replace(".", ":")]
  };
  const { lease, lease_token } = await call("leases", { ...context, ttl_seconds: 60 });
  if (!text(lease_token) || !text(lease?.id)) throw new TrustError(403, "invalid_lease");
  try {
    const verified = await call("leases/verify", { ...context, lease_token });
    if (verified.valid !== true) throw new TrustError(403, "invalid_lease");
    commit.lease_token = lease_token;
    return await dispatch();
  } finally {
    await call("leases/" + encodeURIComponent(lease.id) + "/revoke", { surface }).catch(() => {
    });
  }
}
async function workspaceUser(req, options) {
  if (await discover(options)) return client(new Headers(req.headers), options).user;
}
async function guarded(req, options, { action, input: input2, validate, calls = 1 }, execute) {
  const features = await discover(options);
  if (!features) return execute(input2);
  const headers = new Headers(req.headers);
  checkWrite(headers, options.env ?? process.env);
  const { call, bot, user } = client(headers, options);
  const signal = async (signal2) => {
    if (bot && features.circuit_breakers) {
      await call("breakers/signals", { bot_id: bot, service: "vibe", signal: signal2, source: surface }).catch(() => {
      });
    }
  };
  const url = new URL(req.url, "http://localhost");
  const { approval_id, task_id, store_id, org_id, risk_tier, ...body } = input2;
  const bridge = url.pathname.startsWith("/api/vibe/");
  try {
    if (body.bot_id && body.bot_id !== bot || body.author?.bot_id && body.author.bot_id !== bot || !bot && (body.origin === "bots" || body.author?.kind === "bot" || body.context?.bot_id || body.context?.origin === "bots") || Object.hasOwn(body, "lease_token")) throw new TrustError(403, "forbidden");
    if (bridge) {
      const source = { origin: bot ? "bots" : "vibe", author: bot || user.email, bot_id: bot ?? null };
      Object.assign(body, source);
      if (object(body.context)) Object.assign(body.context, source);
    } else if (validate) {
      body.workspace_id = headers.get("x-blasto-workspace-id") ?? url.searchParams.get("workspace_id") ?? body.workspace_id ?? "default";
      if (bot && decodeURIComponent(url.pathname).endsWith("/activity")) {
        body.author = { kind: "bot", id: user.email, bot_id: bot, name: bot };
      }
    }
    if (validate) {
      const result = validate(body, user);
      if (result instanceof Response && !result.ok) {
        await signal("invariant");
        return result;
      }
    }
  } catch (error) {
    await signal(error.status < 500 ? "invariant" : "error");
    throw error;
  }
  const effective = bot && features.secret_redaction && req.method !== "GET" ? (await call("redact", { value: body })).value : body;
  if (!object(effective)) throw new TrustError();
  const payload = { method: req.method, path: url.pathname, body: effective };
  const usage = { tool_calls: calls };
  if (req.method !== "GET" && !validate) usage.outbound_actions = action === "github.merge" ? 1 : calls;
  const request = { action, payload, surface: requestSurface(headers, body), usage };
  if (bot) {
    request.bot_id = bot;
    request.task_id = text(task_id) ? task_id : digest(JSON.stringify(payload));
  }
  if (validate && !bridge && decodeURIComponent(url.pathname.split("/")[4] || "") === "shares") {
    request.risk_tier = "high_risk";
  } else if (text(risk_tier)) request.risk_tier = risk_tier;
  if (text(store_id)) request.store_id = store_id;
  if (text(org_id)) request.org_id = org_id;
  return reserve(call, features, request, approval_id, async () => {
    let result;
    try {
      result = await execute(effective, user);
    } catch (error) {
      await signal(error.status < 500 && error.status !== 429 ? "invariant" : "error");
      throw error;
    }
    if (result instanceof Response && !result.ok) await signal(result.status < 500 ? "invariant" : "error");
    if (bot && features.secret_redaction && !validate) return (await call("redact", { value: result })).value;
    return result;
  });
}

// ai/signup.mjs
var signupCapabilities = { invite_codes: true, invite_only_signup: true, waitlist: true, waitlist_enabled: true };
var errors = { INVITE_REQUIRED: 400, INVITE_INVALID: 404, INVITE_REVOKED: 410, INVITE_EXPIRED: 410, INVITE_EXHAUSTED: 410 };
var warnedOffline = false;
function fail(code = "ADMIN_UNAVAILABLE", status = errors[code] || 503, retryAfter) {
  throw Object.assign(new Error(code), { status, signupError: code, retryAfter });
}
function signupService(env, send) {
  if (env.BLASTO_INVITE_CODES?.trim() && !warnedOffline) {
    warnedOffline = true;
    console.warn("BLASTO_INVITE_CODES offline/CI override active. Blasto Admin invite redemption is disabled.");
  }
  async function post2(path, body) {
    const headers = { "Content-Type": "application/json" };
    if (path === "invites/redeem") {
      const secret2 = env.BLASTO_INVITE_SERVICE_SECRET?.trim();
      if (!secret2) fail("INVITE_SERVICE_UNAVAILABLE");
      headers["X-Blasto-Service-Secret"] = secret2;
    }
    const origin = env.ADMIN_API_URL || env.BLASTO_ADMIN_URL || "https://admin.blasto.dev";
    let response, result;
    try {
      response = await send(origin.replace(/\/+$/, "") + "/api/v1/" + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(1e4)
      });
    } catch {
      fail();
    }
    if (response.status === 429) fail("RATE_LIMITED", 429, response.headers?.get("Retry-After"));
    if (path === "invites/redeem" && [401, 503].includes(response.status)) fail("INVITE_SERVICE_UNAVAILABLE");
    try {
      result = await response.json();
    } catch {
      fail();
    }
    if (response.status !== 200 || result?.ok !== true || result.api_version !== "1") {
      if (typeof result?.error === "string" && Object.hasOwn(errors, result.error)) fail(result.error);
      if (path === "waitlist" && response.status === 400) fail("Invalid input", 400);
      fail();
    }
    return result.data;
  }
  async function redeem(code, email, username) {
    if (env.BLASTO_INVITE_CODES?.trim()) {
      if (!env.BLASTO_INVITE_CODES.toUpperCase().split(/[\s,]+/).includes(code)) fail("INVITE_INVALID");
      return;
    }
    username = typeof username === "string" && username.trim() || email.split("@")[0];
    const data = await post2("invites/redeem", { code, email, username, product: "vibe" });
    if (data?.redeemed !== true) fail();
  }
  async function waitlist(body, email) {
    const fields = { email };
    for (const key of ["name", "company", "use_case", "language", "source"]) {
      if (body[key] === void 0) continue;
      if (typeof body[key] !== "string") fail("Invalid input", 400);
      fields[key] = body[key].trim();
    }
    if (!fields.name) fail("Invalid input", 400);
    fields.language = normalizeLanguage(fields.language) || "en";
    fields.source ||= "vibe";
    const data = await post2("waitlist", fields);
    if (!data?.request?.id || data.request.status !== "pending") fail();
    return { ok: true, api_version: "1", data: { request: { id: data.request.id, status: "pending" } } };
  }
  return { redeem, waitlist };
}
function check(ok, status = 400, message = "Invalid or expired request") {
  if (!ok) throw Object.assign(new Error(message), { status });
}
function address(value) {
  check(typeof value === "string" && value.length <= 254 && /^[^@\s<>;,]+@[^@\s<>;,]+\.[^@\s<>;,]+$/u.test(value));
  return value.toLowerCase();
}
async function input(req) {
  if (req.method === "GET") return {};
  check(req.headers["content-type"]?.split(";")[0] === "application/json", 415);
  let data = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    data += chunk;
    check(data.length <= 8192, 413);
  }
  try {
    const body = JSON.parse(data || "{}");
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
  }
  check(false);
}
var waitlistPath = (path) => path === "/api/waitlist" || path === "/api/v1/waitlist";
async function handleWaitlist(req, res, waitlist) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  res.setHeader("Content-Type", "application/json");
  try {
    check(req.method === "POST", 405);
    const body = await input(req);
    res.end(JSON.stringify(await waitlist(body, address(body.email))));
  } catch (error) {
    if (error.retryAfter) res.setHeader("Retry-After", error.retryAfter);
    res.statusCode = error.status || 500;
    const locale = resolveLanguage({ acceptLanguage: req.headers["accept-language"] });
    const code = error.signupError || "Invalid input";
    res.end(JSON.stringify({ ok: false, api_version: "1", error: code, locale, message: t("signup." + code, locale) }));
  }
}

// ai/help.mjs
var helpCapabilities = { in_app_docs: true, help_assistant: true };
var helpAssets = /* @__PURE__ */ new Map([
  ["trust.mjs", "text/javascript"],
  ["trust.css", "text/css"],
  ["datetime.mjs", "text/javascript"],
  ["help.mjs", "text/javascript"],
  ["help.css", "text/css"],
  ["i18n.mjs", "text/javascript"],
  ["languages.mjs", "text/javascript"],
  ["locales/en.json", "application/json"],
  ["locales/es.json", "application/json"]
]);
var helpScope = (user) => digest("vibe.help." + user.email);
var release = "2026-12-22";
var ids = ["start", "core", "planning", "git", "apps", "support"];
function articlesFor(language) {
  return ids.map((id) => {
    const field = (name) => t("help." + id + "." + name, language);
    return {
      id,
      title: field("title"),
      category: field("category"),
      summary: field("summary"),
      body: field("body"),
      keywords: field("keywords").split(", ")
    };
  });
}
var stop = new Set("a an and are as at be by can do does for from how i in is it my of on or that the to what where with you your de del la las el los un una unos unas en por para al con como que cual donde es se mi mis me puedo y o su sus lo le si blasto vibe".split(" "));
function tokens(text2) {
  return text2.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").split(/[^\p{L}\p{N}]+/u).filter((word) => word && !stop.has(word));
}
function retrieve(articles, query) {
  const terms = new Set(tokens(query));
  const rows = articles.map((article) => {
    const words = tokens([
      article.title,
      article.title,
      article.title,
      article.summary,
      article.body,
      ...article.keywords
    ].join(" "));
    const counts = /* @__PURE__ */ new Map();
    for (const word of words) {
      if (terms.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
    }
    return { article, counts, length: words.length, score: 0 };
  });
  const average = rows.reduce((sum, row) => sum + row.length, 0) / rows.length || 1;
  for (const word of terms) {
    const frequency = rows.filter((row) => row.counts.has(word)).length;
    const weight = Math.log((rows.length + 1) / (frequency + 0.5));
    for (const row of rows) {
      const count = row.counts.get(word) || 0;
      const k = 1.2 * (0.25 + 0.75 * row.length / average);
      row.score += weight * 2.2 * count / (count + k);
    }
  }
  rows.sort((a, b) => b.score - a.score);
  const hits = rows.filter((row) => row.score >= 0.3).slice(0, 6);
  return (hits.length ? hits : rows.slice(0, 3)).map((row) => row.article);
}
async function askCore(env, email, payload, send) {
  try {
    if (!env.VIBE_CORE_URL || !env.VIBE_CORE_USER_TOKENS) return;
    const token = JSON.parse(env.VIBE_CORE_USER_TOKENS)[email];
    if (typeof token !== "string" || !token.trim()) return;
    const url = new URL(env.VIBE_CORE_URL.replace(/\/+$/, "") + "/api/help/ask");
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return;
    const response = await send(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(3e4),
      headers: { "X-Blasto-Surface": payload.surface || "vibe", Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (response.status === 402) return suspension(await response.json().catch(() => ({})));
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (result?.api_version === "v1" && result.ok === false) {
        return new TrustError(response.status, result.code, result);
      }
      return;
    }
    if (result.status === "suspended_unpaid" || result.code === "LICENSE_SUSPENDED") return suspension(result);
    if (result.ok && result.ai_configured === true && typeof result.answer === "string" && result.answer.trim()) return result;
  } catch {
  }
}
async function handleHelp(req, { database, env = process.env, send = fetch } = {}) {
  const url = new URL(req.url);
  const user = sessionUser(req.headers, database, env);
  const service = { api_version: release, service: "vibe" };
  const headers = { "Cache-Control": "no-store" };
  let language = normalizeLanguage(url.searchParams.get("lang")) ?? resolveLanguage({
    preferred_language: user?.preferred_language,
    locale: user?.locale,
    acceptLanguage: req.headers.get("accept-language")
  });
  const fail2 = (status, key) => Response.json({ ok: false, ...service, error: t(key, language) }, { status, headers });
  if (!user) return fail2(401, "help.signin");
  const scope = helpScope(user);
  headers["X-Vibe-Help-User"] = scope;
  const success = (data) => Response.json({ ok: true, ...service, language, ...data }, { headers });
  if (req.method === "GET" && url.pathname === "/api/help/docs") {
    const articles = articlesFor(language);
    return success({ app_version: release, categories: [...new Set(articles.map((a) => a.category))], articles });
  }
  if (req.method !== "POST" || url.pathname !== "/api/help/ask") return fail2(405, "help.invalid");
  if (req.headers.get("sec-fetch-site") === "cross-site" || req.headers.has("x-vibe-help-user") && req.headers.get("x-vibe-help-user") !== scope) {
    return fail2(403, "help.signin");
  }
  const body = await req.json().catch(() => null);
  const invalid = () => fail2(400, "help.invalid");
  language = normalizeLanguage(body?.language) ?? language;
  if (!Array.isArray(body?.messages) || !body.messages.length || body.messages.length > 24 || body.messages.at(-1)?.role !== "user") return invalid();
  const { platform = "web", page = "" } = body;
  if (!["web", "mobile", "desktop"].includes(platform) || typeof page !== "string" || body.language !== void 0 && !["en", "es"].includes(body.language)) return invalid();
  const messages = [];
  for (const item of body.messages) {
    if (!["user", "assistant"].includes(item?.role) || typeof item.content !== "string") return invalid();
    const content = item.content.trim();
    if (!content || content.length > 4e3) return invalid();
    messages.push({ role: item.role, content });
  }
  const docs = retrieve(articlesFor(language), messages.at(-1).content);
  const product = "vibe";
  const payload = { product, messages, language, platform, page, docs };
  if (req.headers.get("x-blasto-surface") === "carplay" || body.surface === "carplay") payload.surface = "carplay";
  if (typeof body.approval_id === "string" && body.approval_id) payload.approval_id = body.approval_id;
  const answerFromCore = user.verified && await askCore(env, user.email, payload, send);
  if (answerFromCore?.code === "LICENSE_SUSPENDED") {
    return Response.json({ ...denial(answerFromCore, language).body, ...service }, { status: 402, headers });
  }
  const blocked = answerFromCore instanceof TrustError;
  if (blocked && answerFromCore.code === "approval_required") return trustFailure(answerFromCore, req.headers);
  const result = blocked ? null : answerFromCore;
  const sources = Array.isArray(result?.citations) ? docs.filter((doc) => result.citations.some((c) => c?.id === doc.id)) : [];
  const citations = (sources.length ? sources : docs).map(({ id, title, category }) => ({ id, title, category }));
  const answer = result?.answer ?? [
    blocked ? t("trust." + answerFromCore.code, language) : t("help.fallback", language),
    ...docs.map((doc) => doc.title + "\n" + doc.body.split("\n")[0])
  ].join("\n\n");
  return success({
    product,
    answer,
    citations,
    ai_configured: !!result,
    provider: typeof result?.provider === "string" ? result.provider : null,
    model: typeof result?.model === "string" ? result.model : null
  });
}
async function serveHelp(req, res, url, options) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 64e4) {
      res.statusCode = 413;
      return res.end(JSON.stringify({ ok: false, code: "too_large" }));
    }
    chunks.push(Buffer.from(chunk));
  }
  const request = new Request(url, {
    method: req.method,
    headers: req.headers,
    body: req.method === "POST" ? Buffer.concat(chunks) : void 0
  });
  const response = await handleHelp(request, options);
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(await response.text());
}

// ai/vibe-server.mjs
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
var api_version = "2026-12-22";
var roles = ["viewer", "collaborator", "editor", "admin"];
var kinds = ["update", "milestone", "review", "alert", "decision"];
var files2 = new Map([
  ["/vibe/index.html", "text/html"],
  ["/vibe/workspace.css", "text/css"],
  ["/vibe/workspace.js", "text/javascript"],
  ...Array.from(helpAssets, ([name, type]) => ["/vibe/" + name, type])
]);
function check2(condition, message = "Invalid request", status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
function string(value) {
  check2(typeof value === "string" && value.trim(), "Expected non-empty text");
  return value.trim();
}
function object2(value) {
  check2(value && typeof value === "object" && !Array.isArray(value), "Expected an object");
  return value;
}
function choice(value, options) {
  check2(options.includes(value), "Expected one of " + options.join(", "));
  return value;
}
function marking({ marked, tags, mark_label }) {
  check2(typeof marked === "boolean", "Expected a boolean for marked");
  const fields = { marked };
  if (tags !== void 0) {
    check2(Array.isArray(tags), "Expected a list of tags");
    fields.tags = tags.map(string);
  }
  if (mark_label !== void 0) check2(typeof mark_label === "string", "Expected a mark label");
  if (!marked || mark_label !== void 0) fields.mark_label = marked ? mark_label.trim() || void 0 : void 0;
  return fields;
}
function authorFor(author = {}, user) {
  object2(author);
  const kind = choice(author.kind ?? "human", ["human", "bot"]);
  if (kind === "human") {
    check2(author.id === void 0 || author.id === user, "Author must match the active user");
    return { kind, id: user, name: string(author.name ?? user) };
  }
  const id = string(author.id ?? author.bot_id);
  return { kind, id, name: string(author.name ?? id), bot_id: string(author.bot_id ?? id) };
}
function route(state, { headers, method }, url, body) {
  const query = url.searchParams;
  const [, , resource, id, section, item, action, ...extra] = url.pathname.split("/").map(decodeURIComponent);
  const get = method === "GET";
  const post2 = method === "POST";
  const patch = method === "PATCH";
  const remove = method === "DELETE";
  check2(!extra.length, "Not found", 404);
  if (get && resource === "capabilities" && !id) {
    return { capabilities: { ...helpCapabilities, ...signupCapabilities, multi_tenant_workspaces: true, project_sharing: true, vibe_bot_activity: true } };
  }
  const user_id = string(headers["x-blasto-user-id"] ?? query.get("user_id") ?? body.actor_user_id ?? (section === "shares" ? void 0 : body.user_id) ?? "default");
  const workspace_id = string(headers["x-blasto-workspace-id"] ?? query.get("workspace_id") ?? body.workspace_id ?? "default");
  const owned = (row) => row.owner_user_id === user_id && row.workspace_id === workspace_id;
  if (["context", "settings"].includes(resource) && !id) {
    let workspace = state.workspaces.find(owned);
    if (post2 || patch || method === "PUT") {
      if (!workspace) {
        workspace = { owner_user_id: user_id, workspace_id };
        state.workspaces.push(workspace);
      }
      const value = object2(body[resource]);
      workspace[resource] = patch ? { ...workspace[resource], ...value } : value;
    } else check2(get, "Method not allowed", 405);
    return { workspace_id, [resource]: workspace?.[resource] ?? {} };
  }
  check2(resource === "projects", "Not found", 404);
  function roleFor(project2) {
    if (owned(project2)) return "admin";
    return project2.shares.find((share) => share.user_id === user_id)?.role;
  }
  function summary(project2) {
    const { shares: shares2, activity: activity2, ...fields } = project2;
    return { ...fields, role: roleFor(project2) };
  }
  if (get && (!id || id === "shared") && !section) {
    const visible = state.projects.filter((p) => roleFor(p) && (id !== "shared" || !owned(p)));
    return { user_id, workspace_id, projects: visible.map(summary) };
  }
  if (post2 && !id && !section) {
    const project2 = {
      id: randomUUID(),
      name: string(body.name),
      owner_user_id: user_id,
      workspace_id,
      shares: [],
      activity: []
    };
    state.projects.push(project2);
    return { project: summary(project2) };
  }
  const project = state.projects.find((p) => p.id === id);
  const role = project && roleFor(project);
  check2(role, "Project not found", 404);
  function requireRole(minimum) {
    check2(roles.indexOf(role) >= roles.indexOf(minimum), "Insufficient project permissions", 403);
  }
  const { shares, activity } = project;
  if (!section && item === void 0) {
    if (patch) {
      requireRole("editor");
      project.name = string(body.name);
    } else if (remove) {
      requireRole("admin");
      state.projects.splice(state.projects.indexOf(project), 1);
      return { ok: true, project_id: id };
    } else check2(get, "Method not allowed", 405);
    return { project: summary(project) };
  }
  if (section === "shares" && action === void 0) {
    requireRole("admin");
    if (get && !item) return {
      project_id: id,
      owner_user_id: project.owner_user_id,
      workspace_id: project.workspace_id,
      shares
    };
    if (post2 && !item) {
      const email = body.email === void 0 ? void 0 : string(body.email);
      const recipient = string(body.user_id ?? email);
      check2(![".", ".."].includes(recipient), "Invalid recipient");
      check2(recipient !== project.owner_user_id, "The owner already has access");
      const share = { user_id: recipient, email, role: choice(body.role, roles) };
      if (body.display_name !== void 0) share.display_name = string(body.display_name);
      const existing = shares.find((s) => s.user_id === recipient);
      if (existing) Object.assign(existing, share);
      else shares.push(share);
      return { share: existing ?? share, shares };
    }
    if (remove && item) {
      const index = shares.findIndex((s) => s.user_id === item);
      check2(index !== -1, "Share not found", 404);
      shares.splice(index, 1);
      return { ok: true, project_id: id, user_id: item, shares };
    }
  }
  if (section === "activity") {
    if (get && !item && action === void 0) {
      const marked = query.get("marked");
      const kind = query.get("kind");
      const author = query.get("author_kind");
      if (marked !== null) choice(marked, ["true", "false"]);
      if (kind !== null) choice(kind, kinds);
      if (author !== null) choice(author, ["human", "bot"]);
      const entries = activity.filter((e) => (!kind || kind === e.kind) && (!author || author === e.author.kind));
      return {
        project_id: id,
        marked_count: entries.filter((e) => e.marked).length,
        activity: entries.filter((e) => marked === null || e.marked === (marked === "true"))
      };
    }
    requireRole("collaborator");
    if (post2 && !item && action === void 0) {
      const entry = {
        id: randomUUID(),
        project_id: id,
        workspace_id: project.workspace_id,
        kind: choice(body.kind ?? "update", kinds),
        author: authorFor(body.author, user_id),
        message: string(body.message),
        ...marking({ marked: false, tags: [], ...body }),
        created_at: (/* @__PURE__ */ new Date()).toISOString()
      };
      if (body.target_ref !== void 0) entry.target_ref = string(body.target_ref);
      activity.unshift(entry);
      return { entry };
    }
    if (patch && item && action === "mark") {
      const entry = activity.find((e) => e.id === item);
      check2(entry, "Activity not found", 404);
      Object.assign(entry, marking(body));
      return { entry };
    }
  }
  check2(false, "Not found", 404);
}
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    check2(size <= 65536, "Request too large", 413);
    chunks.push(chunk);
  }
  return size ? object2(JSON.parse(Buffer.concat(chunks).toString())) : {};
}
function createVibeHandler(file, options = {}) {
  const { waitlist } = signupService(process.env, fetch);
  let state = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  state.projects ??= [];
  state.workspaces ??= [];
  for (const row of [...state.projects, ...state.workspaces]) {
    row.owner_user_id ??= "default";
    row.workspace_id ??= "default";
  }
  for (const project of state.projects) {
    project.shares ??= [];
    project.activity ??= [];
  }
  if (state.context || state.settings) {
    state.workspaces.push({
      owner_user_id: "default",
      workspace_id: "default",
      context: state.context,
      settings: state.settings
    });
    delete state.context;
    delete state.settings;
  }
  return async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
      let apply = function(input2, user, validate = false) {
        const next = write ? structuredClone(state) : state;
        const caller = user ? { method: request.method, headers: {
          ...request.headers,
          "x-blasto-user-id": user.email
        } } : request;
        const result2 = route(next, caller, url, input2);
        if (validate) return;
        if (write && file) {
          writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 384 });
          renameSync(file + ".tmp", file);
        }
        state = next;
        return result2;
      };
      if (waitlistPath(request.url)) return handleWaitlist(request, response, waitlist);
      const url = new URL(request.url, "http://localhost");
      if (request.method === "GET" && ["/", "/vibe", "/vibe/"].includes(url.pathname)) {
        url.pathname = "/vibe/index.html";
      }
      if (request.method === "GET" && files2.has(url.pathname)) {
        response.setHeader("Content-Type", files2.get(url.pathname) + "; charset=utf-8");
        return response.end(readFileSync("/blasto-assets" + url.pathname));
      }
      check2(url.pathname.startsWith("/api/"), "Not found", 404);
      const write = request.method !== "GET";
      if (write) check2(request.headers["sec-fetch-site"] !== "cross-site", "Cross-site write denied", 403);
      if (url.pathname.startsWith("/api/help/")) return await serveHelp(request, response, url, options);
      if (url.pathname.startsWith("/api/trust/")) return await serveTrust(request, response, url, options);
      const body = write ? await readBody(request) : {};
      let result;
      const projects = decodeURIComponent(url.pathname.split("/")[2]) === "projects";
      if (write && projects) {
        result = await guarded(request, options, {
          action: request.method === "DELETE" ? "data.delete" : "tasks.write",
          input: body,
          validate: (input2, user) => apply(input2, user, true)
        }, apply);
      } else {
        result = apply(body, projects ? await workspaceUser(request, options) : void 0);
        if (url.pathname === "/api/capabilities") result = await discoveryWithTrust(result, options);
      }
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ api_version, ...result }));
    } catch (error) {
      if (error instanceof TrustError) {
        response.writeHead(error.status, { "Content-Type": "application/json" });
        return response.end(await trustFailure(error, request.headers).text());
      }
      const invalid = error instanceof SyntaxError || error instanceof URIError;
      response.writeHead(error.status ?? (invalid ? 400 : 500), { "Content-Type": "application/json" });
      response.end(JSON.stringify({ api_version, error: error.status ? error.message : invalid ? "Invalid request" : "Server error" }));
    }
  };
}
function createVibeServer(file, options) {
  return createServer(createVibeHandler(file, options));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createVibeServer(process.env.VIBE_STATE || "vibe-state.json");
  protect(server).listen(
    Number(process.env.PORT || 3e3),
    process.env.BLASTO_LOCAL_MODE === "true" ? "127.0.0.1" : process.env.VIBE_HOST || "127.0.0.1"
  );
}
export {
  createVibeHandler,
  createVibeServer
};
