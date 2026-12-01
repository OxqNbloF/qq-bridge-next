/** Define a capability and its immutable action declarations. */
export function defineCapability({ actions, requires = [], ...spec }) {
  return Object.freeze({
    ...spec,
    requires: Object.freeze([...requires]),
    actions: Object.freeze(Object.fromEntries(
      Object.entries(actions).map(([id, action]) => [id, Object.freeze(action)]),
    )),
  });
}

export function actionReply(value, status = 200) {
  return { value, status };
}
