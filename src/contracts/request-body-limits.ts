// Shared by the browser, the request reader, and the plain Node preload. Keep dependency-free.
export const JSON_BODY_LIMIT = 256 * 1024;
// Two bounded maps of source and target UUIDs fit within this cap.
export const COPY_BODY_LIMIT = 1024 * 1024;
export const EDITING_BODY_LIMIT = 20 * 1024 * 1024;
const MEBIBYTE = 1024 * 1024;
export const FILE_UPLOAD_LIMIT = 10 * MEBIBYTE;
export const FILE_UPLOAD_LIMIT_LABEL = `${FILE_UPLOAD_LIMIT / MEBIBYTE} MiB`;

// Leave room for JSON escaping and the fields accompanying the file.
export const FILE_UPLOAD_BODY_LIMIT = 2 * FILE_UPLOAD_LIMIT + 64 * 1024;

export const FILE_UPLOADS = {
  import: { prefix: "IMPORT", noun: "Import", route: /^\/api\/projects\/import\/(?:preview|commit)$/ },
  refresh: { prefix: "REFRESH", noun: "Refresh", route: /^\/api\/projects\/[^/]+\/refresh\/(?:preview|commit)$/ },
  jiraEffort: { prefix: "JIRA_EFFORT", noun: "Jira logged effort", route: /^\/api\/projects\/[^/]+\/jira-logged-effort\/(?:preview|commit)$/ },
} as const;

export function fileUploadBodyTooLarge({ prefix, noun }: { prefix: string; noun: string }) {
  return {
    code: `${prefix}_BODY_TOO_LARGE`,
    message: `${noun} request exceeds the upload limit (${FILE_UPLOAD_LIMIT_LABEL} file).`,
    retryable: false,
  };
}
