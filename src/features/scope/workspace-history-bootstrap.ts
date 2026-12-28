export const automaticProjectKey = "scopesigmaAutomaticProject";
export const workspacePopStateEvent = "scopesigma:workspace-popstate";
export type WorkspaceTraversal = { event: PopStateEvent; from: number; to: number; sourceUrl?: string };

// Install before the App Router. The Navigation API gives exact positions, including
// multi-entry jumps. On older browsers, index the entire document's History API stack.
export const workspaceHistoryBootstrap = `(() => {
  const nativePosition = () => window.navigation?.currentEntry?.index;
  const positionKey = "scopesigmaHistoryPosition";
  let position = nativePosition() ?? history.state?.[positionKey] ?? 0;

  if (nativePosition() === undefined) {
    const push = history.pushState.bind(history);
    const replace = history.replaceState.bind(history);
    replace({ ...history.state, [positionKey]: position }, "");
    history.pushState = (state, title, url) => {
      const next = position + 1;
      push({ ...state, [positionKey]: next }, title, url);
      position = next;
    };
    history.replaceState = (state, title, url) => {
      replace({ ...state, [positionKey]: position }, title, url);
    };
  }

  const automaticProjectKey = ${JSON.stringify(automaticProjectKey)};
  let fragmentSource;
  window.navigation?.addEventListener("navigate", event => {
    fragmentSource = event.hashChange && event.destination.sameDocument && event.navigationType !== "traverse"
      && history.state?.[automaticProjectKey] !== undefined
      ? { href: event.destination.url, state: history.state }
      : undefined;
  });

  function inheritFragmentState() {
    if (fragmentSource?.href !== location.href) return;
    const { state } = fragmentSource;
    fragmentSource = undefined;
    if (history.state?.[automaticProjectKey] === undefined) {
      // The fragment addresses the same workspace. Carry its full router state
      // as well as the project choice, which must survive a document reload.
      history.replaceState({ ...state, ...history.state }, "");
    }
  }

  window.addEventListener("popstate", event => {
    const from = position;
    const to = nativePosition() ?? event.state?.[positionKey];
    if (to === undefined) return;
    const sourceUrl = window.navigation?.entries()[from]?.url;
    position = to;
    inheritFragmentState();
    window.dispatchEvent(new CustomEvent(${JSON.stringify(workspacePopStateEvent)}, { detail: { event, from, to, sourceUrl } }));
  });

  window.navigation?.addEventListener("currententrychange", event => {
    if (event.navigationType !== "traverse") position = nativePosition() ?? position;
    inheritFragmentState();
  });
})();`;
