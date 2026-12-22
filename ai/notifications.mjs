// Pure functions over plain JSON state. Each edit returns a new state. Nothing is sent.
// State is { registrations, notifications }, both starting as []. Registrations are
// app-wide. Notifications belong to one project in a tree from projects.mjs.
import { checkId, exact, requireThat } from "./context.mjs";
import { findProject, flatten, matches } from "./projects.mjs";

const fields = new Map([
  ["web", ["id", "kind", "endpoint", "keys"]],
  ["apns", ["id", "kind", "token"]],
  ["fcm", ["id", "kind", "token"]],
]);
const invalidState = "Use state with only registrations and notifications, without duplicates.";
const invalidRegistration = "Use registrations with only an id, kind, and an endpoint and keys (web) or a token (apns, fcm).";
const invalidNotification = "Use notifications with only an id, projectId, title and optional body and createdAt, and unique IDs.";
const unknownRegistration = "Use an ID from the registrations.";
const unknownNotification = "Use an ID from the notifications.";

const checkKind = kind => requireThat(fields.has(kind), "Use a listed registration kind.");

// Only the canonical spelling is allowed, so equal endpoints are equal strings.
function isEndpoint(value) {
  if (!matches(value, /^https:\/\/.{1,2040}$/) || !URL.canParse(value)) return false;
  const { href, username, password, hash } = new URL(value);
  return href === value && !username && !password && !hash;
}

function checkRegistration(registration) {
  const { id, kind, endpoint, keys, token } = registration ?? {};
  checkKind(kind);
  exact(registration, fields.get(kind), invalidRegistration);
  checkId(id);
  if (kind === "web") {
    requireThat(isEndpoint(endpoint), "Use an https endpoint URL without credentials or a fragment.");
    exact(keys, ["p256dh", "auth"], "Use only the public p256dh and auth keys.");
    // An uncompressed P-256 public key is 65 bytes starting with 4. The auth secret is 16 bytes.
    requireThat(matches(keys.p256dh, /^B[A-P][\w-]{85}$/) && matches(keys.auth, /^[\w-]{22}$/),
      "Use unpadded base64url p256dh and auth keys from the browser subscription.");
  } else if (kind === "apns") {
    // Usually 32 bytes, but Apple does not fix the length.
    requireThat(matches(token, /^(?:[0-9a-f]{2}){32,100}$/i), "Use a hex APNs device token.");
  } else {
    requireThat(matches(token, /^[\w:-]{100,4096}$/), "Use an FCM registration token.");
  }
}

// Hex case does not change an APNs token.
const address = ({ kind, endpoint, token }) =>
  kind + " " + (kind === "web" ? endpoint : kind === "apns" ? token.toLowerCase() : token);

function checkNotification(notification) {
  const { body, createdAt, ...required } = notification ?? {};
  exact(required, ["id", "projectId", "title"], invalidNotification);
  checkId(required.id);
  checkId(required.projectId);
  requireThat(matches(required.title, /^(?=.*\S)\P{Cc}{1,100}$/u), "Use a title of up to 100 characters.");
  requireThat(body === undefined || matches(body, /^(?=[^]*\S)[\P{Cc}\n]{1,1000}$/u), "Use a body of up to 1000 characters.");
  requireThat(createdAt === undefined || Number.isSafeInteger(createdAt) && createdAt >= 0,
    "Use createdAt in whole milliseconds since 1970.");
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
