"use client";

import { useQuery } from "@tanstack/react-query";
import type { TemplateProject } from "@/contracts/project-template";
import { readWorkspace } from "@/features/scope/api";

export function useTemplateLibrary(enabled = true) {
  return useQuery({
    queryKey: ["template-library"],
    queryFn: ({ signal }) => readWorkspace<TemplateProject[]>("/api/projects/templates", signal),
    enabled,
  });
}
