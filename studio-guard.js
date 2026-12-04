function normalizePatch(rawPatch) {
  if (!rawPatch || typeof rawPatch !== "object") return null;

  const appendCss = typeof rawPatch.appendCss === "string" ? rawPatch.appendCss.trim() : "";
  const appendJs = typeof rawPatch.appendJs === "string" ? rawPatch.appendJs.trim() : "";
  const pages =
    rawPatch.pages && typeof rawPatch.pages === "object" && !Array.isArray(rawPatch.pages)
      ? rawPatch.pages
      : {};
  const resetAll = rawPatch.resetAll === true;

  const hasChanges =
    resetAll ||
    appendCss.length > 0 ||
    appendJs.length > 0 ||
    Object.keys(pages).length > 0;

  if (!hasChanges) return null;

  return { resetAll, appendCss, appendJs, pages };
}

function applySafeStudioPatch(currentState = {}, patch) {
  if (!patch) return null;

  const base = {
    pages: currentState.pages && typeof currentState.pages === "object" ? currentState.pages : {},
    globalCss: typeof currentState.globalCss === "string" ? currentState.globalCss : "",
    globalJs: typeof currentState.globalJs === "string" ? currentState.globalJs : ""
  };

  if (patch.resetAll) {
    return { pages: {}, globalCss: "", globalJs: "" };
  }

  const safeCss = patch.appendCss
    .replace(/\*[\s\S]*?\{[\s\S]*?display\s*:\s*none[\s\S]*?\}/gi, "")
    .trim();

  const safeJs = patch.appendJs.includes("location.reload")
    ? ""
    : patch.appendJs.trim();

  const nextCss = safeCss
    ? `${base.globalCss}\n/* ai-patch */\n${safeCss}`.trim()
    : base.globalCss;

  const nextJs = safeJs
    ? `${base.globalJs}\n/* ai-patch */\n${safeJs}`.trim()
    : base.globalJs;

  const nextPages = {
    ...base.pages,
    ...patch.pages
  };

  const changed =
    nextCss !== base.globalCss ||
    nextJs !== base.globalJs ||
    JSON.stringify(nextPages) !== JSON.stringify(base.pages);

  if (!changed) return null;

  return {
    pages: nextPages,
    globalCss: nextCss,
    globalJs: nextJs
  };
}

module.exports = { normalizePatch, applySafeStudioPatch };
