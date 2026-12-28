import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EditingRequestError, loadEditing } from "@/features/editing/api";
import { EditorError, EditorValidation, Field, ValidationGroup } from "@/features/editing/editor-modal";

describe("shared editor accessibility markup", () => {
  it("associates errors and help with only the matching control and preserves supplied descriptions", () => {
    const error = new EditingRequestError(400, { code: "INVALID_REQUEST", message: "Check values", retryable: false,
      details: { issues: [{ path: ["values", "workingDurationMinutes"], message: "Invalid duration" }] } });
    const markup = renderToStaticMarkup(createElement(EditorValidation, {
      sources: [{ error, submitted: { workingDurationMinutes: "bad" } }], draft: { workingDurationMinutes: "bad" },
    }, createElement(Field, { key: "duration", label: "Duration", help: "Working time", path: ["workingDurationMinutes"] },
      createElement("input", { "aria-describedby": "existing-description" })),
    createElement(Field, { key: "name", label: "Name", path: ["name"] }, createElement("input"))));
    const control = markup.match(/<input[^>]*aria-label="Duration"[^>]*>/)![0];
    expect(control).toContain('aria-invalid="true"');
    const ids = control.match(/aria-describedby="([^"]+)"/)![1]!.split(" ");
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe("existing-description");
    expect(markup).toContain(`id="${ids[1]}">Working time`);
    expect(markup).toContain(`id="${ids[2]}" class="editing-error">Invalid duration`);
    expect(markup.match(/<input[^>]*aria-label="Name"[^>]*>/)![0]).not.toContain("aria-invalid");
  });

  it("gives row-level errors their own focusable group and keeps original paths in the summary", () => {
    const error = new EditingRequestError(422, { code: "VALIDATION_FAILED", message: "Check rows", retryable: false,
      details: { issues: [{ path: ["patch", "allocations", 1], message: "Invalid row" }] } });
    const draft = { allocations: [{ hours: "1" }, { hours: "2" }] };
    const markup = renderToStaticMarkup(createElement(EditorValidation, { sources: [{ error, submitted: draft }], draft },
      createElement(ValidationGroup, { key: "row", label: "Allocation 2", path: ["allocations", 1] },
        createElement(Field, { label: "Hours", path: ["allocations", 1, "hours"] }, createElement("input"))),
      createElement(EditorError, { key: "summary", error })));
    expect(markup).toMatch(/role="group" aria-label="Allocation 2" data-validation-invalid="true" aria-describedby="[^"]+" tabindex="-1"/);
    expect(markup.match(/<div role="group"[^>]*>/)![0]).not.toContain("aria-invalid");
    expect(markup).toContain("Validation error: Invalid row");
    expect(markup.match(/<input[^>]*>/)![0]).not.toContain("aria-invalid");
    expect(markup).toContain('data-issue-path="[&quot;patch&quot;,&quot;allocations&quot;,1]"');
    expect(markup).toContain('role="alert" tabindex="-1"');
  });

  it("does not turn conflicts or general failures into field errors", () => {
    const error = new EditingRequestError(409, { code: "STALE_REVISION", message: "Reload or reapply", retryable: false,
      details: { issues: [{ path: ["patch", "title"], message: "Conflict" }] } });
    const draft = { title: "My draft" };
    const markup = renderToStaticMarkup(createElement(EditorValidation, { sources: [{ error, submitted: draft }], draft },
      createElement(Field, { label: "Title", path: ["title"] }, createElement("input", { value: draft.title, readOnly: true }))));
    expect(markup).not.toContain("aria-invalid");
    expect(markup).toContain('value="My draft"');
  });
});

it.each([true, false])("uses the estimate input label in the error and highlighted field (nested code: %s)", nested => {
  const message = "commercialBufferRate must be a non-negative decimal.";
  const error = new EditingRequestError(422, { code: nested ? "VALIDATION_FAILED" : "INVALID_DECIMAL", message, retryable: false, details: { ...(nested ? { calculationCode: "INVALID_DECIMAL" } : {}), issues: [{ path: nested ? ["commercialBufferRate"] : ["inputsJson", "commercialBufferRate"], message }] } });
  const draft = { inputsJson: { commercialBufferRate: "bad" } };
  const markup = renderToStaticMarkup(createElement(EditorValidation, { sources: [{ error, submitted: draft }], draft },
    createElement(Field, { label: "Commercial buffer rate", path: ["inputsJson", "commercialBufferRate"] }, createElement("input", { value: "bad", readOnly: true })), createElement(EditorError, { error })));
  expect(markup).toContain("Commercial buffer rate must be a non-negative decimal.");
  expect(markup).not.toContain(">commercialBufferRate must");
  expect(markup).toContain('aria-invalid="true"');
});

it.each(["unprotected-local", "entra"])("keeps editing available and retries a failed PERT bootstrap in %s mode", async mode => {
  const actor = { actorKey: "669d7803-c2dc-48bf-84a0-95f3847f98af", displayName: "Synthetic editor", email: "", initials: "SE" };
  const initial = { models: [{ familyKey: "direct_hours" }] };
  const provisioned = { models: [...initial.models, { familyKey: "pert" }] };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(initial))
    .mockResolvedValueOnce(Response.json({ error: { code: "EDITING_UNAVAILABLE", message: "Try again.", retryable: true } }, { status: 503 }))
    .mockResolvedValueOnce(Response.json(initial))
    .mockResolvedValueOnce(Response.json(provisioned));
  const onProvisioned = vi.fn();
  vi.stubGlobal("window", { localStorage: { getItem: () => mode === "entra" ? null : JSON.stringify(actor) } });
  vi.stubGlobal("document", { documentElement: { dataset: { signInMode: mode, sessionUser: mode === "entra" ? actor.actorKey : undefined } } });
  vi.stubGlobal("fetch", fetch);
  try {
    await expect(loadEditing("project", undefined, onProvisioned)).resolves.toEqual(initial);
    expect(onProvisioned).not.toHaveBeenCalled();
    await expect(loadEditing("project", undefined, onProvisioned)).resolves.toEqual(provisioned);
    expect(onProvisioned).toHaveBeenCalledOnce();
    expect(fetch.mock.calls.map(([, options]) => options.method ?? "GET")).toEqual(["GET", "POST", "GET", "POST"]);
    expect(fetch.mock.calls[1]?.[1].headers["X-ScopeSigma-Actor-Key"]).toBe(mode === "entra" ? undefined : actor.actorKey);
  } finally {
    vi.unstubAllGlobals();
  }
});
