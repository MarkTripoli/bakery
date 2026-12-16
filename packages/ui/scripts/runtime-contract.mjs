const sameArgs = (left, right) =>
  JSON.stringify(left) === JSON.stringify(right);

function fitsDesignCase(entry, designCase, runtime) {
  const context = runtime.contexts[entry.context];
  return entry.storyId === designCase.candidate.storyId &&
    sameArgs(entry.args, designCase.candidate.args) &&
    !entry.paperBaselineId && context?.theme === designCase.theme &&
    context?.pointer === designCase.pointer &&
    context?.viewport?.width <= designCase.viewport.width &&
    context?.locale === designCase.locale &&
    context?.direction === designCase.direction && context?.zoom === 1 &&
    context?.interaction === "load";
}

export function runtimeContractFor(designCase, runtime, runtimeCaseId) {
  if (runtimeCaseId) {
    const named = runtime.cases.find((entry) => entry.id === runtimeCaseId);
    if (!named) {
      throw new Error(
        `${designCase.id}: runtime case ${runtimeCaseId} is not registered`,
      );
    }
    if (!fitsDesignCase(named, designCase, runtime)) {
      throw new Error(
        `${designCase.id}: runtime case ${runtimeCaseId} does not match ${designCase.candidate.storyId} in ${designCase.theme}/${designCase.pointer}`,
      );
    }
    return named;
  }
  const matches = runtime.cases.filter((entry) =>
    fitsDesignCase(entry, designCase, runtime)
  );
  if (matches.length !== 1) {
    throw new Error(
      `${designCase.id}: expected one registered runtime case for ${designCase.candidate.storyId} in ${designCase.theme}/${designCase.pointer}, found ${matches.length}`,
    );
  }
  return matches[0];
}
