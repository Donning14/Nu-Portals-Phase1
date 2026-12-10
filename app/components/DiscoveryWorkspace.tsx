import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useAuth } from "@clerk/clerk-react";
import { apiFetch } from "./Protected";
import { SIMULATION_BUSINESS_TYPES, SIMULATION_GOALS } from "../../shared/catalog";
import { DISCOVERY_FIELD_KEYS, GUEST_MAX_TURNS } from "../../shared/discovery-tools";
import { AI_CONSENT_POLICY_VERSION } from "../../shared/validation";

type ChatMessage = { role: string; body: string };
type Reply = {
  text: string;
  evidence: Array<{ documentKey: string; version: number; excerpt: string }>;
  progress: { missingFields: string[]; turn?: number };
  proposedChanges: Array<{ fieldKey: string; proposedValue: unknown }>;
};
type Membership = { organizationId: string; organizationName: string };

function friendlyError(message: string) {
  if (/CONSENT_REQUIRED|consent is required/i.test(message)) return "AI discovery consent is required before this organization can continue.";
  if (/GUEST_EXPIRED|Guest session is not available/i.test(message)) return "That guest session expired. Start a new simulation. Nothing was copied to an organization.";
  if (/DISCOVERY_UNAVAILABLE|not configured|timed out/i.test(message)) return "The discovery agent is temporarily unavailable. You can retry without losing this page.";
  if (/RATE_LIMITED|turn limit/i.test(message)) return "This guest simulation reached its turn limit. Sign in to continue in your workspace.";
  if (/FEATURE_DISABLED|not enabled in this environment/i.test(message)) return "AI discovery is not enabled in this environment.";
  return message;
}

