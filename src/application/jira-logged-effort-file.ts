import { createHash } from "node:crypto";
import { FILE_UPLOAD_LIMIT, FILE_UPLOAD_LIMIT_LABEL } from "@/contracts/request-body-limits";
import { readJiraIssueFile } from "@/domain/jira-logged-effort/analyze";
import { JiraCsvError } from "@/domain/jira-logged-effort/csv";
import { ApplicationError, ValidationError } from "./errors";

export function readLoggedEffortUpload(content: string) {
  if (Buffer.byteLength(content, "utf8") > FILE_UPLOAD_LIMIT) {
    throw new ApplicationError({ code: "JIRA_EFFORT_BODY_TOO_LARGE", httpStatus: 413, message: `Choose a CSV file no larger than ${FILE_UPLOAD_LIMIT_LABEL}.` });
  }
  try {
    const rows = readJiraIssueFile(content);
    // The receipt can verify an exact retry without retaining any of the CSV.
    const fileDigest = createHash("sha256").update(content).digest("hex");
    return { rows, fileDigest };
  } catch (error) {
    if (!(error instanceof JiraCsvError)) throw error;
    throw new ValidationError(error.message);
  }
}
