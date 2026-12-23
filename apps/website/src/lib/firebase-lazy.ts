// The chat widget is on every page but Firebase (~70 KB) is only needed once a
// visitor opens it, so these wrappers load ./firebase-client on first use instead
// of with the page. Same names and signatures as firebase-client.
type FirebaseClient = typeof import("./firebase-client");
const load = () => import("./firebase-client");

export const appCheckedFetch: FirebaseClient["appCheckedFetch"] = (...args) =>
  load().then((m) => m.appCheckedFetch(...args));

export const publicFetch: FirebaseClient["publicFetch"] = (...args) =>
  load().then((m) => m.publicFetch(...args));

/** Warm App Check ahead of the first send; never throws. */
export const getAppCheckInstance = (): void => {
  void load()
    .then((m) => m.getAppCheckInstance())
    .catch(() => {});
};