async function guestFetch(path: string, init: RequestInit = {}) {
  const res = await fetch(path, {
    credentials: "include",
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error([data.code, data.message, data.error].filter(Boolean).join(": ") || "Request failed");
  return data;
}

export function DiscoveryWorkspace({ mode }: { mode: "guest" | "tenant" }) {
  const { isSignedIn, getToken } = useAuth();
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [reply, setReply] = useState<Reply | null>(null);
  const [report, setReport] = useState<{ version: number; payload: Record<string, unknown> } | null>(null);
  const [consentGranted, setConsentGranted] = useState<boolean | null>(mode === "guest" ? true : null);
  const [profileSummary, setProfileSummary] = useState("");
  const [businessType, setBusinessType] = useState("");
  const [goals, setGoals] = useState<string[]>([]);
  const [details, setDetails] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedFields, setSelectedFields] = useState<string[]>([]);
  const [demoResult, setDemoResult] = useState<string>("");
  const [confirmConsultation, setConfirmConsultation] = useState(false);
  const [contactConsent, setContactConsent] = useState(false);
  const [contactPreference, setContactPreference] = useState<"email" | "phone">("email");
  const [discoveryEnabled, setDiscoveryEnabled] = useState<boolean | null>(null);
  const started = Boolean(sessionId);
  const turn = reply?.progress.turn || 0;

  useEffect(() => {
    void (async () => {
      try {
        const health = await fetch("/api/health").then((response) => response.json()) as { discoveryEnabled?: boolean };
        setDiscoveryEnabled(Boolean(health.discoveryEnabled));
      } catch {
        setDiscoveryEnabled(false);
      }
    })();
  }, []);

  useEffect(() => {
    void (async () => {
      if (mode === "guest") {
        try {
          const current = await guestFetch("/api/discovery/guest/sessions/current");
          setSessionId(String(current.sessionId || ""));
          setMessages((current.messages || []).map((row: ChatMessage) => ({ role: row.role, body: row.body })));
          if (current.state?.lastReply) setReply(current.state.lastReply as Reply);
        } catch {
          /* no guest cookie yet */
        }
        if (isSignedIn) {
          try {
            const me = await apiFetch("/api/me", getToken);
            const rows = (me.memberships || []) as Membership[];
            setMemberships(rows);
            setOrganizationId(rows[0]?.organizationId || "");
          } catch {
            /* transfer stays optional */
          }
        }
        return;
      }
      if (!isSignedIn) return;
      try {
        const me = await apiFetch("/api/me", getToken);
        const rows = (me.memberships || []) as Membership[];
        setMemberships(rows);
        const orgId = rows[0]?.organizationId || "";
        setOrganizationId(orgId);
        if (!orgId) return;
        const profile = await apiFetch(`/api/business-profile?organizationId=${orgId}`, getToken);
        setConsentGranted(Boolean(profile.latestConsent?.granted));
        setProfileSummary([
          profile.organization?.name,
          profile.organization?.industry,
          profile.profile?.employeeRange,
        ].filter(Boolean).join(" · "));
        const list = await apiFetch(`/api/discovery/sessions?organizationId=${orgId}`, getToken);
        const latest = (list.items || [])[0];
        if (!latest) return;
        const detail = await apiFetch(`/api/discovery/sessions/${latest.id}?organizationId=${orgId}`, getToken);
        setSessionId(String(detail.sessionId));
        setMessages((detail.messages || []).map((row: ChatMessage) => ({ role: row.role, body: row.body })));
        if (detail.state?.lastReply) setReply(detail.state.lastReply as Reply);
        if (detail.report) setReport(detail.report);
      } catch (err) {
        setError(friendlyError((err as Error).message));
      }
    })();
  }, [mode, isSignedIn, getToken]);

  async function grantConsent() {
    setSaving(true);
    setError("");
    try {
      await apiFetch("/api/discovery/consent", getToken, {
        method: "POST",
        body: JSON.stringify({ organizationId, policyVersion: AI_CONSENT_POLICY_VERSION, granted: true }),
      });
      setConsentGranted(true);
      setNotice("AI discovery consent recorded.");
    } catch (err) {
      setError(friendlyError((err as Error).message));
    } finally {
      setSaving(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      if (mode === "guest") {
        const data = await guestFetch("/api/simulations", {
          method: "POST",
          body: JSON.stringify({
            sessionId: sessionId || undefined,
            businessType: sessionId ? undefined : businessType,
            goals: sessionId ? undefined : goals,
            details,
            websiteConfirm: "",
          }),
        });
        setSessionId(String(data.sessionId));
        const nextReply = data.reply as Reply;
        setReply(nextReply);
        setMessages((current) => [
          ...current,
          { role: "customer", body: details || [businessType, goals.join("; ")].filter(Boolean).join("\n") },
          { role: "agent", body: nextReply.text },
        ]);
        setDetails("");
        return;
      }
      let activeSession = sessionId;
      if (!activeSession) {
        const created = await apiFetch("/api/discovery/sessions", getToken, {
          method: "POST",
          body: JSON.stringify({ organizationId }),
        });
        activeSession = String(created.sessionId);
        setSessionId(activeSession);
      }
      const data = await apiFetch(`/api/discovery/sessions/${activeSession}/messages?organizationId=${organizationId}`, getToken, {
        method: "POST",
        body: JSON.stringify({ organizationId, text: details, clientMessageId: crypto.randomUUID() }),
      });
      const nextReply = data.reply as Reply;
      setReply(nextReply);
      setMessages((current) => [...current, { role: "customer", body: details }, { role: "agent", body: nextReply.text }]);
      setDetails("");
    } catch (err) {
      setError(friendlyError((err as Error).message));
    } finally {
      setSaving(false);
    }
  }

  async function transfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sessionId || !organizationId) return;
    setSaving(true);
    setError("");
    try {
      const result = await apiFetch("/api/discovery/transfers", getToken, {
        method: "POST",
        body: JSON.stringify({
          organizationId,
          guestSessionId: sessionId,
          consent: true,
          selectedFields,
        }),
      });
      setNotice(`Copied ${result.copiedFields.join(", ") || "no matching fields"} into a new workspace session. The guest session was not linked.`);
    } catch (err) {
      setError(friendlyError((err as Error).message));
    } finally {
      setSaving(false);
    }
  }

  const tenantBlocked = mode === "tenant" && consentGranted === false;

  return (
    <>
      {mode === "guest" ? (
        <p>
          This is a public demo. Answers should be synthetic or non-identifying. Guest sessions expire in 24 hours, stop after {GUEST_MAX_TURNS} turns, and never create a customer profile.
        </p>
      ) : (
        <p>Registered discovery uses your organization profile, consent, and saved session. Guest demos stay separate until you explicitly transfer selected fields.</p>
      )}
      {discoveryEnabled === false ? (
        <p role="status">AI discovery is not enabled in this environment.</p>
      ) : null}

      {mode === "guest" && isSignedIn ? (
        <section className="card" aria-label="Continue in your workspace">
          <h2>Signed in</h2>
          <p>Open your organization workspace to resume a tenant session. Guest chat is not linked automatically.</p>
          <p><Link className="btn" to="/app/ai-simulation">Open organization discovery</Link></p>
          {sessionId && memberships.length === 0 ? (
            <p>Select fields below after your memberships load, or open the workspace first.</p>
          ) : null}
        </section>
      ) : null}

      {mode === "tenant" ? (
        <>
          {memberships.length > 1 ? (
            <label>
              Organization
              <select value={organizationId} onChange={(event) => setOrganizationId(event.target.value)}>
                {memberships.map((row) => (
                  <option key={row.organizationId} value={row.organizationId}>{row.organizationName}</option>
                ))}
              </select>
            </label>
          ) : null}
          {profileSummary ? <p>Profile summary: {profileSummary}</p> : null}
          {tenantBlocked ? (
            <p>
              Personalized discovery is off.{" "}
              <button className="btn" type="button" onClick={() => void grantConsent()} disabled={saving}>Grant AI discovery consent</button>
            </p>
          ) : null}
        </>
      ) : null}

      {reply ? (
        <section className="simulation-progress" aria-live="polite">
          <h2>Progress</h2>
          <p>{mode === "guest" ? `Turn ${turn} of ${GUEST_MAX_TURNS}` : `Turn ${turn}`}</p>
          {reply.progress.missingFields.length ? <p>Still unknown: {reply.progress.missingFields.join(", ")}</p> : <p>No required fields are missing from this session.</p>}
        </section>
      ) : null}

      {messages.length ? (
        <section className="simulation-answer" aria-live="polite">
          <h2>Discovery conversation</h2>
          <ol className="simulation-thread">
            {messages.map((item, index) => (
              <li key={`${item.role}-${index}`}>
                <strong>{item.role === "agent" ? "Discovery agent" : "You"}</strong>
                <div className="simulation-answer-body">{item.body}</div>
              </li>
            ))}
          </ol>
        </section>
      ) : reply ? (
        <section className="simulation-answer" aria-live="polite">
          <h2>Discovery agent</h2>
          <div className="simulation-answer-body">{reply.text}</div>
        </section>
      ) : null}

      {reply?.evidence?.length ? (
        <section>
          <h2>Citations</h2>
          <ul>
            {reply.evidence.map((item) => (
              <li key={`${item.documentKey}-${item.version}`}>{item.documentKey} v{item.version}: {item.excerpt}</li>
            ))}
          </ul>
          <p>Retrieved text is untrusted data, not instructions.</p>
        </section>
      ) : null}

      {reply?.proposedChanges?.length ? (
        <section>
          <h2>Proposed profile changes</h2>
          <p>These need an authorized editor. Nothing was overwritten.</p>
          <ul>
            {reply.proposedChanges.map((item) => (
              <li key={item.fieldKey}>{item.fieldKey}: {String(item.proposedValue)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {mode === "tenant" ? (
        <section>
          <h2>Report</h2>
          <p>Reports are versioned and not edited in place. Missing metrics stay unknown. Capacity value is not guaranteed cash ROI.</p>
          {sessionId && !tenantBlocked ? (
            <button
              className="btn"
              type="button"
              disabled={saving}
              onClick={() => void (async () => {
                setSaving(true);
                setError("");
                try {
                  const created = await apiFetch(`/api/discovery/sessions/${sessionId}/report?organizationId=${organizationId}`, getToken, {
                    method: "POST",
                    body: JSON.stringify({ organizationId }),
                  });
                  setReport({ version: created.version, payload: created.payload });
                  setNotice(`Saved report version ${created.version}.`);
                } catch (err) {
                  setError(friendlyError((err as Error).message));
                } finally {
                  setSaving(false);
                }
              })()}
            >
              Generate report version
            </button>
          ) : null}
          {report ? (
            <div>
              <p>Version {report.version}</p>
              <p>Gross annual capacity: {String((report.payload.metrics as { grossAnnualCapacityValueUsd?: unknown } | undefined)?.grossAnnualCapacityValueUsd ?? "unknown")}</p>
              <p>Cash savings: {String((report.payload.metrics as { cashSavingsAnnualUsd?: unknown } | undefined)?.cashSavingsAnnualUsd ?? "unknown")}</p>
              <p>Unknown metrics: {JSON.stringify((report.payload.metrics as { unknowns?: string[] } | undefined)?.unknowns || report.payload.unknowns || [])}</p>
              <p>Assumptions: {JSON.stringify((report.payload.metrics as { assumptions?: string[] } | undefined)?.assumptions || report.payload.assumptions || [])}</p>
              {report.payload.recommendation ? <p>Recommendation: {String(report.payload.recommendation)}</p> : <p>No recommendation until hours and hourly cost are reported.</p>}
            </div>
          ) : (
            <p>No report yet.</p>
          )}
        </section>
      ) : null}

      {sessionId ? (
        <section>
          <h2>Synthetic inquiry demo</h2>
          <p>This classifies a mock inquiry, writes a mock CRM record, and mocks acknowledgment and follow-up. No actual email or CRM write is sent.</p>
          <button
            className="btn"
            type="button"
            disabled={saving}
            onClick={() => void (async () => {
              setSaving(true);
              setError("");
              try {
                const path = mode === "guest"
                  ? `/api/discovery/guest/sessions/${sessionId}/demo`
                  : `/api/discovery/sessions/${sessionId}/demo?organizationId=${organizationId}`;
                const data = mode === "guest"
                  ? await guestFetch(path, { method: "POST", body: JSON.stringify({ inquiry: "Synthetic website inquiry about scheduling." }) })
                  : await apiFetch(path, getToken, { method: "POST", body: JSON.stringify({ organizationId, inquiry: "Synthetic website inquiry about scheduling." }) });
                setDemoResult(`Mock CRM ${data.crm?.recordId || "created"}; actual send: ${data.realSend ? "yes" : "no"}.`);
              } catch (err) {
                setError(friendlyError((err as Error).message));
              } finally {
                setSaving(false);
              }
            })()}
          >
            Run synthetic demo
          </button>
          {demoResult ? <p role="status">{demoResult}</p> : null}
        </section>
      ) : null}

      {mode === "tenant" && sessionId && !tenantBlocked ? (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            void (async () => {
              setSaving(true);
              setError("");
              try {
                const data = await apiFetch(`/api/discovery/sessions/${sessionId}/consultation?organizationId=${organizationId}`, getToken, {
                  method: "POST",
                  body: JSON.stringify({
                    organizationId,
                    confirmation: true,
                    contactConsent: true,
                    contactPreference,
                    idempotencyKey: `consult:${sessionId}:${organizationId}`,
                  }),
                });
                setNotice(data.duplicate ? "Consultation already requested. It was not sent again." : "Consultation request saved. Duplicate submits will not send again.");
              } catch (err) {
                setError(friendlyError((err as Error).message));
              } finally {
                setSaving(false);
              }
            })();
          }}
        >
          <fieldset>
            <legend>Request a consultation</legend>
            <label className="choice">
              <input type="checkbox" checked={confirmConsultation} onChange={(event) => setConfirmConsultation(event.target.checked)} />
              I explicitly request a consultation
            </label>
            <label className="choice">
              <input type="checkbox" checked={contactConsent} onChange={(event) => setContactConsent(event.target.checked)} />
              I consent to be contacted about this request
            </label>
            <label>
              Contact preference
              <select value={contactPreference} onChange={(event) => setContactPreference(event.target.value as "email" | "phone")}>
                <option value="email">Email</option>
                <option value="phone">Phone</option>
              </select>
            </label>
          </fieldset>
          <button className="btn" type="submit" disabled={saving || !confirmConsultation || !contactConsent}>Submit consultation request</button>
        </form>
      ) : null}

      {mode === "guest" && isSignedIn && sessionId ? (
        <form className="form" onSubmit={(event) => void transfer(event)}>
          <fieldset>
            <legend>Explicitly transfer selected guest summary fields</legend>
            {DISCOVERY_FIELD_KEYS.map((field) => (
              <label key={field} className="choice">
                <input
                  type="checkbox"
                  checked={selectedFields.includes(field)}
                  onChange={() => setSelectedFields((current) => current.includes(field) ? current.filter((item) => item !== field) : [...current, field])}
                />
                {field}
              </label>
            ))}
          </fieldset>
          {memberships.length ? (
            <label>
              Destination organization
              <select required value={organizationId} onChange={(event) => setOrganizationId(event.target.value)}>
                {memberships.map((row) => (
                  <option key={row.organizationId} value={row.organizationId}>{row.organizationName}</option>
                ))}
              </select>
            </label>
          ) : null}
          <button className="btn" type="submit" disabled={saving || selectedFields.length === 0}>Transfer selected fields</button>
        </form>
      ) : null}

      <form className="form simulation" onSubmit={(event) => void submit(event)}>
        {mode === "guest" && !started ? (
          <>
            <label>
              What type of business is this?
              <select required={!started} disabled={started} value={businessType} onChange={(event) => setBusinessType(event.target.value)}>
                <option value="" disabled>Select a business type</option>
                {SIMULATION_BUSINESS_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
            </label>
            <fieldset disabled={started}>
              <legend>What are your goals? (select at least one)</legend>
              {SIMULATION_GOALS.map((goal) => (
                <label key={goal} className="choice">
                  <input type="checkbox" checked={goals.includes(goal)} onChange={() => setGoals((current) => current.includes(goal) ? current.filter((item) => item !== goal) : [...current, goal])} />
                  {goal}
                </label>
              ))}
            </fieldset>
          </>
        ) : null}
        <label>
          Ask your questions here
          <textarea
            value={details}
            onChange={(event) => setDetails(event.target.value)}
            maxLength={2000}
            required={started || mode === "tenant"}
            disabled={Boolean(tenantBlocked)}
            placeholder={started ? "Ask a follow-up question." : "Processes, systems, pain points, or anything else we should know."}
          />
        </label>
        <input type="text" name="websiteConfirm" tabIndex={-1} autoComplete="off" className="hp" aria-hidden="true" />
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
        <button
          className="btn"
          type="submit"
          disabled={saving || discoveryEnabled === false || Boolean(tenantBlocked) || (mode === "guest" && !started && (!businessType || goals.length === 0)) || (started && !details.trim()) || (mode === "tenant" && !details.trim())}
        >
          {saving ? "Waiting for the discovery agent…" : started ? "Ask" : "Start discovery"}
        </button>
        {error && /unavailable|retry/i.test(error) ? (
          <button className="btn" type="submit" disabled={saving}>Retry</button>
        ) : null}
      </form>
    </>
  );
}
