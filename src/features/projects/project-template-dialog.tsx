"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { EditingRequestError } from "@/features/editing/api";
import { EditorError, EditorModal } from "@/features/editing/editor-modal";
import { useEditorSaveGate } from "@/features/editing/editor-session";

export function ProjectTemplateDialog({ project, onClose, onSaved }: {
  project: WorkspaceProject;
  onClose: () => void;
  onSaved: (projectId: string, isTemplate: boolean) => void;
}) {
  const client = useQueryClient();
  const [target] = useState(project);
  const [requestId] = useState(() => crypto.randomUUID());
  const isTemplate = !target.isTemplate;
  const gate = useEditorSaveGate();
  const change = useMutation({ mutationFn: async () => {
    const response = await fetch(`/api/projects/${target.id}/template`, {
      method: "POST", headers: { "Content-Type": "application/json", ...browserActorHeaders() },
      body: JSON.stringify({ requestId, isTemplate, baseRevisionId: target.templateRevisionId ?? null }),
    });
    if (!response.ok) throw new EditingRequestError(response.status, (await response.json()).error);
  }, onSuccess: () => onSaved(target.id, isTemplate), onError: error => {
    if (error instanceof EditingRequestError && error.status === 409) void client.invalidateQueries({ queryKey: ["projects"] });
  } });
  const conflict = change.error instanceof EditingRequestError && change.error.status === 409;
  const blocked = gate.readOnly || change.isPending || conflict;
  const action = isTemplate ? "Mark as template" : "Remove from templates";
  return <EditorModal title={action} eyebrow="Project setting" onClose={onClose} busy={change.isPending}
    primaryAction={<button type="button" className="tool-button primary-action" aria-disabled={blocked}
      onClick={() => { if (!blocked) change.mutate(); }}>{action}</button>}>
    <p>{isTemplate
      ? `Mark ${target.name} as a template? As long as it is not hidden, any signed-in user can view it and create copies from it.`
      : `Remove ${target.name} from templates? Existing copies and current project access will not change.`}</p>
    <EditorError error={change.error} />
  </EditorModal>;
}
