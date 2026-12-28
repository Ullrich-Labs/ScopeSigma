export class JiraCsvError extends Error {}

function* records(content: string, delimiter: string) {
  let row: string[] = [];
  let start = 0;
  while (start < content.length) {
    let end = start;
    let value: string;
    if (content[start] === '"') {
      end++;
      for (;;) {
        end = content.indexOf('"', end);
        if (end === -1) throw new JiraCsvError("A quoted CSV field is missing its closing quote.");
        if (content[end + 1] !== '"') break;
        end += 2;
      }
      value = content.slice(start + 1, end).replaceAll('""', '"');
      end++;
    } else {
      while (end < content.length) {
        const character = content[end];
        if (character === delimiter || character === "\r" || character === "\n" || character === '"') break;
        end++;
      }
      value = content.slice(start, end);
    }
    row.push(value);
    const next = content[end];
    if (next === delimiter) {
      if (end + 1 === content.length) {
        row.push("");
        yield row;
      }
      start = end + 1;
      continue;
    }
    if (next !== undefined && next !== "\r" && next !== "\n") {
      throw new JiraCsvError("A CSV field contains a misplaced quote or separator.");
    }
    yield row;
    row = [];
    start = end + (next === "\r" && content[end + 1] === "\n" ? 2 : 1);
  }
}

const required = ["Issue key", "Time Spent", "Labels"] as const;

export interface JiraIssueRow {
  row: number;
  issueKey: string;
  summary: string;
  workPackageIds: string[];
  groupIds: string[];
  seconds: string;
}

export function parseJiraIssueCsv(csv: string, prefixes: { workPackage: string; group: string }): JiraIssueRow[] {
  const content = csv.replace(/^\uFEFF/, "");
  if (/[^\P{Cc}\t\r\n]|\p{Cs}/u.test(content)) throw new JiraCsvError("Choose a valid Jira issue CSV file.");
  // Look at the header only when choosing a delimiter. A malformed data row
  // must never cause the file to be interpreted using the other delimiter.
  const candidates = [",", ";"].flatMap(delimiter => {
    const rows = records(content, delimiter);
    try {
      const header = rows.next().value;
      return header ? [{ header: header.map(name => name.trim()), rows }] : [];
    } catch (error) {
      if (!(error instanceof JiraCsvError)) throw error;
      return [];
    }
  });
  const score = (header: string[]) => required.filter(name => header.includes(name)).length;
  candidates.sort((a, b) => score(b.header) - score(a.header) || b.header.length - a.header.length);
  const candidate = candidates[0];
  if (!candidate) throw new JiraCsvError("Choose a valid Jira issue CSV file with a header row.");
  const { header, rows } = candidate;
  const missing = required.filter(name => !header.includes(name));
  if (missing.length) throw new JiraCsvError(`Missing required CSV columns: ${missing.join(", ")}.`);
  for (const name of ["Issue key", "Time Spent", "Summary"]) {
    if (header.indexOf(name) !== header.lastIndexOf(name)) throw new JiraCsvError(`The CSV has more than one ${name} column.`);
  }

  const key = header.indexOf("Issue key");
  const time = header.indexOf("Time Spent");
  const summary = header.indexOf("Summary");
  const labels = header.flatMap((name, index) => name === "Labels" ? [index] : []);
  const idsWithPrefix = (values: string[], prefix: string) => values.filter(label => label.startsWith(prefix))
    .map(label => label.slice(prefix.length));
  const issues: JiraIssueRow[] = [];
  let row = 1;
  for (const values of rows) {
    row++;
    if (values.length === 1 && values[0] === "") continue;
    if (values.length !== header.length) throw new JiraCsvError(`CSV record ${row} has a different number of fields from the header.`);
    const issueLabels = labels.map(index => values[index]!);
    issues.push({
      row,
      issueKey: values[key]!.trim(),
      summary: values[summary] ?? "",
      workPackageIds: idsWithPrefix(issueLabels, prefixes.workPackage),
      groupIds: idsWithPrefix(issueLabels, prefixes.group),
      seconds: values[time]!,
    });
  }
  return issues;
}
