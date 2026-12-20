// Flowpilot: key-value storage for the Post Aff state (postaff.js: storage.get / storage.set).
// The engine points it at the project file with setStorage(); until then it keeps values in memory.
const memory = {};
let impl = {
  async get(key) { return key in memory ? { [key]: memory[key] } : {}; },
  async set(items) { Object.assign(memory, items); }
};

/** backend = { get(key) → Promise<{ [key]: value }>, set({ key: value }) → Promise<void> } */
export function setStorage(backend) { if (backend && typeof backend.get === 'function' && typeof backend.set === 'function') impl = backend; }

export const storage = {
  get: (key) => impl.get(key),
  set: (items) => impl.set(items)
};
