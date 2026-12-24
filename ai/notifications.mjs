// Pure functions over plain JSON state. Each edit returns a new state. Nothing is sent.
// State is { registrations, notifications }, both starting as []. Registrations are
// app-wide. Notifications belong to one project in a tree from projects.mjs.
// blasto/notifications.blasto owns the field rules.
import { allows } from "../blasto/facts.mjs";
import { exact, requireThat } from "./context.mjs";
import { accept, findProject, flatten } from "./projects.mjs";

const invalidState = "Use state with only registrations and notifications, without duplicates.";
const invalidNotification = "Use notifications with only an id, projectId, title and optional body and createdAt, and unique IDs.";
const unknownRegistration = "Use an ID from the registrations.";
const unknownNotification = "Use an ID from the notifications.";

const checkKind = kind => requireThat(allows("registrationKind", kind), "Use a listed registration kind.");

// Only the canonical spelling is allowed, so equal endpoints are equal strings.
function isEndpoint(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const { href, username, password, hash } = new URL(value);
  return href === value && !username && !password && !hash;
}

// Device tokens and the web-push auth secret stay here. Blasto gets only their shape.
const shape = value => typeof value === "string" ? {
  length: value.length,
  hex: /^[0-9a-f]+$/i.test(value),
  fcm: /^[\w:-]+$/.test(value),
} : { length: 0 };

function checkRegistration(registration) {
  const record = value => !!value && typeof value === "object" && !Array.isArray(value);
  const plain = record(registration) ? { ...registration } : registration;
  const evidence = { row: plain, canonical: isEndpoint(registration?.endpoint) };
  if (record(plain) && plain.token !== undefined) {
    evidence.token = shape(plain.token);
    plain.token = null;
  }
  if (record(plain) && record(plain.keys)) {
    plain.keys = { ...plain.keys };
    if (plain.keys.auth !== undefined) {
      evidence.auth = typeof plain.keys.auth === "string" && /^[\w-]{22}$/.test(plain.keys.auth);
      plain.keys.auth = null;
    }
  }
  accept("registrationProblem", evidence);
}

// Hex case does not change an APNs token.
const address = ({ kind, endpoint, token }) =>
  kind + " " + (kind === "web" ? endpoint : kind === "apns" ? token.toLowerCase() : token);

function checkNotification(notification) {
  const { body, createdAt, ...row } = notification ?? {};
  accept("notificationProblem", { row, body, createdAt });
}

const unique = values => new Set(values).size === values.length;

function checkState(state) {
  exact(state, ["registrations", "notifications"], invalidState);
  const { registrations, notifications } = state;
  requireThat(Array.isArray(registrations) && Array.isArray(notifications), invalidState);
  for (const row of registrations) checkRegistration(row);
  for (const row of notifications) {
    const { read, ...notification } = row ?? {};
    requireThat(typeof read === "boolean", invalidState);
    checkNotification(notification);
  }
  requireThat([registrations.map(row => row.id), registrations.map(address), notifications.map(row => row.id)]
    .every(unique), invalidState);
  return state;
}

// Replaces any registration with the same ID, endpoint or token. The new one goes last.
export function register(state, registration) {
  const { registrations } = checkState(state);
  checkRegistration(registration);
  const others = registrations.filter(row => row.id !== registration.id && address(row) !== address(registration));
  return { ...state, registrations: [...others, registration] };
}

export function unregister(state, id) {
  const { registrations } = checkState(state);
  requireThat(registrations.some(row => row.id === id), unknownRegistration);
  return { ...state, registrations: registrations.filter(row => row.id !== id) };
}

export function listRegistrations(state, kind) {
  const { registrations } = checkState(state);
  if (kind !== undefined) checkKind(kind);
  return registrations.filter(row => kind === undefined || row.kind === kind);
}

// Starts unread. Pass the project tree to also check that the project exists.
export function createNotification(state, notification, tree) {
  const { notifications } = checkState(state);
  checkNotification(notification);
  requireThat(!notifications.some(row => row.id === notification.id), invalidNotification);
  if (tree !== undefined) findProject(tree, notification.projectId);
  return { ...state, notifications: [...notifications, { ...notification, read: false }] };
}

const subtreeIds = project => new Set(flatten(project).map(row => row.id));

function countUnread({ notifications }, project) {
  const ids = subtreeIds(project);
  return notifications.filter(row => !row.read && ids.has(row.projectId)).length;
}

// Unread notifications for the project and everything below it.
export function badgeCount(state, tree, projectId) {
  return countUnread(checkState(state), findProject(tree, projectId));
}

// The badgeCount of every project in the tree, by project ID.
export function badges(state, tree) {
  checkState(state);
  const root = findProject(tree, tree?.id);
  return Object.fromEntries(flatten(root).map(project => [project.id, countUnread(state, project)]));
}

// Every unread notification, including any for projects no longer in a tree.
export function totalBadge(state) {
  return checkState(state).notifications.filter(row => !row.read).length;
}

const markWhere = (state, matching) => ({
  ...state, notifications: state.notifications.map(row => matching(row) ? { ...row, read: true } : row),
});

// Marking a read notification again changes nothing. An unknown ID is rejected.
export function markRead(state, notificationId) {
  requireThat(checkState(state).notifications.some(row => row.id === notificationId), unknownNotification);
  return markWhere(state, row => row.id === notificationId);
}

export function markProjectRead(state, tree, projectId) {
  checkState(state);
  const ids = subtreeIds(findProject(tree, projectId));
  return markWhere(state, row => ids.has(row.projectId));
}

// Removes every notification, read or not. Registrations stay.
export function clear(state) {
  return { ...checkState(state), notifications: [] };
}
