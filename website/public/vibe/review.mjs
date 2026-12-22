import { t } from "./i18n.mjs";

// Keep the offline data intact alongside translated display fields.
export function localizeReview({ id, app, revision, view }, locale) {
  const name = app === "shop" ? t("shop", locale) : view.app;
  const build = view.dependencies.find(row => row.stage === "build");
  return {
    id, app, revision, view,
    title: t("revision", locale, { app: name, revision }),
    stages: view.dependencies.map(({ stage, service, status }) => ({
      stage: t(stage, locale), service, status: t(status, locale),
      task: t(stage === "build" ? "mobile" : app + "." + stage, locale),
    })),
    questions: view.questions.map(() => t("account", locale, { service: build.service })),
  };
}
