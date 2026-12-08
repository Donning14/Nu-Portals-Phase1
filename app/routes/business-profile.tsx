import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@clerk/clerk-react";
import { Protected, apiFetch } from "../components/Protected";
import { AI_MATURITY_OPTIONS, EMPLOYEE_RANGE_OPTIONS, SIMULATION_GOALS } from "../../shared/catalog";

type Membership = { organizationId: string; organizationName: string; roles: string[] };
type ProfilePayload = {
  organization: { id: string; name: string; industry: string | null };
  profile: {
    employeeRange: string | null;
    services: string | null;
    goals: string[];
    challenges: string[];
    currentTools: string[];
    aiMaturity: string | null;
    version: number;
  };
  incomplete: boolean;
  pendingChanges: { id: string; fieldKey: string; proposedValue: unknown; expectedVersion: number }[];
  history: { id: string; fieldKey: string; previousValue: unknown; newValue: unknown; profileVersion: number; createdAt: string }[];
  consent: { policyVersion: string; granted: boolean; createdAt: string }[];
  latestConsent: { granted: boolean; policyVersion: string; createdAt: string } | null;
};

function asList(value: string[] | null | undefined) {
  return Array.isArray(value) ? value : [];
}

export default function BusinessProfile() {
  const { getToken } = useAuth();
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<ProfilePayload | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [goals, setGoals] = useState<string[]>([]);

  async function loadProfile(orgId: string) {
    setError("");
    const payload = await apiFetch(`/api/business-profile?organizationId=${orgId}`, getToken) as ProfilePayload;
    setData(payload);
    setGoals(asList(payload.profile.goals));
  }

  useEffect(() => {
    void (async () => {
      try {
        const me = await apiFetch("/api/me", getToken);
        const rows = (me.memberships || []) as Membership[];
        setMemberships(rows);
        const first = rows[0]?.organizationId || "";
        setOrganizationId(first);
        if (first) await loadProfile(first);
      } catch (err) {
        setError((err as Error).message);
      }
    })();
  }, [getToken]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data) return;
    const fd = new FormData(event.currentTarget);
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const payload = await apiFetch("/api/business-profile", getToken, {
        method: "PATCH",
        body: JSON.stringify({
          organizationId,
          expectedVersion: data.profile.version,
          employeeRange: fd.get("employeeRange"),
          services: fd.get("services"),
          goals,
          challenges: String(fd.get("challenges") || "").split("\n").map((item) => item.trim()).filter(Boolean),
          currentTools: String(fd.get("currentTools") || "").split(",").map((item) => item.trim()).filter(Boolean),
          aiMaturity: fd.get("aiMaturity") || undefined,
        }),
      }) as ProfilePayload;
      setData(payload);
      setGoals(asList(payload.profile.goals));
      setNotice("Business profile saved.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function setConsent(granted: boolean) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await apiFetch("/api/discovery/consent", getToken, {
        method: "POST",
        body: JSON.stringify({ organizationId, granted }),
      });
      await loadProfile(organizationId);
      setNotice(granted ? "AI discovery consent recorded." : "AI discovery consent declined. Personalized discovery stays off.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function approve(changeId: string, expectedVersion: number) {
    setSaving(true);
    setError("");
    try {
      await apiFetch(`/api/discovery/profile-changes/${changeId}/approve`, getToken, {
        method: "POST",
        body: JSON.stringify({ expectedVersion }),
      });
      await loadProfile(organizationId);
      setNotice("Proposal approved.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Protected title="Business profile">
      {memberships.length > 1 ? (
        <label>
          Organization
          <select value={organizationId} onChange={(event) => { setOrganizationId(event.target.value); void loadProfile(event.target.value); }}>
            {memberships.map((membership) => (
              <option key={membership.organizationId} value={membership.organizationId}>{membership.organizationName}</option>
            ))}
          </select>
        </label>
      ) : null}
      {data?.incomplete ? <p role="status">This profile is incomplete. Missing fields are left blank; nothing was invented.</p> : null}
      {data ? (
        <form className="form" onSubmit={(event) => void save(event)}>
          <p><strong>{data.organization.name}</strong> · {data.organization.industry || "Industry not set"} · version {data.profile.version}</p>
          <label>
            Employee range
            <select name="employeeRange" defaultValue={data.profile.employeeRange || ""} key={`${organizationId}-range-${data.profile.version}`}>
              <option value="">Unknown</option>
              {EMPLOYEE_RANGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label>
            Services
            <textarea name="services" defaultValue={data.profile.services || ""} key={`${organizationId}-services-${data.profile.version}`} maxLength={500} />
          </label>
          <fieldset>
            <legend>Goals</legend>
            {SIMULATION_GOALS.map((goal) => (
              <label key={goal} className="choice">
                <input type="checkbox" checked={goals.includes(goal)} onChange={() => setGoals((current) => current.includes(goal) ? current.filter((item) => item !== goal) : [...current, goal])} />
                {goal}
              </label>
            ))}
          </fieldset>
          <label>
            Challenges (one per line)
            <textarea name="challenges" defaultValue={asList(data.profile.challenges).join("\n")} key={`${organizationId}-challenges-${data.profile.version}`} />
          </label>
          <label>
            Current tools (comma-separated)
            <input name="currentTools" defaultValue={asList(data.profile.currentTools).join(", ")} key={`${organizationId}-tools-${data.profile.version}`} />
          </label>
          <label>
            AI maturity
            <select name="aiMaturity" defaultValue={data.profile.aiMaturity || ""} key={`${organizationId}-maturity-${data.profile.version}`}>
              <option value="">Unknown</option>
              {AI_MATURITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <button className="btn" disabled={saving}>{saving ? "Saving…" : "Save profile"}</button>
        </form>
      ) : <p>Loading profile…</p>}
      <section>
        <h2>AI discovery consent</h2>
        <p>This is separate from marketing preferences. Latest: {data?.latestConsent ? `${data.latestConsent.granted ? "granted" : "declined"} (${new Date(data.latestConsent.createdAt).toLocaleString()})` : "none recorded"}.</p>
        <p>
          <button className="btn" type="button" disabled={saving || !organizationId} onClick={() => void setConsent(true)}>Grant consent</button>
          {" "}
          <button className="btn secondary" type="button" disabled={saving || !organizationId} onClick={() => void setConsent(false)}>Decline consent</button>
        </p>
        <ul>
          {data?.consent.map((event) => (
            <li key={event.createdAt}>{new Date(event.createdAt).toLocaleString()} · {event.policyVersion} · {event.granted ? "granted" : "declined"}</li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Pending proposals</h2>
        {data?.pendingChanges.length ? data.pendingChanges.map((change) => (
          <article className="card" key={change.id}>
            <p>{change.fieldKey}: {JSON.stringify(change.proposedValue)}</p>
            <button className="btn" type="button" disabled={saving} onClick={() => void approve(change.id, change.expectedVersion)}>Approve</button>
          </article>
        )) : <p>No pending AI proposals.</p>}
      </section>
      <section>
        <h2>Change history</h2>
        <ul>
          {data?.history.map((row) => (
            <li key={row.id}>{row.fieldKey} → {JSON.stringify(row.newValue)} (v{row.profileVersion})</li>
          )) || null}
        </ul>
      </section>
      {notice ? <p>{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </Protected>
  );
}
