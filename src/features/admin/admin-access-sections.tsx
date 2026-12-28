"use client";

import { LocalTimestamp } from "@/shared/local-timestamp";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { AdminAccessProject, AdminPerson } from "@/contracts/project-access";
import { useAuth } from "@/features/auth/auth-context";
import { AccessRequestError, fetchAccess } from "@/features/projects/access-api";
import { ProjectAccessPanel } from "@/features/projects/project-access-panel";

const peopleEndpoint = "/api/admin/users";
const projectsEndpoint = "/api/admin/access";

function People() {
  const { user } = useAuth();
  const directory = useQuery({ queryKey: [peopleEndpoint], queryFn: ({ signal }) => fetchAccess<AdminPerson[]>(peopleEndpoint, { signal }) });
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [notice, setNotice] = useState("");
  const onlyAdmin = directory.data?.filter(person => person.isSystemAdmin).length === 1;

  async function change(person: AdminPerson) {
    if (busy) return;
    setBusy(person.id);
    setError(null);
    setNotice("");
    try {
      await fetchAccess(`${peopleEndpoint}/${person.id}/admin`, { body: { grant: !person.isSystemAdmin } });
      if (person.isSystemAdmin && person.id === user?.userId) {
        window.location.reload();
        return;
      }
      await directory.refetch();
      setNotice(person.isSystemAdmin ? `Removed System admin access for ${person.name}.` : `${person.name} is now a System admin.`);
      setConfirm(null);
      requestAnimationFrame(() => document.getElementById(`admin-action-${person.id}`)?.focus());
    } catch (failure) {
      setError({ id: person.id, message: failure instanceof AccessRequestError ? failure.message : "Could not save admin access. Try again." });
      await directory.refetch();
    } finally { setBusy(null); }
  }

  return <section className="admin-panel">
    <h2>People</h2>
    <span role="status" className="sr-only">{notice}</span>
    {directory.isPending ? <p role="status">Loading people…</p> : directory.isError
      ? <p role="alert">People could not be loaded. <button className="tool-button" onClick={() => void directory.refetch()}>Retry</button></p>
      : <div className="admin-table-scroll"><table className="detail-table admin-access-table">
        <caption className="sr-only">People</caption>
        <thead><tr>{["Name", "Email / UPN", "Last signed in", "System admin", "Action"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{directory.data.map(person => {
          const label = person.isSystemAdmin ? "Remove admin" : "Make admin";
          const rowBusy = busy === person.id;
          return <tr key={person.id} aria-busy={rowBusy}>
            <th scope="row"><strong>{person.name}{person.id === user?.userId ? " (you)" : ""}</strong></th>
            <td>{person.email ?? person.upn ?? "—"}{person.email && person.upn && person.upn !== person.email && <small>{person.upn}</small>}</td>
            <td>{person.lastSignedInAt ? <LocalTimestamp iso={person.lastSignedInAt} /> : "—"}</td>
            <td>{person.isSystemAdmin ? "Yes" : "—"}</td>
            <td>{person.isSystemAdmin && onlyAdmin ? "Only System admin" : confirm === person.id
              ? <div className="access-confirm"><span>{person.isSystemAdmin ? `Remove System admin access for ${person.name}?` : `Make ${person.name} a System admin?`}</span>
                <button className="tool-button" autoFocus disabled={!!busy} onClick={() => {
                  setConfirm(null);
                  requestAnimationFrame(() => document.getElementById(`admin-action-${person.id}`)?.focus());
                }}>Cancel</button>{" "}
                <button className={`tool-button ${person.isSystemAdmin ? "danger-action" : "primary-action"}`} disabled={!!busy}
                  onClick={() => void change(person)}>{rowBusy ? "Saving…" : label}</button></div>
              : <button className="tool-button" id={`admin-action-${person.id}`} disabled={!!busy}
                aria-label={`${label} · ${person.name}`} onClick={() => { setConfirm(person.id); setError(null); }}>{label}</button>}
              {error?.id === person.id && <p className="editing-error" role="alert">{error.message}</p>}
            </td>
          </tr>;
        })}</tbody>
      </table></div>}
  </section>;
}

function ProjectAccess() {
  const directory = useQuery({ queryKey: [projectsEndpoint], queryFn: ({ signal }) => fetchAccess<AdminAccessProject[]>(projectsEndpoint, { signal }) });
  const [ownerless, setOwnerless] = useState(false);
  const [selected, setSelected] = useState<AdminAccessProject | null>(null);
  const rows = directory.data?.filter(project => !ownerless || !project.owners.length) ?? [];
  return <section className="admin-panel">
    <h2>Project access</h2>
    <label className="editing-check"><input type="checkbox" checked={ownerless} onChange={event => setOwnerless(event.target.checked)} />Only projects without an Owner</label>
    {directory.isPending ? <p role="status">Loading project access…</p> : directory.isError
      ? <p role="alert">Project access could not be loaded. <button className="tool-button" onClick={() => void directory.refetch()}>Retry</button></p>
      : rows.length ? <div className="admin-table-scroll"><table className="detail-table admin-access-table">
        <caption className="sr-only">Project access</caption>
        <thead><tr>{["Code / name", "Owners", "People", "Action"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{rows.map(project => <tr key={project.id}>
          <th scope="row"><strong>{project.code}</strong><small>{project.name}</small>
            {project.hidden && <span className="project-tag">Hidden</span>}{" "}
            {project.status === "ARCHIVED" && <span className="project-tag">Archived</span>}
          </th>
          <td>{project.owners.join(", ") || "No Owner"}</td>
          <td>{project.people}{project.pending > 0 && <small>{project.pending} pending</small>}</td>
          <td><button className="tool-button" aria-label={`Manage access for ${project.code}`} onClick={() => setSelected(project)}>Manage access…</button></td>
        </tr>)}</tbody>
      </table></div> : <p>{ownerless ? "No projects without an Owner." : "No projects yet."}</p>}
    {selected && <ProjectAccessPanel project={selected} admin onClose={() => setSelected(null)} />}
  </section>;
}

export function AdminAccessSections() {
  return <><People /><ProjectAccess /></>;
}
