import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useAuth } from "@clerk/clerk-react";

export function AdminMenu() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const [isExecutive, setIsExecutive] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!isLoaded || !isSignedIn) {
      setIsExecutive(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const token = await getToken();
        if (!token) return;
        const res = await fetch("/api/me", { headers: { Authorization: `Bearer ${token}` } });
        const data = await res.json().catch(() => null);
        if (!cancelled) setIsExecutive(String(data?.role || "").toLowerCase() === "executive");
      } catch {
        if (!cancelled) setIsExecutive(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, getToken]);

  if (!isExecutive) return null;

  return (
    <div
      className={open ? "nav-dropdown is-open" : "nav-dropdown"}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className="nav-dropdown-toggle"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((current) => !current)}
      >
        Administrator
      </button>
      <div className="nav-dropdown-menu" role="menu" hidden={!open}>
        <Link role="menuitem" to="/app/employees" onClick={() => setOpen(false)}>Employees</Link>
        <Link role="menuitem" to="/app/admin" onClick={() => setOpen(false)}>Admin</Link>
      </div>
    </div>
  );
}
