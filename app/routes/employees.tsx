import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "@clerk/clerk-react";
import { Protected, apiFetch } from "../components/Protected";
import { requireRole } from "../../shared/auth";
import { EMPLOYEE_SEARCH_FIELDS, ONBOARDING_CONTACT_KEY, STAFF_ROLES, STAFF_STATUSES } from "../../shared/catalog";

type Employee = {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  organizationName?: string;
  canEdit: boolean;
};

type Draft = Pick<Employee, "name" | "email" | "role" | "status">;

export async function loader({ request, context }: { request: Request; context: { cloudflare?: { env?: { CLERK_SECRET_KEY?: string } } } }) {
  if (!context.cloudflare?.env?.CLERK_SECRET_KEY) {
    return { role: "user", userId: null };
  }
  return requireRole(request, context as Parameters<typeof requireRole>[1]);
}

export default function Employees({ loaderData }: { loaderData: { role: string; userId: string | null } }) {
  const { role } = loaderData;
  const { isSignedIn, getToken } = useAuth();
  const navigate = useNavigate();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [savingId, setSavingId] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [field, setField] = useState<(typeof EMPLOYEE_SEARCH_FIELDS)[number]["value"]>("name");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [appliedField, setAppliedField] = useState(field);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [canInvite, setCanInvite] = useState(false);
  const [inviteOrgs, setInviteOrgs] = useState<{ id: string; name: string; isInternal?: boolean }[]>([]);
  const [pendingInvites, setPendingInvites] = useState<{ id: string; email: string; role: string; organizationName: string; expiresAt: string }[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<(typeof STAFF_ROLES)[number]["value"]>("employee");
  const [inviteOrgId, setInviteOrgId] = useState("");
  const [sendingInvite, setSendingInvite] = useState(false);

  async function load(searchField = appliedField, searchQuery = appliedQuery) {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (searchQuery.trim()) {
        params.set("field", searchField);
        params.set("q", searchQuery.trim());
      }
      const [data, me, invites] = await Promise.all([
        apiFetch(`/api/employees${params.size ? `?${params}` : ""}`, getToken),
        apiFetch("/api/me", getToken),
        apiFetch("/api/invitations", getToken).catch(() => ({ invitations: [], organizations: [] })),
      ]);
      const rows = (data.employees as Employee[]) || [];
      setEmployees(rows);
      setDrafts(Object.fromEntries(rows.map((row) => [row.id, { name: row.name, email: row.email, role: row.role, status: row.status }])));
      const organizations = (me.inviteOrganizations || invites.organizations || []) as { id: string; name: string; isInternal?: boolean }[];
      setCanInvite(Boolean(me.canInvite));
      setInviteOrgs(organizations);
      setPendingInvites((invites.invitations || []) as typeof pendingInvites);
      setInviteOrgId((current) => current || organizations.find((org) => org.isInternal)?.id || organizations[0]?.id || "");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (isSignedIn) void load();
  }, [isSignedIn, getToken, appliedField, appliedQuery]);

  function updateDraft(id: string, patch: Partial<Draft>) {
    setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  }

  async function save(employee: Employee) {
    const draft = drafts[employee.id];
    if (!draft) return;
    setSavingId(employee.id);
    setError("");
    setNotice("");
    try {
      const body: Partial<Draft> = {};
      if (draft.name !== employee.name) body.name = draft.name;
      if (draft.email !== employee.email) body.email = draft.email;
      if (draft.role !== employee.role) body.role = draft.role;
      if (draft.status !== employee.status) body.status = draft.status;
      if (!Object.keys(body).length) {
        setNotice("No changes to save for this person.");
        return;
      }
      const data = await apiFetch(`/api/employees/${employee.id}`, getToken, { method: "PATCH", body: JSON.stringify(body) });
      const saved = data.employee as Draft & { id: string };
      setEmployees((rows) => rows.map((row) => (row.id === employee.id ? { ...row, ...saved } : row)));
      setDrafts((current) => ({ ...current, [employee.id]: { name: saved.name, email: saved.email, role: saved.role, status: saved.status } }));
      setNotice(`Saved updates for ${saved.name}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingId("");
    }
  }

  async function sendInvite(event: FormEvent) {
    event.preventDefault();
    setSendingInvite(true);
    setError("");
    setNotice("");
    try {
      const data = await apiFetch("/api/invitations", getToken, {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole, organizationId: inviteOrgId || undefined }),
      });
      const delivery = data.delivery as string;
      if (delivery === "clerk") setNotice(`Invitation emailed to ${data.email} as ${data.role}.`);
      else if (delivery === "applied") setNotice(`${data.email} already had an account and was added as ${data.role}.`);
      else setNotice(`Saved an invitation for ${data.email}, but Clerk could not send the email.`);
      setInviteEmail("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSendingInvite(false);
    }
  }

  function useForOnboarding(employee: Employee) {
    const draft = drafts[employee.id] || employee;
    sessionStorage.setItem(ONBOARDING_CONTACT_KEY, draft.name);
    setSelectedId(employee.id);
    setNotice(`${draft.name} will be used on the onboarding form.`);
    navigate(`/app/onboarding?contactName=${encodeURIComponent(draft.name)}`);
  }

  return (
    <Protected title="Employees">
      <p style={{ color: "#666" }}>
        Signed in as <strong>{role}</strong>
      </p>
      <p>Search the directory, edit name, email, role, and status, then send a selected name to customer onboarding.</p>

      {canInvite ? (
        <section className="card" id="invite" style={{ marginBottom: 28 }}>
          <h2>Invite staff</h2>
          <p>Send an invitation for employee, manager, or organization admin. Clerk emails the person; when they sign up they join the selected organization with that role.</p>
          <form className="form filters" onSubmit={(event) => void sendInvite(event)}>
            <label>
              Email
              <input type="email" required value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="name@example.com" />
            </label>
            <label>
              Role
              <select value={inviteRole} onChange={(event) => setInviteRole(event.target.value as typeof inviteRole)}>
                {STAFF_ROLES.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <label>
              Organization
              <select value={inviteOrgId} onChange={(event) => setInviteOrgId(event.target.value)} required={inviteOrgs.length > 0}>
                {inviteOrgs.map((org) => (
                  <option key={org.id} value={org.id}>{org.name}</option>
                ))}
              </select>
            </label>
            <button className="btn" type="submit" disabled={sendingInvite || !inviteOrgs.length}>
              {sendingInvite ? "Sending…" : "Send invitation"}
            </button>
          </form>
          {pendingInvites.length > 0 ? (
            <div className="table-wrap" style={{ marginTop: 16 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Pending email</th>
                    <th>Role</th>
                    <th>Organization</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingInvites.map((invite) => (
                    <tr key={invite.id}>
                      <td>{invite.email}</td>
                      <td>{STAFF_ROLES.find((option) => option.value === invite.role)?.label || invite.role}</td>
                      <td>{invite.organizationName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}

      <form
        className="form filters"
        onSubmit={(event) => {
          event.preventDefault();
          setAppliedField(field);
          setAppliedQuery(query);
        }}
      >
        <label>
          Search by
          <select value={field} onChange={(event) => setField(event.target.value as typeof field)}>
            {EMPLOYEE_SEARCH_FIELDS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label>
          Search criteria
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={field === "name" ? "Name" : field === "email" ? "Email" : "Role"}
          />
        </label>
        <button className="btn" type="submit">Search</button>
      </form>

      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p>{notice}</p> : null}
      {loading ? <p>Loading employees…</p> : null}
      {!loading && employees.length === 0 ? <p>No employees match this search yet.</p> : null}

      {employees.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {employees.map((employee) => {
                const draft = drafts[employee.id] || employee;
                const selected = selectedId === employee.id;
                return (
                  <tr key={employee.id} className={selected ? "is-selected" : undefined}>
                    <td>
                      <input
                        value={draft.name}
                        disabled={!employee.canEdit}
                        onChange={(event) => updateDraft(employee.id, { name: event.target.value })}
                        aria-label={`Name for ${employee.name}`}
                      />
                    </td>
                    <td>
                      <input
                        type="email"
                        value={draft.email}
                        disabled={!employee.canEdit}
                        onChange={(event) => updateDraft(employee.id, { email: event.target.value })}
                        aria-label={`Email for ${employee.name}`}
                      />
                    </td>
                    <td>
                      <select
                        value={draft.role}
                        disabled={!employee.canEdit}
                        onChange={(event) => updateDraft(employee.id, { role: event.target.value })}
                        aria-label={`Role for ${employee.name}`}
                      >
                        {STAFF_ROLES.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        value={draft.status}
                        disabled={!employee.canEdit}
                        onChange={(event) => updateDraft(employee.id, { status: event.target.value })}
                        aria-label={`Status for ${employee.name}`}
                      >
                        {STAFF_STATUSES.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </td>
                    <td className="table-actions">
                      <button className="btn" type="button" disabled={!employee.canEdit || savingId === employee.id} onClick={() => void save(employee)}>
                        {savingId === employee.id ? "Saving…" : "Save"}
                      </button>
                      <button className="btn secondary" type="button" onClick={() => useForOnboarding(employee)}>
                        Use for onboarding
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      <p><Link to="/app/onboarding">Open customer onboarding</Link></p>
    </Protected>
  );
}
