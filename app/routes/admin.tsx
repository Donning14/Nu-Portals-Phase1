import { Link } from "react-router";
import { Protected } from "../components/Protected";
import { requireRole } from "../../shared/auth";

export async function loader({ request, context }: { request: Request; context: { cloudflare?: { env?: { CLERK_SECRET_KEY?: string } } } }) {
  if (!context.cloudflare?.env?.CLERK_SECRET_KEY) {
    return { role: "user", userId: null };
  }
  return requireRole(request, context as Parameters<typeof requireRole>[1]);
}

export default function Admin() {
  return (
    <Protected title="Admin">
      <p>Administration tools for Nu-Portals executives.</p>
      <div className="cards">
        <article className="card">
          <h2>Employees</h2>
          <p>Search and update the employee directory, including role and status.</p>
          <p><Link to="/app/employees">Open employees</Link></p>
        </article>
        <article className="card">
          <h2>Staff invitations</h2>
          <p>Invite someone as an employee, manager, or organization admin. They receive a Clerk email and join Nu-Portals with that role when they sign up.</p>
          <p><Link to="/app/employees#invite">Send an invitation</Link></p>
        </article>
        <article className="card">
          <h2>Requests</h2>
          <p>Review quote requests, assign a project manager, and qualify work.</p>
          <p><Link to="/app/admin/requests">Review requests</Link></p>
        </article>
        <article className="card">
          <h2>Customers</h2>
          <p>Review customer lifecycle, organization, and account managers.</p>
          <p><Link to="/app/admin/customers">Review customers</Link></p>
        </article>
      </div>
    </Protected>
  );
}
