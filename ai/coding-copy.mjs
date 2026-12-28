// One document of Vibe's coding copy, kept in memory. A read answers first and its changes are saved right after it.
// A write is saved before it is confirmed. Every save holds all changes until then, so none brings back older data.
// Blasto Core still has what a read brought, so after a crash in between the next read copies it again.
const pause = delay => new Promise(resolve => setTimeout(resolve, delay));

/** later is the pause before a save that nobody waits for. hold keeps a Worker alive until that save has ended. */
export function openCopy({ document, load, later, hold = () => {}, report }) {
  let value, size, unsaved, saving;
  function restore(text) {
    value = load(text);
    size = text?.length ?? 0;
    unsaved = false;
  }
  restore(document.text);
  document.onRestore(restore);

  function write(next) {
    const text = JSON.stringify(next);
    document.write(text);
    value = next;
    size = text.length;
    unsaved = false;
  }
  // One save at a time. A failed one is tried again with the next change, not in a loop.
  function saveSoon() {
    if (!unsaved || saving) return;
    const ended = () => { saving = undefined; };
    saving = pause(later).then(() => {
      if (unsaved) write(value);
      return document.flush();
    }).then(() => { ended(); saveSoon(); }, error => { ended(); report(error); });
    hold(saving);
  }

  return {
    get value() { return value; },
    /** The length of the saved text, plus what changed since. */
    get size() { return size; },
    /** Resolves when the stored copy can be used. Call it before a change. */
    ready: () => document.ready(),
    async save(next) {
      write(next);
      await document.flush();
    },
    saveLater(next, added = 0) {
      value = next;
      size += added;
      unsaved = true;
      saveSoon();
    },
  };
}
