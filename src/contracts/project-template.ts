export interface TemplateProject {
  id: string;
  code: string;
  name: string;
  groups: Array<{ id: string; title: string }>;
}
