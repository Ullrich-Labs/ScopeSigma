export const workspaceNavigationEvent = "scopesigma:workspace-navigation";

/** Let the mounted workspace guard a departure before it changes routes or clears session data. */
export function requestWorkspaceNavigation(navigate: () => void) {
  if (window.dispatchEvent(new CustomEvent(workspaceNavigationEvent, { cancelable: true, detail: navigate }))) {
    navigate();
  }
}
