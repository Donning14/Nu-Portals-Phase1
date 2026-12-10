import { useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { useNavigate, useSearchParams } from "react-router";
import { Protected, apiFetch } from "../components/Protected";
import { AI_MATURITY_OPTIONS, EMPLOYEE_RANGE_OPTIONS, ONBOARDING_CONTACT_KEY, SIMULATION_GOALS } from "../../shared/catalog";

export default function Onboarding() {
  const { getToken } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [contactName, setContactName] = useState("");
  const [goals, setGoals] = useState<string[]>([]);
  const [aiConsentGranted, setAiConsentGranted] = useState(false);

  useEffect(() => {
    const fromQuery = params.get("contactName")?.trim() || "";
    const fromStorage = sessionStorage.getItem(ONBOARDING_CONTACT_KEY)?.trim() || "";
    const selected = fromQuery || fromStorage;
    if (selected) {
      setContactName(selected);
      sessionStorage.setItem(ONBOARDING_CONTACT_KEY, selected);
    }
    void (async () => {
      try {
        const me = await apiFetch("/api/me", getToken);
        if (!selected && me.user?.displayName) setContactName(String(me.user.displayName));
      } catch {
        /* Prefill is optional; the form still submits a typed name. */
      }
    })();
  }, [params, getToken]);

  function toggleGoal(goal: string) {
    setGoals((current) => (current.includes(goal) ? current.filter((item) => item !== goal) : [...current, goal]));
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const challenges = String(fd.get("challenges") || "")
      .split("\n")
      .map((item) => item.trim())
      .filter(Boolean);
    const currentTools = String(fd.get("currentTools") || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    setSaving(true);
    setError("");
    try {
      await apiFetch("/api/onboarding/customer", getToken, {
        method: "POST",
        body: JSON.stringify({
          organizationName: fd.get("organizationName"),
          contactName,
          industry: fd.get("industry"),
          employeeRange: fd.get("employeeRange"),
          services: fd.get("services"),
          goals,
          challenges,
          currentTools,
          aiMaturity: fd.get("aiMaturity") || undefined,
          aiConsentGranted,
          website: fd.get("website") || "",
          addressLine1: fd.get("addressLine1") || "",
          city: fd.get("city") || "",
          region: fd.get("region") || "",
          postalCode: fd.get("postalCode") || "",
          country: fd.get("country") || "",
        }),
      });
      sessionStorage.removeItem(ONBOARDING_CONTACT_KEY);
      nav("/app/business-profile");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Protected title="Customer onboarding">
      <p>Answer five required business questions. Your account is a customer role, not a platform administrator. Declining AI consent still creates the organization.</p>
      <form className="form" onSubmit={submit}>
        <label>
          Business name
          <input name="organizationName" required minLength={2} maxLength={150} />
        </label>
        <label>
          Your name
          <input name="contactName" value={contactName} onChange={(event) => setContactName(event.target.value)} required maxLength={150} />
        </label>
        <label>
          Industry
          <input name="industry" required minLength={2} maxLength={100} />
        </label>
        <label>
          Employee range
          <select name="employeeRange" required defaultValue="">
            <option value="" disabled>Select a range</option>
            {EMPLOYEE_RANGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label>
          Services
          <textarea name="services" required maxLength={500} placeholder="What do you sell or deliver?" />
        </label>
        <fieldset>
          <legend>Goals (select at least one)</legend>
          {SIMULATION_GOALS.map((goal) => (
            <label key={goal} className="choice">
              <input type="checkbox" checked={goals.includes(goal)} onChange={() => toggleGoal(goal)} />
              {goal}
            </label>
          ))}
        </fieldset>
        <label>
          Challenges (optional, one per line)
          <textarea name="challenges" maxLength={2000} />
        </label>
        <label>
          Current tools (optional, comma-separated)
          <input name="currentTools" maxLength={500} />
        </label>
        <label>
          AI maturity (optional)
          <select name="aiMaturity" defaultValue="">
            <option value="">Not specified</option>
            {AI_MATURITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <p>Address is optional.</p>
        <label>Street address <input name="addressLine1" maxLength={200} /></label>
        <label>City <input name="city" maxLength={100} /></label>
        <label>State/Region <input name="region" maxLength={100} /></label>
        <label>Postal code <input name="postalCode" maxLength={30} /></label>
        <label>Country <input name="country" maxLength={100} /></label>
        <label>Company website (optional) <input name="website" type="url" maxLength={200} /></label>
        <label className="choice">
          <input type="checkbox" checked={aiConsentGranted} onChange={(event) => setAiConsentGranted(event.target.checked)} />
          I consent to AI-assisted business discovery. Unchecked still creates the account; personalized discovery stays off until you opt in.
        </label>
        {error ? <p role="alert">{error}</p> : null}
        <button className="btn" disabled={saving || goals.length === 0}>{saving ? "Saving…" : "Create organization"}</button>
      </form>
    </Protected>
  );
}
